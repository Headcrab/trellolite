package main

import (
	"context"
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

func TestAgentGroupMembership(t *testing.T) {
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
	ns := fmt.Sprintf("group_agents_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	// Start from the former view shape, then apply and reapply the
	// normal migration before any group API accesses the directory.
	_, err = db.ExecContext(ctx, schema+agentSchema+agentGrantSchema+analyticsSchema+archiveSchema+cardCodeSchema+assignmentSchema)
	must(err)
	must(s.Migrate(ctx))
	must(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	user := func(name string) (int64, string) {
		t.Helper()
		u, e := s.CreateUser(ctx, strings.ReplaceAll(strings.ToLower(name), " ", "_")+"@example.invalid", "", name)
		must(e)
		must(s.MarkEmailVerified(ctx, u.Email))
		tok, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		must(e)
		return u.ID, tok
	}
	tokOwner, ownerSession := user("Board owner")
	tokLead, leadSession := user("Group manager")
	tokMember, memberSession := user("Ordinary member")
	_, strangerSession := user("Unrelated")
	perform := func(session, token, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if session != "" {
			req.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: session})
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Idempotency-Key", "group-related-write")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}
	call := func(cred, method, path, body string, status int, out any) string {
		t.Helper()
		session, token := cred, ""
		if strings.HasPrefix(cred, "tla_") {
			session, token = "", cred
		}
		w := perform(session, token, method, path, body)
		if w.Code != status {
			t.Fatalf("%s %s: %d want %d: %s", method, path, w.Code, status, w.Body)
		}
		if out != nil {
			must(json.Unmarshal(w.Body.Bytes(), out))
		}
		return w.Body.String()
	}
	group, e := s.CreateGroupOwned(ctx, tokLead, "Shared team")
	must(e)
	another, e := s.CreateGroupOwned(ctx, tokLead, "Second team")
	must(e)
	must(s.AddUserToGroup(ctx, group.ID, tokOwner))
	must(s.AddUserToGroup(ctx, group.ID, tokMember))
	must(s.AddUserToGroup(ctx, another.ID, tokOwner))
	_, e = db.Exec("update user_groups set role=2 where user_id=$1 and group_id=$2", tokOwner, group.ID)
	must(e)
	board, e := s.CreateBoard(ctx, tokOwner, "Shared within key")
	must(e)
	outsideBoard, e := s.CreateBoard(ctx, tokOwner, "Shared, not in key")
	must(e)
	list, e := s.CreateList(ctx, board.ID, "Queue")
	must(e)
	attach := func(sess string, bid, gid int64) {
		call(sess, "POST", fmt.Sprintf("/boards/%d/groups", bid), fmt.Sprintf(`{"group_id":%d}`, gid), 200, nil)
	}
	attach(ownerSession, board.ID, group.ID)
	attach(ownerSession, board.ID, another.ID)
	attach(ownerSession, outsideBoard.ID, group.ID)
	type grant struct {
		Token string
		Agent agentKey
	}
	mint := func(sess string, bid int64, name string) grant {
		t.Helper()
		var g grant
		call(sess, "POST", "/me/agents", fmt.Sprintf(`{"name":%q,"board_ids":[%d]}`, name, bid), 201, &g)
		return g
	}
	profile := func(sess, name string, kid int64) agentProfile {
		t.Helper()
		var p agentProfile
		call(sess, "POST", "/me/agent-profiles", fmt.Sprintf(`{"name":%q,"email":%q,"key_ids":[%d]}`, name, strings.ToLower(name)+"@example.invalid", kid), 201, &p)
		return p
	}
	directKey := mint(ownerSession, board.ID, "Direct read-only key")
	direct := profile(ownerSession, "Direct", directKey.Agent.ID)
	memberKey := mint(leadSession, board.ID, "Scoped read-only key")
	inGroup := profile(leadSession, "Helper", memberKey.Agent.ID)
	var unlinked agentProfile
	call(leadSession, "POST", "/me/agent-profiles", `{"name":"Pending","email":"pending@example.invalid","key_ids":[]}`, 201, &unlinked)
	originalMe := call(memberKey.Token, "GET", "/v1/me", "", 200, nil)
	gp := func(gid int64) string { return fmt.Sprintf("/groups/%d/agents", gid) }
	gpath := gp(group.ID)
	listMembers := func(sess string, gid int64) groupAgentOptions {
		t.Helper()
		var x groupAgentOptions
		raw := call(sess, "GET", gp(gid), "", 200, &x)
		if strings.Contains(raw, "@") || strings.Contains(raw, "key_ids") || strings.Contains(raw, "role") || x.Agents == nil || x.Available == nil {
			t.Fatal("group directory leaked or returned malformed list")
		}
		return x
	}
	choices := func(sess string, bid int64, want ...int64) {
		t.Helper()
		path := fmt.Sprintf("/boards/%d/agents", bid)
		if strings.HasPrefix(sess, "tla_") {
			path = "/v1" + path
		}
		var got []agentOption
		raw := call(sess, "GET", path, "", 200, &got)
		if strings.Contains(raw, "@") || len(got) != len(want) {
			t.Fatalf("unexpected options: %s", raw)
		}
		for _, id := range want {
			found := false
			for _, p := range got {
				if p.ID == id {
					found = true
				}
			}
			if !found {
				t.Fatalf("missing assignable profile %d", id)
			}
		}
	}
	delta := func(add, remove []int64) string {
		if add == nil {
			add = []int64{}
		}
		if remove == nil {
			remove = []int64{}
		}
		b, _ := json.Marshal(groupAgentChanges{Add: add, Remove: remove})
		return string(b)
	}
	edit := func(sess string, gid int64, add, remove []int64, status int) {
		t.Helper()
		call(sess, "PATCH", gp(gid), delta(add, remove), status, nil)
	}
	ids := func(p ...agentProfile) []int64 {
		out := []int64{}
		for _, x := range p {
			out = append(out, x.ID)
		}
		return out
	}

	if x := listMembers(leadSession, group.ID); len(x.Agents) != 0 || len(x.Available) != 2 {
		t.Fatal("default picker is not owner filtered")
	}
	if x := listMembers(ownerSession, group.ID); len(x.Available) != 1 || x.Available[0].ID != direct.ID {
		t.Fatal("foreign profiles leaked as candidates")
	}
	for _, sesh := range []string{memberSession, strangerSession} {
		call(sesh, "GET", gpath, "", 403, nil)
		edit(sesh, group.ID, ids(inGroup), nil, 403)
	}
	call(memberKey.Token, "GET", gpath, "", 401, nil)
	if got := perform(leadSession, memberKey.Token, "GET", gpath, "").Code; got != 401 {
		t.Fatalf("mixed auth allowed: %d", got)
	}
	edit(ownerSession, group.ID, ids(inGroup), nil, 400)
	choices(memberSession, board.ID, direct.ID)
	edit(leadSession, group.ID, ids(inGroup, unlinked), nil, 200)
	edit(leadSession, group.ID, ids(inGroup), nil, 200)
	choices(memberSession, board.ID, direct.ID, inGroup.ID)
	choices(directKey.Token, board.ID, direct.ID, inGroup.ID)
	choices(leadSession, outsideBoard.ID)
	if x := listMembers(ownerSession, group.ID); len(x.Agents) != 2 || len(x.Available) != 1 {
		t.Fatal("manager group membership inconsistent")
	}
	for _, invalid := range []string{
		`{"add":[0],"remove":[]}`, `{"add":null}`, `{"roles":[2]}`,
		fmt.Sprintf(`{"add":[%d,%d]}`, inGroup.ID, inGroup.ID),
		fmt.Sprintf(`{"add":[%d],"remove":[%d]}`, inGroup.ID, inGroup.ID),
	} {
		call(leadSession, "PATCH", gpath, invalid, 400, nil)
	}
	// The failed addition must not commit an otherwise valid removal.
	edit(leadSession, group.ID, ids(direct), ids(inGroup), 400)
	choices(memberSession, board.ID, direct.ID, inGroup.ID)
	edit(leadSession, another.ID, ids(inGroup), nil, 200)
	choices(memberSession, board.ID, direct.ID, inGroup.ID) // deduplicated
	edit(ownerSession, group.ID, nil, ids(inGroup), 200)
	choices(memberSession, board.ID, direct.ID, inGroup.ID) // still shared by group 2
	edit(leadSession, another.ID, nil, ids(inGroup), 200)
	choices(memberSession, board.ID, direct.ID)
	edit(leadSession, group.ID, ids(inGroup), nil, 200)
	call(memberKey.Token, "GET", fmt.Sprintf("/v1/boards/%d", outsideBoard.ID), "", 403, nil)
	call(memberKey.Token, "POST", fmt.Sprintf("/v1/lists/%d/cards", list.ID), `{"title":"Readonly"}`, 403, nil)
	var me1, me2 agentKey
	must(json.Unmarshal([]byte(originalMe), &me1))
	call(memberKey.Token, "GET", "/v1/me", "", 200, &me2)
	if fmt.Sprint(me1.BoardIDs) != fmt.Sprint(me2.BoardIDs) || fmt.Sprint(me1.Permissions) != fmt.Sprint(me2.Permissions) {
		t.Fatal("group profile membership changed bearer grant")
	}
	var assigned Card
	call(memberSession, "POST", fmt.Sprintf("/lists/%d/cards", list.ID), fmt.Sprintf(`{"title":"Assign helper","assignee_agent_id":%d}`, inGroup.ID), 201, &assigned)
	if assigned.Assignee != "Helper" || idValue(assigned.AssigneeAgentID) != inGroup.ID {
		t.Fatal("group profile not assignable")
	}
	var outbox int
	must(db.QueryRow("select count(*) from assignment_outbox where card_id=$1 and profile_id=$2 and status='pending'", assigned.ID, inGroup.ID).Scan(&outbox))
	if outbox != 1 {
		t.Fatal("missing intended outbox entry")
	}
	// An expired linked key only removes eligibility; it never grants
	// a future unlinked key the assigned profile's authority.
	_, e = db.Exec("update agent_keys set expires_at=now()-interval '1 second' where id=$1", memberKey.Agent.ID)
	must(e)
	_ = mint(leadSession, board.ID, "Unlinked replacement")
	choices(memberSession, board.ID, direct.ID)
	call(memberSession, "POST", fmt.Sprintf("/lists/%d/cards", list.ID), fmt.Sprintf(`{"title":"Stale choice","assignee_agent_id":%d}`, inGroup.ID), 400, nil)
	worked, e := a.sendNextAssignment(ctx, func(context.Context, assignmentMessage) error {
		t.Fatal("ineligible group agent received queued email")
		return nil
	})
	must(e)
	if !worked {
		t.Fatal("pending notice was not reconciled")
	}
	var status string
	must(db.QueryRow("select status from assignment_outbox where card_id=$1", assigned.ID).Scan(&status))
	if status != "cancelled" {
		t.Fatalf("wanted cancelled, got %q", status)
	}
	must(s.RemoveUserFromGroup(ctx, group.ID, tokLead))
	if x := listMembers(ownerSession, group.ID); len(x.Agents) != 0 {
		t.Fatal("group departure did not cascade linked profiles")
	}
	choices(memberSession, board.ID, direct.ID)
	call(leadSession, "GET", gpath, "", 403, nil)
}
