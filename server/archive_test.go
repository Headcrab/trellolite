package main

import (
	"database/sql"
	"encoding/csv"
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

func TestArchiveCSVText(t *testing.T) {
	for _, raw := range []string{"=2+2", " +2", "\ttext", "\rtext", " @name", "\ufeff-3", "＝2"} {
		if csvCell(raw) != "'"+raw {
			t.Fatalf("unsafe formula cell %q", raw)
		}
	}
	if csvCell("normal, текст") != "normal, текст" {
		t.Fatal("ordinary CSV text changed")
	}
}

func TestArchiveWorkflow(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("archive_test_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	exec := func(q string, v ...any) { t.Helper(); _, err := db.Exec(q, v...); check(err) }
	exec("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	exec(schema + agentSchema + analyticsSchema)
	s := NewStore(db)
	user := func(name string) (User, string) {
		t.Helper()
		u, err := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(err)
		check(s.MarkEmailVerified(ctx, u.Email))
		token, _, err := s.CreateSession(ctx, u.ID, time.Hour)
		check(err)
		return u, token
	}
	owner, key := user("owner")
	_, stranger := user("stranger")
	b, err := s.CreateBoard(ctx, owner.ID, "board")
	check(err)
	queue, err := s.CreateList(ctx, b.ID, "Queue")
	check(err)
	done, err := s.CreateList(ctx, b.ID, "Done")
	check(err)
	// Insert with the legacy schema before the code column exists.
	var old Card
	check(db.QueryRow("insert into cards(list_id,title) values($1,'Preexisting') returning id", queue.ID).Scan(&old.ID))
	check(s.Migrate(ctx))
	check(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	call := func(credential, method, path, body string, status int, out any) string {
		t.Helper()
		req := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(credential, "tla_") {
			req.Header.Set("Authorization", "Bearer "+credential)
			req.Header.Set("Idempotency-Key", "fixture-"+method+strings.ReplaceAll(path, "/", "-"))
		} else if credential != "" {
			req.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: credential})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s = %d; want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		if out != nil {
			check(json.Unmarshal(w.Body.Bytes(), out))
		}
		return w.Body.String()
	}
	var g struct{ Token string }
	call(key, "POST", "me/agents", fmt.Sprintf(`{"name":"builder","board_ids":[%d],"write":true}`, b.ID), 201, &g)
	var c, kid Card
	call(key, "POST", fmt.Sprintf("lists/%d/cards", queue.ID), `{"title":"=2+2","description":"preserve"}`, 201, &c)
	call(key, "POST", fmt.Sprintf("lists/%d/cards", queue.ID), fmt.Sprintf(`{"title":"nested","parent_id":%d}`, c.ID), 201, &kid)
	item := fmt.Sprintf("cards/%d", c.ID)
	call(key, "POST", item+"/comments", `{"body":"keep note"}`, 201, nil)
	call(g.Token, "POST", "v1/"+item+"/move", fmt.Sprintf(`{"expected_list_id":%d,"target_list_id":%d}`, queue.ID, done.ID), 200, nil)
	var share struct{ Token string }
	call(key, "POST", item+"/share", "", 200, &share)
	board := fmt.Sprintf("boards/%d", b.ID)
	req := fmt.Sprintf(`{"board_id":%d}`, b.ID)
	call(stranger, "POST", item+"/archive", req, 403, nil)
	date := time.Now().UTC().Format(time.DateOnly)
	reportPath := fmt.Sprintf("%s/analytics?from=%s&to=%s&done_list_id=%d", board, date, date, done.ID)
	var before, after boardReport
	call(key, "GET", reportPath, "", 200, &before)
	call(key, "POST", item+"/archive", req, 200, nil)
	var ref cardRef
	call(key, "GET", "card-refs/"+c.Code, "", 200, &ref)
	if !ref.Archived || ref.ListID != 0 || ref.BoardID != b.ID || ref.Code != c.Code {
		t.Fatal("archived reference")
	}
	call(stranger, "GET", "card-refs/"+c.Code, "", 404, nil)
	call(g.Token, "GET", "v1/card-refs/"+c.Code, "", 404, nil)
	call(key, "GET", reportPath, "", 200, &after)
	if after.ArchivedCount != 2 || len(after.Cards) != 1 || after.Cards[0].ID != old.ID ||
		*after.Summary.Completed != *before.Summary.Completed || *after.Summary.Moves != *before.Summary.Moves ||
		after.Summary.Created != before.Summary.Created {
		t.Fatal("archive altered throughput or remained in workload")
	}
	call(key, "GET", item+"/comments", "", 403, nil)
	call(key, "PATCH", item, `{"title":"should not change"}`, 403, nil)
	call(g.Token, "GET", "v1/"+item, "", 403, nil)
	comments := call(key, "GET", item+"/archive/comments", "", 200, nil)
	if !strings.Contains(comments, "keep note") {
		t.Fatal("comment lost")
	}
	call(key, "GET", "public/share/"+share.Token, "", 404, nil)
	call(stranger, "GET", board+"/archive/export", "", 403, nil)
	body := call(key, "GET", board+"/archive/export", "", 200, nil)
	rec, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(body, "\ufeff"))).ReadAll()
	check(err)
	if len(rec) < 6 || !strings.Contains(body, c.Code) || !strings.Contains(body, "'=2+2") {
		t.Fatal("CSV omits events or unsafe")
	}
	var history struct{ Events []historyEntry }
	call(key, "GET", item+"/history", "", 200, &history)
	if len(history.Events) != 3 || history.Events[0].Kind != "archive" || history.Events[0].ActorKind != "human" ||
		history.Events[1].ActorName != "builder" || history.Events[1].FromTitle != "Queue" || history.Events[1].ToTitle != "Done" ||
		history.Events[1].FromPos == nil || history.Events[1].ToPos == nil {
		t.Fatalf("invalid history: %+v", history)
	}
	call(key, "DELETE", board, "", 409, nil)
	call(key, "DELETE", fmt.Sprintf("lists/%d", done.ID), "", 200, nil)
	call(key, "POST", item+"/restore", req, 409, nil)
	call(key, "POST", fmt.Sprintf("cards/%d/restore", kid.ID), fmt.Sprintf(`{"board_id":%d,"target_list_id":%d}`, b.ID, queue.ID), 200, nil)
	cards, err := s.CardsByList(ctx, queue.ID)
	check(err)
	if len(cards) != 3 {
		t.Fatal("restore lost tasks")
	}
	for _, x := range cards {
		if x.ID == kid.ID && (x.ParentID == nil || *x.ParentID != c.ID) {
			t.Fatal("restore lost parent")
		}
		if x.ID == c.ID && (x.Description != "preserve" || x.Title != "=2+2" || x.Code != c.Code) {
			t.Fatal("restore changed content")
		}
	}
	call(key, "GET", "public/share/"+share.Token, "", 404, nil)
	exec("update card_list_events set occurred_at=now()-interval '10 days' where card_id=$1 and kind='restore'", c.ID)
	var preview struct {
		Count int
		Token string `json:"confirm_token"`
	}
	pv := fmt.Sprintf(`{"done_list_id":%d,"days":3,"preview":true}`, queue.ID)
	call(key, "POST", board+"/archive/bulk", pv, 200, &preview)
	if preview.Count != 2 || preview.Token == "" {
		t.Fatalf("preview incorrect: %+v", preview)
	}
	commit := fmt.Sprintf(`{"done_list_id":%d,"days":3,"confirm_token":"%s"}`, queue.ID, preview.Token)
	call(key, "POST", board+"/archive/bulk", commit, 200, nil)
	call(key, "POST", board+"/archive/bulk", commit, 409, nil)
}
