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

func TestAgentContract(t *testing.T) {
	data, err := os.ReadFile("../web/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Paths map[string]map[string]json.RawMessage
	}
	if err = json.Unmarshal(data, &spec); err != nil {
		t.Fatal(err)
	}
	h := testAPI(newAPI(nil, slog.New(slog.NewTextHandler(io.Discard, nil))))
	ops := 0
	for path, methods := range spec.Paths {
		for method := range methods {
			if method == "parameters" {
				continue
			}
			ops++
			req := httptest.NewRequest(strings.ToUpper(method), "/api/v1"+strings.NewReplacer("{id}", "1", "{code}", "TL-1").Replace(path), nil)
			req.AddCookie(&http.Cookie{Name: "trellolite_sess", Value: "browser-session"})
			w := httptest.NewRecorder()
			h.ServeHTTP(w, req)
			if w.Code != 401 || !strings.Contains(w.Body.String(), `"code":"invalid_token"`) {
				t.Fatalf("%s %s: expected bearer-only operation", method, path)
			}
		}
	}
	if ops != 28 {
		t.Fatalf("spec has %d operations", ops)
	}
}

// Like TestBoardContracts, use only an opt-in disposable local test cluster.
// Set search_path on every connection: concurrent retries must use real transactions.
func TestAgentWorkflow(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for local integration tests")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("agent_test_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	check(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	check(s.Migrate(ctx))
	check(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	user := func(name string) (User, string) {
		t.Helper()
		u, err := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(err)
		check(s.MarkEmailVerified(ctx, u.Email))
		token, _, err := s.CreateSession(ctx, u.ID, time.Hour)
		check(err)
		return u, token
	}
	owner, session := user("owner")
	guest, guestSession := user("guest")
	other, err := s.CreateBoard(ctx, owner.ID, "unselected")
	check(err)
	otherList, err := s.CreateList(ctx, other.ID, "out of scope")
	check(err)
	run := func(cred, method, path, key, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(cred, "tla_") {
			r.Header.Set("Authorization", "Bearer "+cred)
		} else if cred != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: cred})
		}
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	call := func(cred, method, path, key, body string, status int, out any) {
		t.Helper()
		w := run(cred, method, path, key, body)
		if w.Code != status {
			t.Fatalf("%s %s: got %d, want %d", method, path, w.Code, status)
		}
		if out != nil {
			check(json.Unmarshal(w.Body.Bytes(), out))
		}
	}
	type grant struct {
		Token string
		Agent agentKey
	}
	issue := func(sess string, body string) grant {
		t.Helper()
		var g grant
		call(sess, "POST", "me/agents", "", body, 201, &g)
		if len(g.Token) != 47 || g.Agent.ID <= 0 {
			t.Fatal("missing credential")
		}
		return g
	}
	g := issue(session, `{"name":"builder","create_boards":true,"write":true}`)
	token := g.Token
	call(token, "GET", "me/agents", "", "", 401, nil)
	call(token, "GET", "boards", "", "", 401, nil)
	call(token, "GET", "v1/boards/"+agentNumber(other.ID), "", "", 403, nil)
	call(token, "POST", "v1/boards", "badinput", `{"title":"rollback","lists":["first",""]}`, 400, nil)
	var initial []Board
	call(token, "GET", "v1/boards", "", "", 200, &initial)
	if len(initial) != 0 {
		t.Fatal("out-of-scope or rolled back board")
	}
	if w := run(session, "GET", "me/agents", "", ""); strings.Contains(w.Body.String(), token) {
		t.Fatal("token redisclosed")
	}
	boardBody := `{"title":"build","lists":["Queue","Doing","Done"]}`
	call(token, "POST", "v1/boards", "", boardBody, 400, nil)
	type snapshot struct {
		Board Board
		Lists []List
		Cards map[int64][]Card
	}
	var board snapshot
	concurrent := func(method, path, key, body string, code int) {
		t.Helper()
		const requests = 8
		results := make(chan *httptest.ResponseRecorder, requests)
		for range requests {
			go func() { results <- run(token, method, path, key, body) }()
		}
		applied := 0
		for range requests {
			w := <-results
			if w.Code != code {
				t.Errorf("concurrent %s: %d; want %d", path, w.Code, code)
			}
			if w.Header().Get("Idempotency-Replayed") != "true" {
				applied++
			}
		}
		if applied != 1 {
			t.Fatalf("applied %d times", applied)
		}
	}
	concurrent("POST", "v1/boards", "newboard", boardBody, 201)
	call(token, "POST", "v1/boards", "newboard", `{ "lists": ["Queue","Doing","Done"], "title": "build" }`, 201, &board)
	if len(board.Lists) != 3 || len(board.Cards) != 3 {
		t.Fatal("incorrect bootstrap")
	}
	call(token, "POST", "v1/boards", "newboard", `{"title":"another"}`, 409, nil)
	bid := board.Board.ID
	b := "v1/boards/" + agentNumber(bid)
	readOnly := issue(session, fmt.Sprintf(`{"name":"viewer","board_ids":[%d]}`, bid))
	call(readOnly.Token, "GET", b, "", "", 200, nil)
	call(readOnly.Token, "POST", b+"/lists", "new-list", `{"title":"blocked"}`, 403, nil)
	var l List
	call(token, "POST", b+"/lists", "new-list", `{"title":"Later"}`, 201, &l)
	call(token, "PATCH", "v1/lists/"+agentNumber(l.ID), "editlist", `{"title":"Backlog"}`, 200, &l)
	if l.Title != "Backlog" {
		t.Fatal("list title")
	}
	queue, doing, done := board.Lists[0].ID, board.Lists[1].ID, board.Lists[2].ID
	list := "v1/lists/" + agentNumber(queue) + "/cards"
	var card, child Card
	cardBody := fmt.Sprintf(`{"title":"Issue","description":"Fix 100%%","due_at":"2026-12-21T10:00:00Z","assignee_id":%d}`, owner.ID)
	concurrent("POST", list, "new-card", cardBody, 201)
	call(token, "POST", list, "new-card", cardBody, 201, &card)
	if card.Code != "BUI-"+agentNumber(card.ID) {
		t.Fatal("missing replay code")
	}
	var ref cardRef
	refPath := "v1/card-refs/" + strings.ToLower(card.Code)
	call(readOnly.Token, "GET", refPath, "", "", 200, &ref)
	if ref.ID != card.ID || ref.BoardID != bid || ref.ListID != queue || ref.Code != card.Code || ref.Archived {
		t.Fatal("wrong agent reference")
	}
	var matches struct{ Cards []Card }
	call(token, "GET", b+"/cards?q="+strings.ToLower(card.Code), "", "", 200, &matches)
	if len(matches.Cards) != 1 || matches.Cards[0].Code != card.Code {
		t.Fatal("search by code failed")
	}
	if card.DueAt == nil || card.AssigneeUserID == nil {
		t.Fatal("card details")
	}
	call(token, "POST", list, "newchild", fmt.Sprintf(`{"title":"Issue child","parent_id":%d}`, card.ID), 201, &child)
	path := "v1/cards/" + agentNumber(card.ID)
	call(token, "PATCH", path, "editcard", fmt.Sprintf(`{"assignee_id":%d}`, guest.ID), 400, nil)
	card = Card{}
	call(token, "PATCH", path, "editcard", `{"assignee_id":0,"due_at":""}`, 200, &card)
	if card.DueAt != nil || card.AssigneeUserID != nil || card.Description != "Fix 100%" {
		t.Fatal("PATCH clearing or preservation")
	}
	call(token, "POST", path+"/move", "moveaway", fmt.Sprintf(`{"target_list_id":%d}`, otherList.ID), 403, nil)
	msg := fmt.Sprintf(`{"expected_list_id":%d,"target_list_id":%d}`, queue, doing)
	concurrent("POST", path+"/move", "move-card", msg, 200)
	call(token, "POST", path+"/move", "tryagain", msg, 409, nil)
	var moved Card
	call(token, "GET", "v1/cards/"+agentNumber(child.ID), "", "", 200, &moved)
	if moved.ListID != doing || moved.ParentID == nil || *moved.ParentID != card.ID {
		t.Fatal("subtree")
	}
	var search struct {
		Cards []Card
		Next  int64 `json:"next_after"`
	}
	call(token, "GET", b+"/cards?q=issue&limit=1", "", "", 200, &search)
	if len(search.Cards) != 1 || search.Next != card.ID {
		t.Fatal("search page")
	}
	call(token, "GET", b+"/cards?q=issue&after="+agentNumber(search.Next), "", "", 200, &search)
	if len(search.Cards) != 1 || search.Cards[0].ID != child.ID {
		t.Fatal("search cursor")
	}
	call(token, "GET", b+"/cards?q=%25", "", "", 200, &search)
	if len(search.Cards) != 1 || search.Cards[0].ID != card.ID {
		t.Fatal("literal search")
	}
	if w := run(token, "GET", b+"/members", "", ""); w.Code != 200 || strings.Contains(w.Body.String(), "email") {
		t.Fatal("member data")
	}
	concurrent("POST", path+"/comments", "progress", `{"body":"ready"}`, 201)
	var comments []Comment
	call(token, "GET", path+"/comments", "", "", 200, &comments)
	if len(comments) != 1 {
		t.Fatal("duplicate comment")
	}
	// Exercise dense-index renumbering and an actual list precondition race.
	first, err := s.CreateCard(ctx, done, "first", "", false)
	check(err)
	second, err := s.CreateCard(ctx, done, "second", "", false)
	check(err)
	_, err = db.Exec("update cards set pos=case id when $1 then 1 else 2 end where list_id=$2", first.ID, done)
	check(err)
	call(token, "POST", path+"/move", "densegap", fmt.Sprintf(`{"target_list_id":%d,"new_index":1}`, done), 200, nil)
	order, err := s.CardsByList(ctx, done)
	check(err)
	if len(order) != 4 || order[0].ID != first.ID || order[1].ID != card.ID || order[2].ID != second.ID {
		t.Fatal("bad dense order")
	}
	writer := issue(session, fmt.Sprintf(`{"name":"writer","board_ids":[%d],"write":true}`, bid))
	answers := make(chan int, 2)
	for cred, target := range map[string]int64{writer.Token: doing, token: queue} {
		go func() {
			body := fmt.Sprintf(`{"expected_list_id":%d,"target_list_id":%d}`, done, target)
			answers <- run(cred, "POST", path+"/move", "claimtask", body).Code
		}()
	}
	codes := map[int]int{}
	for range 2 {
		codes[<-answers]++
	}
	if codes[200] != 1 || codes[409] != 1 {
		t.Fatalf("claim results %+v", codes)
	}
	// Removing group access also removes replay access; no cached content.
	group, err := s.CreateGroupOwned(ctx, owner.ID, "team")
	check(err)
	check(s.AddUserToGroup(ctx, group.ID, guest.ID))
	check(s.AddBoardToGroup(ctx, bid, group.ID))
	member := issue(guestSession, fmt.Sprintf(`{"name":"team","write":true,"board_ids":[%d]}`, bid))
	call(member.Token, "POST", path+"/comments", "guestmsg", `{"body":"done"}`, 201, nil)
	check(s.RemoveUserFromGroup(ctx, group.ID, guest.ID))
	call(member.Token, "GET", b, "", "", 403, nil)
	call(member.Token, "GET", refPath, "", "", 404, nil)
	call(member.Token, "POST", path+"/comments", "guestmsg", `{"body":"done"}`, 403, nil)
	var me agentKey
	call(member.Token, "GET", "v1/me", "", "", 200, &me)
	if len(me.BoardIDs) != 0 {
		t.Fatal("stale grant reported")
	}
	call(session, "DELETE", "me/agents/"+agentNumber(g.Agent.ID), "", "", 200, nil)
	call(token, "GET", "v1/me", "", "", 401, nil)
	var audit []map[string]any
	call(session, "GET", "me/agents/audit", "", "", 200, &audit)
	if len(audit) != 10 {
		t.Fatalf("audit %d; want 10", len(audit))
	}
	_, err = db.Exec("update agent_keys set expires_at=now()-interval '1 minute' where id=$1", readOnly.Agent.ID)
	check(err)
	call(readOnly.Token, "GET", b, "", "", 401, nil)
	check(s.UpdateUserPasswordByEmail(ctx, owner.Email, "fixture-only-password"))
	call(writer.Token, "GET", b, "", "", 401, nil)
}
