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

func TestCardParentAPI(t *testing.T) {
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
	ns := fmt.Sprintf("parent_api_%d", time.Now().UnixNano())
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
	member, memberSession := user("member")
	outsider, outsiderSession := user("unrelated")
	b, err := s.CreateBoard(ctx, owner, "Active board")
	must(err)
	foreign, err := s.CreateBoard(ctx, outsider, "Another board")
	must(err)
	first, err := s.CreateList(ctx, b.ID, "In progress")
	must(err)
	second, err := s.CreateList(ctx, b.ID, "Other status")
	must(err)
	external, err := s.CreateList(ctx, foreign.ID, "Unrelated status")
	must(err)
	group, err := s.CreateGroupOwned(ctx, owner, "Editors")
	must(err)
	must(s.AddUserToGroup(ctx, group.ID, member))
	must(s.AddBoardToGroup(ctx, b.ID, group.ID))
	type keyInfo struct {
		Token string
		Agent agentKey
	}
	issue := func(sess, name string, write, all bool) keyInfo {
		t.Helper()
		var key keyInfo
		boards := "[]"
		if !all {
			boards = fmt.Sprintf("[%d]", b.ID)
		}
		call(sess, "POST", "/me/agents", "", fmt.Sprintf(`{"name":%q,"write":%t,"all_boards":%t,"board_ids":%s}`, name, write, all, boards), 201, &key)
		return key
	}
	one := issue(session, "owner key", true, false)
	two := issue(memberSession, "team key", true, false)
	ro := issue(session, "reader", false, false)
	out := issue(outsiderSession, "unrelated key", true, true)
	path := func(id int64) string { return "/v1/cards/" + agentNumber(id) + "/parent" }
	cardPath := func(id int64) string { return "/cards/" + agentNumber(id) }
	create := func(sess string, list List, body string) Card {
		t.Helper()
		var c Card
		call(sess, "POST", "/lists/"+agentNumber(list.ID)+"/cards", "", body, 201, &c)
		return c
	}
	p := create(session, first, `{"title":"Main parent"}`)
	q := create(session, first, `{"title":"Second parent"}`)
	child := create(session, first, fmt.Sprintf(`{"title":"Task","description":"Preserve text","due_at":"2026-12-20T10:00:00Z","requested_at":"2026-12-16T08:00:00Z","assignee_id":%d}`, owner))
	grand := create(session, first, fmt.Sprintf(`{"title":"Descendant","parent_id":%d}`, child.ID))
	otherStatus := create(session, second, `{"title":"Other status parent"}`)
	foreignParent := create(outsiderSession, external, `{"title":"Unrelated parent"}`)
	archived := create(session, first, `{"title":"Archived parent"}`)
	call(session, "POST", cardPath(archived.ID)+"/archive", "", fmt.Sprintf(`{"board_id":%d}`, b.ID), 200, nil)
	seen, cancel := a.bus.Subscribe(b.ID)
	defer cancel()
	event := func(id int64) {
		t.Helper()
		select {
		case raw := <-seen:
			var e struct {
				Type    string
				BoardID int64 `json:"board_id"`
				Payload map[string]int64
			}
			must(json.Unmarshal(raw, &e))
			if e.Type != "card.updated" || e.BoardID != b.ID || len(e.Payload) != 1 || e.Payload["id"] != id {
				t.Fatalf("unexpected committed event %s", raw)
			}
		default:
			t.Fatal("missing committed parent-refresh event")
		}
	}
	noEvent := func() {
		t.Helper()
		select {
		case raw := <-seen:
			t.Fatalf("unexpected event %s", raw)
		default:
		}
	}
	get := func(id int64) Card {
		t.Helper()
		var c Card
		call(ro.Token, "GET", "/v1"+cardPath(id), "", "", 200, &c)
		return c
	}
	put := func(k keyInfo, id int64, key string, parent, expected int64, status int) *httptest.ResponseRecorder {
		t.Helper()
		return call(k.Token, "POST", path(id), key, fmt.Sprintf(`{"parent_id":%d,"expected_parent_id":%d}`, parent, expected), status, nil)
	}
	assertError := func(r *httptest.ResponseRecorder, code string) {
		t.Helper()
		var e agentError
		must(json.Unmarshal(r.Body.Bytes(), &e))
		if e.Code != code {
			t.Fatalf("got error %q want %q", e.Code, code)
		}
	}
	outbox := func() int {
		var n int
		must(db.QueryRow("select count(*) from assignment_outbox").Scan(&n))
		return n
	}
	lifecycle := func() int {
		var n int
		must(db.QueryRow("select count(*) from card_list_events where card_id=$1", child.ID).Scan(&n))
		return n
	}
	inboxBefore, eventCountBefore := outbox(), lifecycle()

	for _, invalid := range []string{`{}`, `{"parent_id":1}`, `{"parent_id":0,"expected_parent_id":null}`, `{"parent_id":-1,"expected_parent_id":0}`, `{"parent_id":0,"expected_parent_id":-1}`, `{"parent_id":"0","expected_parent_id":0}`, `{"parent_id":0,"expected_parent_id":0,"target_list_id":1}`} {
		assertError(call(one.Token, "POST", path(child.ID), "validation", invalid, 400, nil), "invalid_input")
	}
	for _, badParent := range []int64{child.ID, grand.ID, otherStatus.ID, foreignParent.ID, archived.ID, 999999} {
		assertError(put(one, child.ID, "validation", badParent, 0, 400), "invalid_parent")
	}
	put(ro, child.ID, "read-only", p.ID, 0, 403)
	put(out, child.ID, "outsider", p.ID, 0, 403)
	put(one, foreignParent.ID, "foreign-card", 0, 0, 403)
	put(one, archived.ID, "archived-child", 0, 0, 403)
	call(session, "POST", path(child.ID), "cookie-only", `{"parent_id":0,"expected_parent_id":0}`, 401, nil)
	call(one.Token, "POST", path(child.ID), "", `{"parent_id":0,"expected_parent_id":0}`, 400, nil)
	call(one.Token, "PATCH", "/v1"+cardPath(child.ID), "patch-guard", `{"parent_id":0}`, 400, nil)
	noEvent()

	w := put(two, child.ID, "nest-child", p.ID, 0, 200)
	var c Card
	must(json.Unmarshal(w.Body.Bytes(), &c))
	if idValue(c.ParentID) != p.ID || c.ListID != first.ID || c.Pos != child.Pos || c.Code != child.Code ||
		c.Description != child.Description || c.Title != child.Title || idValue(c.AssigneeUserID) != owner ||
		c.DueAt == nil || !c.DueAt.Equal(*child.DueAt) || c.RequestedAt == nil || !c.RequestedAt.Equal(*child.RequestedAt) {
		t.Fatalf("unexpected post-nesting card %+v", c)
	}
	event(child.ID)
	w = put(two, child.ID, "nest-child", p.ID, 0, 200)
	if w.Header().Get("Idempotency-Replayed") != "true" {
		t.Fatal("retry not marked")
	}
	assertError(put(two, child.ID, "nest-child", q.ID, p.ID, 409), "idempotency_conflict")
	assertError(put(one, child.ID, "stale-value", q.ID, 0, 409), "conflict")
	put(one, child.ID, "same-parent", p.ID, p.ID, 200)
	noEvent()
	if x := get(grand.ID); idValue(x.ParentID) != child.ID || x.ListID != first.ID || x.Pos != grand.Pos {
		t.Fatal("descendant link/position changed")
	}

	put(one, child.ID, "move-parent", q.ID, p.ID, 200)
	event(child.ID)
	w = put(one, child.ID, "promote-root", 0, q.ID, 200)
	if strings.Contains(w.Body.String(), `"parent_id"`) || get(child.ID).ParentID != nil || get(grand.ID).ParentID == nil {
		t.Fatal("promoting should only detach the selected card")
	}
	event(child.ID)
	if outbox() != inboxBefore || lifecycle() != eventCountBefore {
		t.Fatal("parent changes must not generate email or status/position history")
	}
	var audit int
	must(db.QueryRow("select count(*) from agent_actions where action='card.parent_changed' and resource_id=$1", child.ID).Scan(&audit))
	if audit != 4 {
		t.Fatalf("unexpected write/receipt count: %d", audit)
	}

	// Concurrent edits through different actor keys cannot bypass the stale
	// check or create a cycle through reciprocal parent requests.
	type request struct{ token, method, path, key, body string }
	race := func(qs ...request) []*httptest.ResponseRecorder {
		t.Helper()
		start := make(chan struct{})
		results := make(chan *httptest.ResponseRecorder, len(qs))
		for _, q := range qs {
			go func() { <-start; results <- run(q.token, q.method, q.path, q.key, q.body) }()
		}
		close(start)
		out := make([]*httptest.ResponseRecorder, 0, len(qs))
		for range qs {
			out = append(out, <-results)
		}
		return out
	}
	body := func(parent, expected int64) string {
		return fmt.Sprintf(`{"parent_id":%d,"expected_parent_id":%d}`, parent, expected)
	}
	checkRace := func(rs []*httptest.ResponseRecorder, rejected int, code string) {
		t.Helper()
		ok, bad := 0, 0
		for _, r := range rs {
			switch r.Code {
			case 200:
				ok++
			case rejected:
				bad++
				assertError(r, code)
			default:
				t.Fatalf("unexpected concurrent response %d %s", r.Code, r.Body)
			}
		}
		if ok != 1 || bad != 1 {
			t.Fatalf("want one successful and one rejected, got %d/%d", ok, bad)
		}
	}
	checkRace(race(
		request{one.Token, "POST", path(child.ID), "one-edit", body(p.ID, 0)},
		request{two.Token, "POST", path(child.ID), "two-edit", body(q.ID, 0)},
	), 409, "conflict")
	event(child.ID)
	noEvent()
	persisted := get(child.ID)
	put(one, child.ID, "reset-root", 0, idValue(persisted.ParentID), 200)
	event(child.ID)
	checkRace(race(
		request{one.Token, "POST", path(p.ID), "tree-one", body(q.ID, 0)},
		request{two.Token, "POST", path(q.ID), "tree-two", body(p.ID, 0)},
	), 400, "invalid_parent")
	winner := p.ID
	if get(p.ID).ParentID == nil {
		winner = q.ID
	}
	event(winner)
	noEvent()
	put(one, winner, "reset-tree", 0, idValue(get(winner).ParentID), 200)
	event(winner)
	checkRace(race(
		request{one.Token, "POST", path(p.ID), "tree-mixed", body(q.ID, 0)},
		request{session, "PATCH", cardPath(q.ID), "", fmt.Sprintf(`{"parent_id":%d}`, p.ID)},
	), 400, "invalid_parent")
	winner = p.ID
	if get(p.ID).ParentID == nil {
		winner = q.ID
	}
	event(winner)
	noEvent()

	// The established list movement still detaches the moved root and keeps
	// the entire subtree. The cookie drag behavior still allows a parent in
	// another list of the board; an invalid combined edit rolls back both.
	put(one, child.ID, "before-move", p.ID, 0, 200)
	event(child.ID)
	call(one.Token, "POST", "/v1"+cardPath(child.ID)+"/move", "status-change", fmt.Sprintf(`{"target_list_id":%d,"expected_list_id":%d}`, second.ID, first.ID), 200, nil)
	if x, g := get(child.ID), get(grand.ID); x.ListID != second.ID || x.ParentID != nil || g.ListID != second.ID || idValue(g.ParentID) != child.ID {
		t.Fatal("explicit status move must preserve subtree and clear old parent")
	}
	call(session, "PATCH", cardPath(child.ID), "", fmt.Sprintf(`{"parent_id":%d,"assignee_id":%d}`, p.ID, outsider), 400, nil)
	if x := get(child.ID); x.ListID != second.ID || x.ParentID != nil || get(grand.ID).ListID != second.ID {
		t.Fatal("rejected browser edit partially moved the subtree")
	}
	call(session, "PATCH", cardPath(child.ID), "", fmt.Sprintf(`{"parent_id":%d}`, p.ID), 200, nil)
	if x, g := get(child.ID), get(grand.ID); x.ListID != first.ID || idValue(x.ParentID) != p.ID || g.ListID != first.ID || idValue(g.ParentID) != child.ID || x.Code != child.Code {
		t.Fatal("legacy browser reparent should move subtree safely within the board")
	}
	must(s.RemoveUserFromGroup(ctx, group.ID, member))
	put(two, child.ID, "nest-child", p.ID, 0, 403)
	put(two, child.ID, "after-loss", 0, p.ID, 403)
	call(session, "DELETE", "/me/agents/"+agentNumber(one.Agent.ID), "", "", 200, nil)
	put(one, child.ID, "after-revoke", 0, p.ID, 401)
}
