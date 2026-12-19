package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestAttachmentCaptionMatchesComposer(t *testing.T) {
	for _, c := range []struct {
		s  string
		ok bool
	}{
		{strings.Repeat("Я", 2100), true}, {strings.Repeat("Я", 4096), true}, {strings.Repeat("Я", 4097), false},
		{strings.Repeat("😀", 2048), true}, {strings.Repeat("😀", 2049), false}, {"", false}, {"a\x00z", false},
	} {
		if got := validAttachmentCaption(c.s); got != c.ok {
			t.Fatalf("caption (%d bytes): got %t want %t", len(c.s), got, c.ok)
		}
	}
}

func TestAttachmentDraftContracts(t *testing.T) {
	port, e := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if e != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT to isolated PostgreSQL")
	}
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	ns := fmt.Sprintf("attachment_drafts_%d", time.Now().UnixNano())
	db, e := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(e)
	defer db.Close()
	_, e = db.Exec("create schema " + ns)
	check(e)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	ctx := t.Context()
	check(s.Migrate(ctx))
	check(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	user := func(email string) (User, string) {
		u, e := s.CreateUser(ctx, email+"@example.invalid", "", "Fixture")
		check(e)
		check(s.MarkEmailVerified(ctx, u.Email))
		token, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		check(e)
		return u, token
	}
	alice, A := user("alice")
	bob, B := user("bob")
	board, e := s.CreateBoard(ctx, alice.ID, "Fixture")
	check(e)
	l, e := s.CreateList(ctx, board.ID, "Active")
	check(e)
	c, e := s.CreateCard(ctx, l.ID, "Target", "", false)
	check(e)
	other, e := s.CreateCard(ctx, l.ID, "Other", "", false)
	check(e)
	base := fmt.Sprintf("/api/cards/%d", c.ID)
	drafts := base + "/attachment-drafts"
	run := func(token string, r *http.Request, status int) *httptest.ResponseRecorder {
		t.Helper()
		if token != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: token})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", r.Method, r.URL.Path, w.Code, status, w.Body)
		}
		return w
	}
	request := func(token, method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		return run(token, r, status)
	}
	stage := func(token, name string, data []byte, status int) attachment {
		t.Helper()
		w := run(token, attachmentRequest(t, drafts, []fileFixture{{name, data}}, nil), status)
		var f attachment
		if status == 201 {
			check(json.Unmarshal(w.Body.Bytes(), &f))
			if f.CommentID != nil || f.ID <= 0 || f.CardID != c.ID {
				t.Fatal("bad staged row")
			}
		}
		return f
	}
	draftPath := func(f attachment) string { return fmt.Sprintf("%s/%d", drafts, f.ID) }
	receipt := func(w *httptest.ResponseRecorder) int64 {
		t.Helper()
		var v map[string]int64
		check(json.Unmarshal(w.Body.Bytes(), &v))
		if v["comment_id"] == 0 {
			t.Fatal("missing commit receipt")
		}
		return v["comment_id"]
	}
	list := func(token string) []attachment {
		t.Helper()
		var out []attachment
		check(json.Unmarshal(request(token, "GET", base+"/attachments", "", 200).Body.Bytes(), &out))
		return out
	}
	count := func(query string, args ...any) int {
		t.Helper()
		var n int
		check(db.QueryRow(query, args...).Scan(&n))
		return n
	}
	stage("", "new.txt", []byte("hello"), 401)
	stage(B, "new.txt", []byte("hello"), 403)
	stage(A, "fake.png", []byte("not png"), 415)
	stage(A, "large.txt", bytes.Repeat([]byte("x"), attachmentMax+1), 413)
	f := stage(A, "new.txt", []byte("hello"), 201)
	if len(list(A)) != 0 || count("select count(*) from comments where card_id=$1", c.ID) != 0 {
		t.Fatal("draft visible or comment already posted")
	}
	request(A, "GET", fmt.Sprintf("%s/attachments/%d", base, f.ID), "", 404)
	share, e := s.GetOrCreateCardShare(ctx, c.ID)
	check(e)
	if strings.Contains(request("", "GET", "/api/public/share/"+share, "", 200).Body.String(), "new.txt") {
		t.Fatal("public draft leak")
	}
	group, e := s.CreateGroupOwned(ctx, alice.ID, "shared")
	check(e)
	check(s.AddUserToGroup(ctx, group.ID, bob.ID))
	request(A, "POST", fmt.Sprintf("/api/boards/%d/groups", board.ID), fmt.Sprintf(`{"group_id":%d}`, group.ID), 200)
	if len(list(B)) != 0 {
		t.Fatal("draft leaked to collaborator")
	}
	const text = `{"body":"Комментарий"}`
	request(B, "POST", draftPath(f)+"/commit", text, 404)
	request(B, "DELETE", draftPath(f), "", 204)
	request(A, "POST", fmt.Sprintf("/api/cards/%d/attachment-drafts/%d/commit", other.ID, f.ID), text, 404)
	request(A, "POST", draftPath(f)+"/commit", `{"body":" "}`, 400)
	body := strings.Repeat("Я", 2100)
	payload, _ := json.Marshal(map[string]string{"body": body})
	first := receipt(request(A, "POST", draftPath(f)+"/commit", string(payload), 201))
	second := receipt(request(A, "POST", draftPath(f)+"/commit", string(payload), 200))
	if first != second || count("select count(*) from comments where card_id=$1 and body=$2", c.ID, body) != 1 {
		t.Fatal("duplicate comment or lost caption")
	}
	request(A, "DELETE", draftPath(f), "", 204)
	if visible := list(A); len(visible) != 1 || visible[0].CommentID == nil || *visible[0].CommentID != first {
		t.Fatal("posted file lost after repeat close")
	}
	doc := stage(A, "cancelled.pdf", []byte("%PDF-1.7"), 201)
	request(A, "DELETE", draftPath(doc), "", 204)
	request(A, "POST", draftPath(doc)+"/commit", text, 404)
	if count("select count(*) from card_attachments where id=$1", doc.ID) != 0 {
		t.Fatal("discarded payload remains")
	}

	expired := stage(A, "expired.txt", []byte("abandoned"), 201)
	_, e = db.Exec("update card_attachments set draft_expires_at=now()-interval '2 minutes' where id=$1", expired.ID)
	check(e)
	request(A, "POST", draftPath(expired)+"/commit", text, 404)
	n, e := s.expireAttachmentDrafts(ctx)
	check(e)
	if n != 1 || count("select count(*) from card_attachments where id=$1", expired.ID) != 0 || len(list(A)) != 1 {
		t.Fatal("expiry touched wrong rows")
	}

	revoked := stage(B, "revoked.txt", []byte("private"), 201)
	check(s.RemoveUserFromGroup(ctx, group.ID, bob.ID))
	request(B, "POST", draftPath(revoked)+"/commit", text, 403)
	request(B, "DELETE", draftPath(revoked), "", 403)
	request(A, "POST", draftPath(revoked)+"/commit", text, 404)

	failed := stage(A, "rollback.txt", []byte("fixture"), 201)
	_, e = db.Exec(`alter table card_attachments add constraint fixture_attach_reject check(filename <> 'rollback.txt' or comment_id is null)`)
	check(e)
	request(A, "POST", draftPath(failed)+"/commit", text, 500)
	if count("select count(*) from comments where card_id=$1", c.ID) != 1 {
		t.Fatal("failed promotion wrote its comment")
	}
	if count("select count(*) from card_attachments where id=$1 and draft_expires_at is not null", failed.ID) != 1 {
		t.Fatal("failed promotion lost its draft")
	}
}
