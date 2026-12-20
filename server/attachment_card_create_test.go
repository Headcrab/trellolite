package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestCreateCardWithAttachment(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("isolated postgres required")
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("new_card_file_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	must(s.Migrate(ctx))
	must(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	user := func(name string) (User, string) {
		u, err := s.CreateUser(ctx, name+"@example.invalid", "", "Fixture")
		must(err)
		must(s.MarkEmailVerified(ctx, u.Email))
		key, _, err := s.CreateSession(ctx, u.ID, time.Hour)
		must(err)
		return u, key
	}
	alice, A := user("alice")
	bob, B := user("bob")
	board, err := s.CreateBoard(ctx, alice.ID, "New card files")
	must(err)
	l, err := s.CreateList(ctx, board.ID, "Queue")
	must(err)
	list := fmt.Sprintf("/api/lists/%d/cards", l.ID)
	occupied := func(query string) int { t.Helper(); var n int; must(db.QueryRow(query).Scan(&n)); return n }
	count := func(c, f, k int) {
		t.Helper()
		if actual := occupied("select count(*) from cards"); actual != c {
			t.Fatalf("cards: got %d want %d", actual, c)
		}
		if actual := occupied("select count(*) from card_attachments"); actual != f {
			t.Fatalf("files: got %d want %d", actual, f)
		}
		if actual := occupied("select count(*) from attached_card_requests"); actual != k {
			t.Fatalf("receipts: got %d want %d", actual, k)
		}
	}
	run := func(token string, r *http.Request, code int) *httptest.ResponseRecorder {
		t.Helper()
		if token != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: token})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s %s: got %d want %d: %s", r.Method, r.URL.Path, w.Code, code, w.Body)
		}
		return w
	}
	upload := func(token, key, payload, name string, data []byte, code int) *httptest.ResponseRecorder {
		t.Helper()
		var b bytes.Buffer
		m := multipart.NewWriter(&b)
		must(m.WriteField("card", payload))
		p, err := m.CreateFormFile("file", name)
		must(err)
		_, err = p.Write(data)
		must(err)
		must(m.Close())
		r := httptest.NewRequest("POST", list, &b)
		r.Header.Set("Content-Type", m.FormDataContentType())
		r.Header.Set("Idempotency-Key", key)
		return run(token, r, code)
	}
	payload := `{"title":"Report","description":"**saved**","description_is_md":true,"due_at":"2027-01-01T12:00:00Z"}`
	upload("", "identity-01", payload, "ok.txt", []byte("safe fixture"), 401)
	upload(B, "identity-01", payload, "ok.txt", []byte("safe fixture"), 403)
	upload(A, "", payload, "ok.txt", []byte("safe fixture"), 400)
	upload(A, "identity-01", payload, "bad.png", []byte("not an image"), 415)
	upload(A, "identity-01", payload, "big.txt", bytes.Repeat([]byte{'x'}, attachmentMax+1), 413)
	upload(A, "identity-01", `{"unexpected":"field","title":"new"}`, "ok.txt", []byte("safe fixture"), 400)
	count(0, 0, 0)

	_, err = db.Exec(`alter table card_attachments add constraint fixture_file_failure check (filename <> 'rollback.txt')`)
	must(err)
	upload(A, "identity-01", payload, "rollback.txt", []byte("safe fixture"), 500)
	count(0, 0, 0)
	created := upload(A, "identity-01", payload, "ok.txt", []byte("safe fixture"), 201)
	var card Card
	must(json.Unmarshal(created.Body.Bytes(), &card))
	if card.ID < 1 || card.Title != "Report" || !card.DescriptionIsMD || card.DueAt == nil {
		t.Fatalf("unexpected created card %s", created.Body)
	}
	if r := upload(A, "identity-01", payload, "ok.txt", []byte("safe fixture"), 204); r.Header().Get("Idempotency-Replayed") != "true" {
		t.Fatal("missing receipt")
	}
	upload(A, "identity-01", payload, "ok.txt", []byte("changed"), 409)
	count(1, 1, 1)
	files := fmt.Sprintf("/api/cards/%d/attachments", card.ID)
	var attached []attachment
	must(json.Unmarshal(run(A, httptest.NewRequest("GET", files, nil), 200).Body.Bytes(), &attached))
	if len(attached) != 1 || attached[0].CommentID != nil {
		t.Fatal("attachment is not a card file")
	}
	download := files + "/" + strconv.FormatInt(attached[0].ID, 10)
	run(B, httptest.NewRequest("GET", download, nil), 403)
	if data := run(A, httptest.NewRequest("GET", download, nil), 200).Body.String(); data != "safe fixture" {
		t.Fatal("different file bytes")
	}
	token, err := s.GetOrCreateCardShare(ctx, card.ID)
	must(err)
	if public := run("", httptest.NewRequest("GET", "/api/public/share/"+token, nil), 200).Body.String(); strings.Contains(public, "ok.txt") || strings.Contains(public, "safe fixture") {
		t.Fatal("public share leaked file")
	}

	group, err := s.CreateGroupOwned(ctx, alice.ID, "Team")
	must(err)
	must(s.AddUserToGroup(ctx, group.ID, bob.ID))
	r := httptest.NewRequest("POST", fmt.Sprintf("/api/boards/%d/groups", board.ID), strings.NewReader(fmt.Sprintf(`{"group_id":%d}`, group.ID)))
	r.Header.Set("Content-Type", "application/json")
	run(A, r, 200)
	upload(B, "identity-01", payload, "second.txt", []byte("fixture"), 201)
	must(s.RemoveUserFromGroup(ctx, group.ID, bob.ID))
	upload(B, "identity-01", payload, "second.txt", []byte("fixture"), 403)
	count(2, 2, 2)
	// Exercise the same board budget without transferring a quarter gigabyte
	// through the fixture network. Repeated bytes compress in PostgreSQL.
	_, err = db.Exec(`insert into card_attachments(card_id,filename,media_type,size_bytes,payload)
		select $1,'quota.txt','application/octet-stream',$2,repeat('q',$2)::bytea from generate_series(1,32)`, card.ID, attachmentMax)
	must(err)
	upload(A, "identity-quota", payload, "budget.txt", []byte("fixture"), 409)
	count(2, 34, 2)
	_, err = db.Exec("delete from card_attachments where filename='quota.txt'")
	must(err)

	if os.Getenv("TRELLOLITE_ATTACHMENT_BROWSER") != "1" {
		return
	}
	mx := http.NewServeMux()
	a.routes(mx)
	mx.Handle("GET /web/", http.StripPrefix("/web/", http.FileServer(http.Dir("../web"))))
	mx.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "../web/index.html") })
	ts := httptest.NewServer(withBrowserSecurity(mx))
	defer ts.Close()
	browserCtx, cancel := context.WithTimeout(ctx, 100*time.Second)
	defer cancel()
	cmd := exec.CommandContext(browserCtx, "node", "../scripts/create-card-attachment.browser.cjs", ts.URL, strconv.FormatInt(board.ID, 10))
	cmd.Env = append(os.Environ(), "TL_FILE_FIXTURE_SESSION="+A)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("browser: %v: %s", err, out)
	} else {
		t.Log(string(out))
	}
	count(5, 5, 5)
}
