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
	"sync"
	"testing"
	"time"
)

func TestOwnerAgentGrantUpdate(t *testing.T) {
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
	ns := fmt.Sprintf("agent_edit_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	exec := func(s string, args ...any) { t.Helper(); _, err := db.Exec(s, args...); must(err) }
	exec("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	store := NewStore(db)
	must(store.Migrate(ctx))
	must(store.Migrate(ctx))
	user := func(name string) (User, string) {
		t.Helper()
		u, err := store.CreateUser(ctx, name+"@example.invalid", "", name)
		must(err)
		must(store.MarkEmailVerified(ctx, u.Email))
		session, _, err := store.CreateSession(ctx, u.ID, time.Hour)
		must(err)
		return u, session
	}
	owner, session := user("owner")
	peer, peerSession := user("peer")
	exec("update users set is_admin=true where id=$1", peer.ID)
	board := func(uid int64, name string) Board {
		t.Helper()
		b, err := store.CreateBoard(ctx, uid, name)
		must(err)
		return b
	}
	b1, b2, private, shared := board(owner.ID, "First"), board(owner.ID, "Second"), board(peer.ID, "Private"), board(peer.ID, "Shared with owner")
	group, err := store.CreateGroupOwned(ctx, peer.ID, "Group")
	must(err)
	must(store.AddBoardToGroup(ctx, shared.ID, group.ID))
	must(store.AddUserToGroup(ctx, group.ID, owner.ID))
	a := newAPI(store, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := testAPI(a)

	run := func(sess, token, method, path, body, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://board.example.invalid/api/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if sess != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: sess})
		}
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
			r.Header.Set("Idempotency-Key", "fixture-"+strings.ReplaceAll(path, "/", "-"))
		}
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, r)
		return out
	}
	call := func(sess, token, method, path, body string, status int, into any) string {
		t.Helper()
		out := run(sess, token, method, path, body, "")
		if out.Code != status {
			t.Fatalf("%s %s: status %d want %d; %s", method, path, out.Code, status, out.Body.String())
		}
		if into != nil {
			must(json.Unmarshal(out.Body.Bytes(), into))
		}
		return out.Body.String()
	}
	type issued struct {
		Token string
		Agent managedAgent
	}
	issue := func(name string) issued {
		t.Helper()
		var g issued
		call(session, "", "POST", "me/agents", fmt.Sprintf(`{"name":%q,"board_ids":[%d],"expires_days":30}`, name, b1.ID), 201, &g)
		return g
	}
	first := issue("Existing delegate")
	keyID := first.Agent.ID
	path := "me/agents/" + agentNumber(keyID)
	boardPath := func(b Board) string { return "v1/boards/" + agentNumber(b.ID) }
	verifyScope := func(want []int64) {
		t.Helper()
		var key agentKey
		response := call("", first.Token, "GET", "v1/me", "", 200, &key)
		if !slices.Equal(key.BoardIDs, want) || strings.Contains(response, "grant_revision") {
			t.Fatalf("unexpected bearer view: %v", key.BoardIDs)
		}
	}
	safeResponse := func(raw string) {
		t.Helper()
		if strings.Contains(raw, first.Token) || strings.Contains(raw, `"token"`) || strings.Contains(raw, "token_hash") {
			t.Fatal("management edit returned a credential")
		}
	}

	var digest []byte
	must(db.QueryRow("select token_hash from agent_keys where id=$1", keyID).Scan(&digest))
	if first.Agent.ID < 1 || first.Agent.Revision != 1 || first.Agent.ExpiresAt == nil {
		t.Fatal("invalid initial grant")
	}
	verifyScope([]int64{b1.ID})
	call("", first.Token, "GET", boardPath(b2), "", 403, nil)
	var profile struct{ ID int64 }
	call(session, "", "POST", "me/agent-profiles", fmt.Sprintf(`{"name":"QA Delegate","email":"delegate@example.invalid","key_ids":[%d]}`, keyID), 201, &profile)
	eligible := func(id int64) bool {
		t.Helper()
		var agents []struct{ ID int64 }
		call(session, "", "GET", "boards/"+agentNumber(id)+"/agents", "", 200, &agents)
		return slices.ContainsFunc(agents, func(a struct{ ID int64 }) bool { return a.ID == profile.ID })
	}
	if eligible(b2.ID) {
		t.Fatal("profile started with extra access")
	}

	full := `{"grant_revision":1,"all_boards":true,"write":true,"create_boards":true,"expiry":"never"}`
	t.Run("session_owner_only", func(t *testing.T) {
		call("", "", "PATCH", path, full, 401, nil)
		call("", first.Token, "PATCH", path, full, 401, nil)
		call(session, first.Token, "PATCH", path, full, 401, nil)
		call(peerSession, "", "PATCH", path, full, 404, nil)
		if w := run(session, "", "PATCH", path, full, "https://unrelated.example.invalid"); w.Code != 403 {
			t.Errorf("cross-origin status %d", w.Code)
		}
		exec("update users set email_verified=false where id=$1", owner.ID)
		call(session, "", "PATCH", path, full, 403, nil)
		exec("update users set email_verified=true where id=$1", owner.ID)
	})
	t.Run("invalid_forms_leave_existing_grant", func(t *testing.T) {
		for _, body := range []string{
			`{}`, `{"grant_revision":1,"all_boards":true,"write":false,"create_boards":true,"expiry":"never"}`,
			`{"grant_revision":1,"all_boards":true,"write":true,"create_boards":true,"expiry":"never","expires_days":30}`,
			`{"grant_revision":1,"all_boards":true,"write":true,"create_boards":true,"expiry":"days","expires_days":0}`,
			`{"grant_revision":1,"all_boards":true,"write":true,"create_boards":true,"expiry":"days","expires_days":366}`,
			`{"grant_revision":1,"all_boards":true,"write":true,"create_boards":true,"expiry":"days","expires_days":null}`,
			`{"grant_revision":1,"all_boards":true,"write":true,"create_boards":true,"expiry":"keep","issuer_id":42}`,
			fmt.Sprintf(`{"grant_revision":1,"all_boards":true,"board_ids":[%d],"write":true,"create_boards":true,"expiry":"keep"}`, b1.ID),
			fmt.Sprintf(`{"grant_revision":1,"all_boards":false,"board_ids":[%d,%d],"write":false,"create_boards":false,"expiry":"keep"}`, b1.ID, b1.ID),
			`{"grant_revision":1,"all_boards":false,"board_ids":[],"write":true,"create_boards":false,"expiry":"keep"}`,
		} {
			call(session, "", "PATCH", path, body, 400, nil)
		}
		rejected := fmt.Sprintf(`{"grant_revision":1,"all_boards":false,"board_ids":[%d,%d],"write":false,"create_boards":false,"expiry":"keep"}`, b2.ID, private.ID)
		call(session, "", "PATCH", path, rejected, 403, nil)
		verifyScope([]int64{b1.ID})
	})
	// Place positive edits in a separate in-memory rate-limit window after
	// validating the full invalid-form matrix; keep the database unchanged.
	a = newAPI(store, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler = testAPI(a)
	t.Run("same_token_new_access", func(t *testing.T) {
		var edited managedAgent
		safeResponse(call(session, "", "PATCH", path, full, 200, &edited))
		if edited.ID != keyID || edited.Name != first.Agent.Name || !edited.CreatedAt.Equal(first.Agent.CreatedAt) ||
			edited.Revision != 2 || !edited.AllBoards || !edited.NeverExpires || edited.ExpiresAt != nil ||
			!slices.Equal(edited.Permissions, []string{"read", "write", "create_boards"}) || len(edited.BoardIDs) != 0 {
			t.Fatal("grant was not changed as requested")
		}
		var now []byte
		must(db.QueryRow("select token_hash from agent_keys where id=$1", keyID).Scan(&now))
		if !slices.Equal(digest, now) {
			t.Fatal("token changed")
		}
		verifyScope([]int64{b1.ID, b2.ID, shared.ID})
		if !eligible(b2.ID) || eligible(shared.ID) {
			t.Fatal("profile links or foreign-owner assignment ACL changed incorrectly")
		}
		future := board(owner.ID, "Future")
		call("", first.Token, "GET", boardPath(future), "", 200, nil)
		call("", first.Token, "GET", boardPath(private), "", 403, nil)
		call("", first.Token, "POST", boardPath(b2)+"/lists", `{"title":"Agent list"}`, 201, nil)
		call("", first.Token, "POST", "v1/boards", `{"title":"Agent board"}`, 201, nil)
		call(session, "", "PATCH", path, full, 409, nil)
	})
	t.Run("explicit_narrowing_keeps_or_changes_expiry", func(t *testing.T) {
		var timed, preserved managedAgent
		body := fmt.Sprintf(`{"grant_revision":2,"all_boards":false,"board_ids":[%d],"write":false,"create_boards":false,"expiry":"days","expires_days":7}`, b1.ID)
		call(session, "", "PATCH", path, body, 200, &timed)
		if timed.ExpiresAt == nil || time.Until(*timed.ExpiresAt) < 6*24*time.Hour || timed.AllBoards {
			t.Fatal("finite grant incorrect")
		}
		body = fmt.Sprintf(`{"grant_revision":3,"all_boards":false,"board_ids":[%d],"write":true,"create_boards":false,"expiry":"keep"}`, b1.ID)
		call(session, "", "PATCH", path, body, 200, &preserved)
		if preserved.ExpiresAt == nil || !preserved.ExpiresAt.Equal(*timed.ExpiresAt) {
			t.Fatal("exact expiry changed under keep")
		}
		verifyScope([]int64{b1.ID})
		call("", first.Token, "GET", boardPath(b2), "", 403, nil)
		call("", first.Token, "POST", "v1/boards", `{"title":"Not permitted"}`, 403, nil)
	})
	t.Run("competing_edits_and_revoke", func(t *testing.T) {
		revisionBody := strings.Replace(full, `"grant_revision":1`, `"grant_revision":4`, 1)
		var results [2]int
		var wg sync.WaitGroup
		for i := range results {
			wg.Go(func() { results[i] = run(session, "", "PATCH", path, revisionBody, "").Code })
		}
		wg.Wait()
		slices.Sort(results[:])
		if results != [2]int{200, 409} {
			t.Fatalf("competing edits got %v", results)
		}
		revisionBody = strings.Replace(full, `"grant_revision":1`, `"grant_revision":5`, 1)
		wg.Go(func() { results[0] = run(session, "", "PATCH", path, revisionBody, "").Code })
		wg.Go(func() { results[1] = run(session, "", "DELETE", path, "", "").Code })
		wg.Wait()
		if (results[0] != 200 && results[0] != 404) || results[1] != 200 {
			t.Fatalf("edit/revoke got %v", results)
		}
		call("", first.Token, "GET", "v1/me", "", 401, nil)
		call(session, "", "PATCH", path, revisionBody, 404, nil)
	})
	t.Run("expired_cannot_reactivate_and_audit", func(t *testing.T) {
		expired := issue("Expired delegate")
		exec("update agent_keys set expires_at=now()-interval '1 second' where id=$1", expired.Agent.ID)
		call(session, "", "PATCH", "me/agents/"+agentNumber(expired.Agent.ID), full, 404, nil)
		ownerLog := call(session, "", "GET", "me/agents/audit", "", 200, nil)
		safeResponse(ownerLog)
		if n := strings.Count(ownerLog, "key.grant_updated"); n != 4 && n != 5 {
			t.Fatalf("expected four or five committed edits in audit: %d", n)
		}
		if raw := call(peerSession, "", "GET", "me/agents/audit", "", 200, nil); strings.Contains(raw, "key.grant_updated") {
			t.Fatal("foreign account has owner audit")
		}
	})
}
