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
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestAgentListMove(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	ctx := t.Context()
	ns := fmt.Sprintf("agent_list_moves_%d", time.Now().UnixNano())
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	exec := func(q string, args ...any) { t.Helper(); _, err := db.Exec(q, args...); check(err) }
	exec("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	check(s.Migrate(ctx))
	api := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(api)
	user := func(name string) (User, string) {
		t.Helper()
		u, err := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(err)
		check(s.MarkEmailVerified(ctx, u.Email))
		key, _, err := s.CreateSession(ctx, u.ID, time.Hour)
		check(err)
		return u, key
	}
	owner, session := user("owner")
	member, memberSession := user("member")
	board, err := s.CreateBoard(ctx, owner.ID, "Scoped")
	check(err)
	other, err := s.CreateBoard(ctx, owner.ID, "Outside")
	check(err)
	outside, err := s.CreateList(ctx, other.ID, "Outside")
	check(err)
	var ids []int64
	for _, title := range []string{"One", "Two", "Three", "Four"} {
		list, err := s.CreateList(ctx, board.ID, title)
		check(err)
		ids = append(ids, list.ID)
	}
	item, err := s.CreateCard(ctx, ids[1], "Stay attached", "", false)
	check(err)
	// Old dense/duplicated positions must not cause a partial ordering write.
	exec("update lists set pos=10 where board_id=$1", board.ID)
	send := func(cred, method, path, key, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(cred, "tla_") {
			r.Header.Set("Authorization", "Bearer "+cred)
		} else if cred != "" {
			r.AddCookie(&http.Cookie{Name: api.sessionCookieName(), Value: cred})
		}
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	req := func(cred, method, path, key, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := send(cred, method, path, key, body)
		if w.Code != status {
			t.Fatalf("%s %s returned %d, want %d", method, path, w.Code, status)
		}
		return w
	}
	issue := func(sess, name string, write bool) string {
		t.Helper()
		w := req(sess, "POST", "/api/me/agents", "", fmt.Sprintf(`{"name":%q,"board_ids":[%d],"write":%t}`, name, board.ID, write), 201)
		var grant struct{ Token string }
		check(json.Unmarshal(w.Body.Bytes(), &grant))
		return grant.Token
	}
	writer := issue(session, "Writer", true)
	reader := issue(session, "Reader", false)
	path := "/api/v1/lists/" + agentNumber(ids[1]) + "/move"
	req(session, "POST", path, "cookie-denied", `{"new_index":0}`, 401)
	req(reader, "POST", path, "readonly", `{"new_index":0}`, 403)
	req(writer, "POST", "/api/v1/lists/"+agentNumber(outside.ID)+"/move", "outside-board", `{"new_index":0}`, 403)
	req(writer, "POST", path, "missing-index", `{"expected_index":1}`, 400)
	req(writer, "POST", path, "negative-index", `{"new_index":-1}`, 400)
	req(writer, "POST", path, "cross-board", fmt.Sprintf(`{"new_index":0,"target_board_id":%d}`, other.ID), 400)
	req(writer, "POST", path, "", `{"new_index":0}`, 400)
	req(writer, "POST", path, "stale-src", `{"new_index":0,"expected_index":0}`, 409)

	subs, closeSub := api.bus.Subscribe(board.ID)
	defer closeSub()
	initial := req(writer, "POST", path, "moved-column", `{"new_index":3,"expected_index":1}`, 200)
	var list List
	check(json.Unmarshal(initial.Body.Bytes(), &list))
	if list.BoardID != board.ID || list.ID != ids[1] || list.Pos != 4000 {
		t.Fatal("wrong move reply")
	}
	select {
	case raw := <-subs:
		var msg struct {
			Type    string
			Payload struct {
				ID    int64
				Index int `json:"new_index"`
			}
		}
		check(json.Unmarshal(raw, &msg))
		if msg.Type != "list.moved" || msg.Payload.ID != ids[1] || msg.Payload.Index != 3 {
			t.Fatal("SSE move event")
		}
	default:
		t.Fatal("SSE move missing after commit")
	}
	repeated := req(writer, "POST", path, "moved-column", `{ "expected_index":1,"new_index":3 }`, 200)
	if repeated.Header().Get("Idempotency-Replayed") != "true" || repeated.Body.String() != initial.Body.String() {
		t.Fatal("replay changed result")
	}
	select {
	case <-subs:
		t.Fatal("replay republished the move")
	default:
	}
	req(writer, "POST", path, "moved-column", `{"new_index":2,"expected_index":1}`, 409)
	var recorded int
	check(db.QueryRow("select count(*) from agent_actions where action='list.moved'").Scan(&recorded))
	if recorded != 1 {
		t.Fatal("write or replay audit count")
	}
	var snapshot struct{ Lists []List }
	assertOrder := func(cred, path string, want []int64) {
		t.Helper()
		w := req(cred, "GET", path, "", "", 200)
		check(json.Unmarshal(w.Body.Bytes(), &snapshot))
		var current []int64
		for _, list := range snapshot.Lists {
			current = append(current, list.ID)
		}
		if !slices.Equal(current, want) {
			t.Fatalf("order %+v; want %+v", current, want)
		}
	}
	get := "/api/v1/boards/" + agentNumber(board.ID)
	assertOrder(writer, get, []int64{ids[0], ids[2], ids[3], ids[1]})
	legacyPath := "/api/lists/" + agentNumber(ids[1]) + "/move"
	req(session, "POST", legacyPath, "", `{"new_index":1}`, 200)
	assertOrder(writer, get, ids)
	_, listID, err := s.BoardAndListByCard(ctx, item.ID)
	check(err)
	if listID != ids[1] {
		t.Fatal("card unlinked")
	}
	group, err := s.CreateGroupOwned(ctx, owner.ID, "Editors")
	check(err)
	check(s.AddUserToGroup(ctx, group.ID, member.ID))
	check(s.AddBoardToGroup(ctx, board.ID, group.ID))
	second := issue(memberSession, "Shared board writer", true)
	responses := make(chan int, 2)
	for key, index := range map[string]int{writer: 0, second: 2} {
		go func() {
			responses <- send(key, "POST", path, "parallel-move", fmt.Sprintf(`{"new_index":%d,"expected_index":1}`, index)).Code
		}()
	}
	outcome := map[int]int{}
	for range 2 {
		outcome[<-responses]++
	}
	if outcome[200] != 1 || outcome[409] != 1 {
		t.Fatalf("competing edits: %+v", outcome)
	}
	check(s.RemoveUserFromGroup(ctx, group.ID, member.ID))
	req(second, "POST", path, "lost-access", `{"new_index":0}`, 403)
	req(writer, "POST", path, "append-col", `{"new_index":999}`, 200)
	assertOrder(session, "/api/boards/"+agentNumber(board.ID)+"/full", []int64{ids[0], ids[2], ids[3], ids[1]})
}
