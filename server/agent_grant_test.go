package main

import (
	"crypto/sha256"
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

// Start with the deployed schema and a real old key, then drive the same
// session and bearer endpoints used by the settings UI and MCP adapter.
func TestAgentLifetimeAndBoardScope(t *testing.T) {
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
	ns := fmt.Sprintf("agent_grants_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	exec := func(q string, args ...any) { t.Helper(); _, err := db.Exec(q, args...); check(err) }
	exec("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")

	originalView := strings.Replace(assignmentSchema,
		`    where k.revoked_at is null and (k.expires_at is null or k.expires_at>now())
      and (k.all_boards or exists (select 1 from agent_boards g where g.agent_id=k.id and g.board_id=b.id));`,
		`    join agent_boards g on g.agent_id=k.id and g.board_id=b.id
    where k.revoked_at is null and k.expires_at>now();`, 1)
	if originalView == assignmentSchema {
		t.Fatal("fixture did not restore original directory")
	}
	exec(schema + agentSchema + analyticsSchema + archiveSchema + cardCodeSchema + originalView)
	s := NewStore(db)
	newUser := func(name string) (User, string) {
		t.Helper()
		u, err := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(err)
		check(s.MarkEmailVerified(ctx, u.Email))
		key, _, err := s.CreateSession(ctx, u.ID, time.Hour)
		check(err)
		return u, key
	}
	owner, session := newUser("owner")
	peer, peerSession := newUser("peer")
	makeBoard := func(uid int64, title string) Board {
		t.Helper()
		b, err := s.CreateBoard(ctx, uid, title)
		check(err)
		return b
	}
	selected := makeBoard(owner.ID, "Selected")
	unselected := makeBoard(owner.ID, "Unselected")
	unrelated := makeBoard(peer.ID, "Private")
	shared := makeBoard(peer.ID, "Shared")
	group, err := s.CreateGroupOwned(ctx, peer.ID, "team")
	check(err)
	check(s.AddBoardToGroup(ctx, shared.ID, group.ID))
	check(s.AddUserToGroup(ctx, group.ID, owner.ID))
	oldToken := "tla_" + strings.Repeat("A", 43)
	digest := sha256.Sum256([]byte(oldToken))
	var oldID int64
	var oldExpiry time.Time
	check(db.QueryRow(`
        insert into agent_keys(user_id,name,token_hash,expires_at) values ($1,'Old',$2,now()+interval '3 days')
        returning id,expires_at`, owner.ID, digest[:]).Scan(&oldID, &oldExpiry))
	exec("insert into agent_boards(agent_id,board_id) values ($1,$2)", oldID, selected.ID)
	check(s.Migrate(ctx))
	check(s.Migrate(ctx))

	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	call := func(cred, method, path, body string, status int, out any) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(cred, "tla_") {
			r.Header.Set("Authorization", "Bearer "+cred)
			r.Header.Set("Idempotency-Key", "test-"+strings.ReplaceAll(path, "/", "_"))
		} else if cred != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: cred})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: got %d, want %d, body %s", method, path, w.Code, status, w.Body.String())
		}
		if out != nil {
			check(json.Unmarshal(w.Body.Bytes(), out))
		}
		return w.Body.String()
	}
	effective := func(token string) agentKey {
		t.Helper()
		var k agentKey
		call(token, "GET", "v1/me", "", 200, &k)
		return k
	}
	assertIDs := func(ids, want []int64) {
		t.Helper()
		slices.Sort(ids)
		slices.Sort(want)
		if !slices.Equal(ids, want) {
			t.Fatalf("boards %+v, want %+v", ids, want)
		}
	}
	legacy := effective(oldToken)
	if legacy.AllBoards || legacy.NeverExpires || legacy.ExpiresAt == nil || !legacy.ExpiresAt.Equal(oldExpiry) {
		t.Fatal("migration changed the legacy grant")
	}
	assertIDs(legacy.BoardIDs, []int64{selected.ID})
	for _, body := range []string{
		`{"name":"conflict","never_expires":true,"expires_days":30,"all_boards":true}`,
		`{"name":"zero","expires_days":0,"all_boards":true}`,
		`{"name":"max","expires_days":366,"all_boards":true}`,
		`{"name":"nil","expires_days":null,"all_boards":true}`,
		`{"name":"scope","never_expires":true}`,
		fmt.Sprintf(`{"name":"mixed","all_boards":true,"board_ids":[%d]}`, selected.ID),
		`{"name":"no write","all_boards":true,"create_boards":true}`,
	} {
		call(session, "POST", "me/agents", body, 400, nil)
	}
	call(session, "POST", "me/agents", fmt.Sprintf(`{"name":"outside","board_ids":[%d]}`, unrelated.ID), 403, nil)
	type grant struct {
		Token string
		Agent agentKey
	}
	issue := func(body string) grant {
		t.Helper()
		var g grant
		raw := call(session, "POST", "me/agents", body, 201, &g)
		if g.Agent.NeverExpires && !strings.Contains(raw, `"expires_at":null`) {
			t.Fatal("null lifetime missing")
		}
		return g
	}
	fixed := issue(fmt.Sprintf(`{"name":"Selected only","board_ids":[%d],"never_expires":true}`, selected.ID))
	assertIDs(effective(fixed.Token).BoardIDs, []int64{selected.ID})
	if !fixed.Agent.NeverExpires || fixed.Agent.ExpiresAt != nil || fixed.Agent.AllBoards {
		t.Fatal("fixed no-expiry")
	}
	finite := issue(`{"name":"All read-only","all_boards":true,"expires_days":1}`)
	if finite.Agent.NeverExpires || finite.Agent.ExpiresAt == nil ||
		finite.Agent.ExpiresAt.Sub(finite.Agent.CreatedAt) != 24*time.Hour {
		t.Fatal("explicit 1d lifetime")
	}
	call(finite.Token, "POST", "v1/boards/"+agentNumber(selected.ID)+"/lists", `{"title":"denied"}`, 403, nil)
	full := issue(`{"name":"Workspace","all_boards":true,"never_expires":true,"write":true,"create_boards":true}`)
	if !full.Agent.AllBoards || !full.Agent.NeverExpires || full.Agent.ExpiresAt != nil || len(full.Agent.BoardIDs) != 0 ||
		!slices.Equal(full.Agent.Permissions, []string{"read", "write", "create_boards"}) {
		t.Fatal("full key shape")
	}
	assertIDs(effective(full.Token).BoardIDs, []int64{selected.ID, unselected.ID, shared.ID})
	call(full.Token, "GET", "v1/boards/"+agentNumber(unrelated.ID), "", 403, nil)
	call(peerSession, "DELETE", "me/agents/"+agentNumber(full.Agent.ID), "", 404, nil)
	call(full.Token, "GET", "me/agents", "", 401, nil)
	newBoard := makeBoard(owner.ID, "Future")
	assertIDs(effective(finite.Token).BoardIDs, []int64{selected.ID, unselected.ID, shared.ID, newBoard.ID})
	call(oldToken, "GET", "v1/boards/"+agentNumber(newBoard.ID), "", 403, nil)
	newPath := "v1/boards/" + agentNumber(newBoard.ID)
	var list List
	call(full.Token, "POST", newPath+"/lists", `{"title":"Tasks"}`, 201, &list)
	var card Card
	call(full.Token, "POST", "v1/lists/"+agentNumber(list.ID)+"/cards", `{"title":"Test"}`, 201, &card)
	path := "v1/card-refs/" + card.Code
	call(full.Token, "GET", path, "", 200, nil)
	call(fixed.Token, "GET", path, "", 404, nil)
	var created struct{ Board Board }
	call(full.Token, "POST", "v1/boards", `{"title":"Agent-created"}`, 201, &created)
	call(full.Token, "GET", "v1/boards/"+agentNumber(created.Board.ID), "", 200, nil)
	check(s.RemoveUserFromGroup(ctx, group.ID, owner.ID))
	call(full.Token, "GET", "v1/boards/"+agentNumber(shared.ID), "", 403, nil)
	assertIDs(effective(full.Token).BoardIDs, []int64{selected.ID, unselected.ID, newBoard.ID, created.Board.ID})

	var profile agentProfile
	call(session, "POST", "me/agent-profiles", fmt.Sprintf(`{"name":"Workspace","email":"fixture@example.invalid","key_ids":[%d]}`, full.Agent.ID), 201, &profile)
	agents, err := boardAgents(ctx, db, newBoard.ID)
	check(err)
	if len(agents) != 1 || agents[0].ID != profile.ID {
		t.Fatal("new key missing from future board assignment directory")
	}
	agents, err = boardAgents(ctx, db, unrelated.ID)
	check(err)
	if len(agents) != 0 {
		t.Fatal("profile escaped board owner scope")
	}
	var profiles []agentProfile
	call(session, "GET", "me/agent-profiles", "", 200, &profiles)
	if len(profiles) != 1 || !slices.Equal(profiles[0].KeyIDs, []int64{full.Agent.ID}) {
		t.Fatal("linked key missing")
	}
	call(session, "DELETE", "me/agents/"+agentNumber(full.Agent.ID), "", 200, nil)
	call(full.Token, "GET", "v1/me", "", 401, nil)
	agents, err = boardAgents(ctx, db, newBoard.ID)
	check(err)
	if len(agents) != 0 {
		t.Fatal("revoked key still eligible")
	}
	exec("update agent_keys set expires_at=now()-interval '1 second' where id=$1", finite.Agent.ID)
	call(finite.Token, "GET", "v1/me", "", 401, nil)
	var keys []agentKey
	response := call(session, "GET", "me/agents", "", 200, &keys)
	if len(keys) != 2 || strings.Contains(response, fixed.Token) {
		t.Fatal("key management list leaked secret or inactive keys")
	}
	check(s.UpdateUserPasswordByEmail(ctx, owner.Email, "fixture-only-reset-password"))
	call(fixed.Token, "GET", "v1/me", "", 401, nil)
}
