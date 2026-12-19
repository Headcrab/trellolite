package main

import (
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

func TestCardCompletionWorkflow(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("completion_api_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	must(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	user := func(name string) (int64, string) {
		t.Helper()
		u, err := s.CreateUser(ctx, name+"@example.invalid", "", name)
		must(err)
		must(s.MarkEmailVerified(ctx, u.Email))
		session, _, err := s.CreateSession(ctx, u.ID, time.Hour)
		must(err)
		return u.ID, session
	}
	run := func(cred, method, path, key, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", key)
		if strings.HasPrefix(cred, "tla_") {
			r.Header.Set("Authorization", "Bearer "+cred)
		} else if cred != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: cred})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	call := func(cred, method, path, key, body string, want int, output any) *httptest.ResponseRecorder {
		t.Helper()
		w := run(cred, method, path, key, body)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d, body %s", method, path, w.Code, want, w.Body)
		}
		if output != nil {
			must(json.Unmarshal(w.Body.Bytes(), output))
		}
		return w
	}
	owner, session := user("owner")
	_, outsider := user("outsider")
	b, err := s.CreateBoard(ctx, owner, "Workflow")
	must(err)
	list := func(name string) List { t.Helper(); l, e := s.CreateList(ctx, b.ID, name); must(e); return l }
	open, done, other := list("Не готово"), list("  ВЫПОЛНЕНА  "), list("Готово")
	var token struct{ Token string }
	call(session, "POST", "/me/agents", "", fmt.Sprintf(`{"name":"worker","write":true,"board_ids":[%d]}`, b.ID), 201, &token)
	newCard := func(l List, body string) Card {
		t.Helper()
		var c Card
		call(session, "POST", "/lists/"+agentNumber(l.ID)+"/cards", "", body, 201, &c)
		return c
	}
	c := newCard(open, `{"title":"Implement","due_at":"2027-01-12T14:00:00Z"}`)
	kid := newCard(open, fmt.Sprintf(`{"title":"Test","parent_id":%d}`, c.ID))
	createdDone := newCard(other, `{"title":"Already done"}`)
	if c.IsCompleted || c.CompletedAt != nil || !createdDone.IsCompleted || createdDone.CompletedAt == nil {
		t.Fatal("initial states")
	}
	path := "/cards/" + agentNumber(c.ID)
	get := func(id int64) Card {
		t.Helper()
		var x Card
		call(token.Token, "GET", "/v1/cards/"+agentNumber(id), "", "", 200, &x)
		return x
	}
	move := func(to List) string { return fmt.Sprintf(`{"target_list_id":%d,"new_index":0}`, to.ID) }
	call(outsider, "POST", path+"/move", "", move(done), 403, nil)
	if get(c.ID).IsCompleted {
		t.Fatal("unauthorized change")
	}
	body := fmt.Sprintf(`{"target_list_id":%d,"expected_list_id":%d}`, done.ID, open.ID)
	var result Card
	call(token.Token, "POST", "/v1"+path+"/move", "complete-one", body, 200, &result)
	stamp := result.CompletedAt
	if !result.IsCompleted || stamp == nil || result.DueAt == nil || !result.DueAt.Equal(*c.DueAt) {
		t.Fatal("missing completion or modified due date")
	}
	if child := get(kid.ID); !child.IsCompleted || child.CompletedAt == nil || !child.CompletedAt.Equal(*stamp) {
		t.Fatal("subtree timestamps differ")
	}
	if d := time.Since(*stamp); d < 0 || d > time.Minute {
		t.Fatalf("not a current server timestamp: %s", stamp)
	}
	for _, step := range []func(){
		func() { call(token.Token, "POST", "/v1"+path+"/move", "complete-one", body, 200, nil) },
		func() { call(session, "POST", path+"/move", "", move(done), 200, nil) },
		func() { call(session, "POST", path+"/move", "", move(other), 200, nil) },
		func() { must(s.Migrate(ctx)) },
	} {
		step()
		if x := get(c.ID); !x.IsCompleted || x.CompletedAt == nil || !x.CompletedAt.Equal(*stamp) {
			t.Fatal("duplicate, reorder, alias move or restart reset time")
		}
	}
	// The session list and archived read models use independent projections.
	var visible []Card
	call(session, "GET", "/lists/"+agentNumber(other.ID)+"/cards", "", "", 200, &visible)
	found := false
	for _, x := range visible {
		if x.ID == c.ID && x.IsCompleted && x.CompletedAt != nil && x.CompletedAt.Equal(*stamp) {
			found = true
		}
	}
	if !found {
		t.Fatal("browser API missing completion")
	}
	args := fmt.Sprintf(`{"board_id":%d}`, b.ID)
	call(session, "POST", path+"/archive", "", args, 200, nil)
	archived, e := fetchArchived(ctx, db, b.ID, true)
	must(e)
	if len(archived) != 2 || !archived[0].IsCompleted || archived[0].CompletedAt == nil || !archived[0].CompletedAt.Equal(*stamp) {
		t.Fatal("archive lost completion")
	}
	call(session, "POST", path+"/restore", "", args, 200, nil)
	if got := get(c.ID).CompletedAt; got == nil || !got.Equal(*stamp) {
		t.Fatal("restoring to done reset completion")
	}
	tx, e := db.BeginTx(ctx, nil)
	must(e)
	must(moveCardTx(ctx, tx, c.ID, other.ID, open.ID, 0))
	must(tx.Rollback())
	if got := get(c.ID).CompletedAt; got == nil || !got.Equal(*stamp) {
		t.Fatal("failed transaction leaked a change")
	}
	call(session, "POST", path+"/move", "", move(open), 200, nil)
	if x := get(c.ID); x.IsCompleted || x.CompletedAt != nil {
		t.Fatal("reopen did not clear completion")
	}
	call(session, "POST", path+"/move", "", move(done), 200, nil)
	if x := get(c.ID); !x.IsCompleted || x.CompletedAt == nil || !x.CompletedAt.After(*stamp) {
		t.Fatal("new completion did not get fresh timestamp")
	}
	// Migration reads only provable snapshots; a card predating the event log
	// is marked completed but the date must remain unknown.
	_, e = db.Exec("drop trigger card_completion on cards; alter table cards drop column is_completed,drop column completed_at")
	must(e)
	_, e = db.Exec("delete from card_list_events where card_id=$1", createdDone.ID)
	must(e)
	must(s.Migrate(ctx))
	var recorded time.Time
	must(db.QueryRow("select occurred_at from card_list_events where card_id=$1 and kind='move' order by id desc limit 1", c.ID).Scan(&recorded))
	if x := get(c.ID); !x.IsCompleted || x.CompletedAt == nil || !x.CompletedAt.Equal(recorded) {
		t.Fatal("failed to recover recorded entry")
	}
	if x := get(createdDone.ID); !x.IsCompleted || x.CompletedAt != nil {
		t.Fatal("invented a historical timestamp")
	}
}
