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

func TestCommentAuthorLabel(t *testing.T) {
	for _, label := range []string{"person@example.invalid", "test TLA_not-a-real-token", "who\u202E", "\x01profile", strings.Repeat("a", 81), ""} {
		if got := commentLabel(label, "fallback"); got != "fallback" {
			t.Errorf("unusable label %q accepted", label)
		}
	}
	if got := commentLabel("  Проверенный агент  ", "fallback"); got != "Проверенный агент" {
		t.Errorf("valid label changed: %q", got)
	}
}

func TestAgentCommentAuthorship(t *testing.T) {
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
	ns := fmt.Sprintf("comment_authorship_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	_, err = db.ExecContext(ctx, schema+agentSchema+agentGrantSchema+analyticsSchema+archiveSchema+cardCodeSchema+assignmentSchema+groupAgentSchema)
	must(err)
	s := NewStore(db)
	user := func(name, email string) (int64, string) {
		t.Helper()
		u, e := s.CreateUser(ctx, email, "", name)
		must(e)
		must(s.MarkEmailVerified(ctx, u.Email))
		session, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		must(e)
		return u.ID, session
	}
	owner, ownerSession := user("Alex", "owner@example.invalid")
	peer, peerSession := user("Peer", "peer@example.invalid")
	local, e := s.CreateBoard(ctx, owner, "Local")
	must(e)
	shared, e := s.CreateBoard(ctx, peer, "Group board")
	must(e)
	foreign, e := s.CreateBoard(ctx, peer, "Private")
	must(e)
	group, e := s.CreateGroupOwned(ctx, peer, "Shared group")
	must(e)
	must(s.AddUserToGroup(ctx, group.ID, owner))
	must(s.AddBoardToGroup(ctx, shared.ID, group.ID))
	makeCard := func(board Board, title string) Card {
		t.Helper()
		list, e := s.CreateList(ctx, board.ID, "Work")
		must(e)
		// Seed against the legacy schema; current CreateCard reads newer fields.
		var c Card
		e = db.QueryRowContext(ctx, "insert into cards(list_id,title) values($1,$2) returning id", list.ID, title).Scan(&c.ID)
		must(e)
		return c
	}
	card := makeCard(local, "Main")
	groupCard := makeCard(shared, "Shared")
	foreignCard := makeCard(foreign, "Private")
	// Boot a real pre-feature comment, then migrate twice without inferring
	// which legacy comments were originally typed by a person or a key.
	_, err = db.Exec("insert into comments(card_id,body,user_id) values($1,'legacy comment',$2)", card.ID, owner)
	must(err)
	must(s.Migrate(ctx))
	must(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	call := func(cred, method, path, key, body string, want int, out any) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "/api"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		if strings.HasPrefix(cred, "tla_") {
			req.Header.Set("Authorization", "Bearer "+cred)
		} else if cred != "" {
			req.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: cred})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		if out != nil {
			must(json.Unmarshal(w.Body.Bytes(), out))
		}
		return w
	}
	type issued struct {
		Token string
		Agent managedAgent
	}
	issueBody := func(name string, write, allow bool) string {
		return fmt.Sprintf(`{"name":%q,"board_ids":[%d,%d],"write":%t,"allow_owner_comments":%t}`, name, local.ID, shared.ID, write, allow)
	}
	var on, off, reader, privateName issued
	call(ownerSession, "POST", "/me/agents", "", issueBody("Visible key", true, false), 201, &on)
	call(ownerSession, "POST", "/me/agents", "", fmt.Sprintf(`{"name":"Default key","board_ids":[%d],"write":true}`, local.ID), 201, &off)
	call(ownerSession, "POST", "/me/agents", "", issueBody("Readonly", false, false), 201, &reader)
	call(ownerSession, "POST", "/me/agents", "", issueBody("cannot opt in read-only", false, true), 400, nil)
	call(ownerSession, "POST", "/me/agents", "", issueBody("fallback@example.invalid", true, true), 201, &privateName)
	var profile agentProfile
	call(ownerSession, "POST", "/me/agent-profiles", "", fmt.Sprintf(`{"name":"Agent profile","email":"private-profile@example.invalid","key_ids":[%d]}`, on.Agent.ID), 201, &profile)
	cp := func(id int64) string { return "/cards/" + agentNumber(id) }
	path := func(id int64) string { return "/v1" + cp(id) + "/comments" }
	var meta agentKey
	w := call(off.Token, "GET", "/v1/me", "", "", 200, &meta)
	if meta.AllowOwnerComments || !strings.Contains(w.Body.String(), `"allow_owner_comments":false`) {
		t.Fatal("legacy key default incorrect")
	}
	ownerPost := `{"body":"on behalf","author_mode":"owner"}`
	assertCode := func(w *httptest.ResponseRecorder, want string) {
		t.Helper()
		var x agentError
		must(json.Unmarshal(w.Body.Bytes(), &x))
		if x.Code != want {
			t.Fatalf("code %q want %q", x.Code, want)
		}
	}
	assertCode(call(on.Token, "POST", path(card.ID), "owner-note", ownerPost, 403, nil), "owner_comments_disabled")
	call(reader.Token, "POST", path(card.ID), "owner-note", ownerPost, 403, nil)
	call(on.Token, "POST", path(foreignCard.ID), "blocked-note", ownerPost, 403, nil)
	for _, invalid := range []string{
		`{"body":"text","author_mode":null}`, `{"body":"text","author_mode":""}`, `{"body":"text","author_mode":"OWNER"}`, `{"body":"text","author_id":2}`,
		`{"body":"text","author":"fake"}`, `{"body":"text","user_id":2}`, `{"body":"text","author_mode":true}`, `{"body":" "}`,
	} {
		call(on.Token, "POST", path(card.ID), "invalid-note", invalid, 400, nil)
	}
	var human Comment
	call(ownerSession, "POST", cp(card.ID)+"/comments", "", `{"body":"human typed"}`, 201, &human)
	if human.Author != "Alex" || human.AuthorMode != "" || human.AuthorAgent != "" || idValue(human.UserID) != owner {
		t.Fatal("ordinary signed-in comments changed")
	}

	authGrant := func(rev int64, write bool, extra string) string {
		return fmt.Sprintf(`{"grant_revision":%d,"all_boards":false,"board_ids":[%d,%d],"write":%t,"create_boards":false,"expiry":"keep"%s}`, rev, local.ID, shared.ID, write, extra)
	}
	kpath := "/me/agents/" + agentNumber(on.Agent.ID)
	call(on.Token, "PATCH", kpath, "", authGrant(on.Agent.Revision, true, `,"allow_owner_comments":true`), 401, nil)
	call(peerSession, "PATCH", kpath, "", authGrant(on.Agent.Revision, true, `,"allow_owner_comments":true`), 404, nil)
	call(ownerSession, "PATCH", kpath, "", authGrant(on.Agent.Revision, false, `,"allow_owner_comments":true`), 400, nil)
	var opt managedAgent
	call(ownerSession, "PATCH", kpath, "", authGrant(on.Agent.Revision, true, `,"allow_owner_comments":true`), 200, &opt)
	if !opt.AllowOwnerComments {
		t.Fatal("grant was not set")
	}
	call(ownerSession, "PATCH", kpath, "", authGrant(opt.Revision, true, ""), 200, &opt)
	if !opt.AllowOwnerComments {
		t.Fatal("omission dropped permission")
	}
	call(on.Token, "GET", "/v1/me", "", "", 200, &meta)
	if !meta.AllowOwnerComments || len(meta.Permissions) != 2 {
		t.Fatal("permission capability not reflected independently")
	}
	var keys []managedAgent
	call(ownerSession, "GET", "/me/agents", "", "", 200, &keys)
	if len(keys) != 4 {
		t.Fatal("unexpected key count")
	}
	found := false
	for _, k := range keys {
		if k.ID == on.Agent.ID && k.AllowOwnerComments {
			found = true
		}
	}
	if !found {
		t.Fatal("own key list missing opt-in")
	}

	events, stop := a.bus.Subscribe(local.ID)
	defer stop()
	readEvent := func(want Comment) {
		t.Helper()
		select {
		case raw := <-events:
			var ev struct {
				Type    string
				Payload Comment
			}
			must(json.Unmarshal(raw, &ev))
			if ev.Type != "comment.created" || ev.Payload.ID != want.ID || ev.Payload.Author != want.Author || ev.Payload.AuthorMode != want.AuthorMode || ev.Payload.AuthorAgent != want.AuthorAgent {
				t.Fatal("event lost or misattributed comment")
			}
		default:
			t.Fatal("missing comment event")
		}
	}
	noEvent := func() {
		t.Helper()
		select {
		case <-events:
			t.Fatal("unexpected comment event on replay/error")
		default:
		}
	}
	var ordinary, delegated, unshared, redacted Comment
	call(on.Token, "POST", path(card.ID), "agent-note", `{"body":"agent wrote"}`, 201, &ordinary)
	if ordinary.Author != "Agent profile" || ordinary.AuthorMode != "agent" || ordinary.AuthorAgent != "" || ordinary.UserID != nil {
		t.Fatalf("wrong agent sender: %+v", ordinary)
	}
	readEvent(ordinary)
	call(on.Token, "POST", path(card.ID), "owner-note", ownerPost, 201, &delegated)
	if delegated.Author != "Alex" || delegated.AuthorMode != "owner" || delegated.AuthorAgent != "Agent profile" || idValue(delegated.UserID) != owner {
		t.Fatalf("owner provenance missing: %+v", delegated)
	}
	readEvent(delegated)
	w = call(on.Token, "POST", path(card.ID), "owner-note", ownerPost, 201, nil)
	if w.Header().Get("Idempotency-Replayed") != "true" {
		t.Fatal("not marked as replay")
	}
	assertCode(call(on.Token, "POST", path(card.ID), "owner-note", `{"body":"on behalf","author_mode":"agent"}`, 409, nil), "idempotency_conflict")
	noEvent()
	call(on.Token, "POST", path(groupCard.ID), "group-note", `{"body":"agent on group board","author_mode":"agent"}`, 201, &unshared)
	if unshared.Author != "Visible key" || unshared.UserID != nil {
		t.Fatal("unshared profile exposed on group board")
	}
	call(privateName.Token, "POST", path(card.ID), "label-private", `{"body":"safe"}`, 201, &redacted)
	if redacted.Author != "Agent" {
		t.Fatal("unsafe configured key shown")
	}
	readEvent(redacted)
	var auditCount int
	must(db.QueryRow(`select count(*) from agent_actions a join comments m on m.id=a.resource_id
	      where a.action='comment.created' and a.agent_id=$1 and m.author_agent_key_id=$1`, on.Agent.ID).Scan(&auditCount))
	if auditCount != 3 {
		t.Fatalf("expected 3 authentic key actions, got %d", auditCount)
	}

	// Disabling or downgrading prevents both new owner-mode calls and a
	// retry that might otherwise appear as a fresh privileged success.
	call(ownerSession, "PATCH", kpath, "", authGrant(opt.Revision, true, `,"allow_owner_comments":false`), 200, &opt)
	assertCode(call(on.Token, "POST", path(card.ID), "owner-note", ownerPost, 403, nil), "owner_comments_disabled")
	assertCode(call(on.Token, "POST", path(card.ID), "owner-new", ownerPost, 403, nil), "owner_comments_disabled")
	noEvent()
	call(ownerSession, "PATCH", kpath, "", authGrant(opt.Revision, true, `,"allow_owner_comments":true`), 200, &opt)
	call(ownerSession, "PATCH", kpath, "", authGrant(opt.Revision, false, ""), 200, &opt)
	if opt.AllowOwnerComments {
		t.Fatal("downgrade retained opt-in")
	}
	call(ownerSession, "PATCH", kpath, "", authGrant(opt.Revision, true, ""), 200, &opt)
	if opt.AllowOwnerComments {
		t.Fatal("write restoration revived owner opt-in")
	}
	call(ownerSession, "PATCH", kpath, "", authGrant(opt.Revision-1, true, `,"allow_owner_comments":true`), 409, nil)

	_, err = db.Exec("update users set name='Renamed owner' where id=$1", owner)
	must(err)
	_, err = db.Exec("update agent_profiles set name='Renamed profile' where id=$1", profile.ID)
	must(err)
	// Human and agent owner edits on a board owned by another user.
	{
		base := cp(groupCard.ID) + "/comments"
		var own Comment
		call(ownerSession, "POST", base, "", `{"body":"personal"}`, 201, &own)
		for _, session := range []string{ownerSession, peerSession} {
			var rows []Comment
			call(session, "GET", base, "", "", 200, &rows)
			if len(rows) != 2 || rows[0].CanEdit != (session == ownerSession) || rows[1].CanEdit != (session == ownerSession) {
				t.Fatalf("wrong permissions: %+v", rows)
			}
		}
		events, stop := a.bus.Subscribe(shared.ID)
		defer stop()
		for _, before := range []Comment{unshared, own} {
			suffix := "/comments/" + agentNumber(before.ID)
			url := cp(groupCard.ID) + suffix
			const edit = `{"body":"updated"}`
			call("", "PATCH", url, "", edit, 401, nil)
			call(on.Token, "PATCH", url, "", edit, 401, nil)
			call(peerSession, "PATCH", url, "", edit, 403, nil) // even the board owner
			call(ownerSession, "PATCH", cp(card.ID)+suffix, "", edit, 403, nil)
			call(ownerSession, "PATCH", url, "", `{"body":"  "}`, 400, nil)
			call(ownerSession, "PATCH", url, "", `{"body":"fake","user_id":2}`, 400, nil)
			if len(events) != 0 {
				t.Fatal("failed edits sent an event")
			}
			call(ownerSession, "PATCH", url, "", edit, 200, nil)
			select {
			case raw := <-events:
				var ev struct {
					Type    string
					Payload Comment
				}
				must(json.Unmarshal(raw, &ev))
				if ev.Type != "comment.updated" || ev.Payload.ID != before.ID || ev.Payload.Body != "updated" || ev.Payload.CanEdit {
					t.Fatalf("bad edit event: %s", raw)
				}
			default:
				t.Fatal("missing edit event")
			}
		}
		var rows []Comment
		call(peerSession, "GET", base, "", "", 200, &rows)
		if len(rows) != 2 {
			t.Fatal("expected two edited comments")
		}
		for i, before := range []Comment{unshared, own} {
			got := rows[i]
			if got.Body != "updated" || got.EditedAt == nil || got.ID != before.ID || !got.CreatedAt.Equal(before.CreatedAt) ||
				got.Author != before.Author || got.AuthorMode != before.AuthorMode || idValue(got.UserID) != idValue(before.UserID) {
				t.Fatalf("edit changed attribution or failed: %+v", got)
			}
		}
		must(s.RemoveUserFromGroup(ctx, group.ID, owner))
		call(ownerSession, "PATCH", base+"/"+agentNumber(unshared.ID), "", `{"body":"lost access"}`, 403, nil)
	}

	must(s.AddUserToGroup(ctx, group.ID, owner))
	// A personal phone key needs independent consent, even if it may post as the owner.
	editURL := func(id int64) string { return "/v1/comments/" + agentNumber(id) }
	const change = `{"body":"**Markdown**\n- done"}`
	call(privateName.Token, "PATCH", editURL(ordinary.ID), "phone-disabled", change, 403, nil)
	var phone issued
	call(ownerSession, "POST", "/me/agents", "", fmt.Sprintf(`{"name":"Phone","board_ids":[%d,%d],"write":true,"allow_comment_edits":true}`, local.ID, shared.ID), 201, &phone)
	if !phone.Agent.AllowCommentEdits {
		t.Fatal("missing personal key grant")
	}
	var visible []Comment
	call(phone.Token, "GET", path(card.ID), "", "", 200, &visible)
	if len(visible) != 5 || !visible[1].CanEdit || !visible[2].CanEdit || !visible[3].CanEdit {
		t.Fatal("missing editable comments")
	}
	var theirs Comment
	call(peerSession, "POST", cp(groupCard.ID)+"/comments", "", `{"body":"peer"}`, 201, &theirs)
	visible = nil
	call(phone.Token, "GET", path(groupCard.ID), "", "", 200, &visible)
	if visible[len(visible)-1].CanEdit {
		t.Fatal("other author editable")
	}
	call(phone.Token, "PATCH", editURL(theirs.ID), "phone-foreign", change, 403, nil)
	call(phone.Token, "PATCH", editURL(human.ID), "phone-invalid", `{"body":" "}`, 400, nil)
	call(phone.Token, "PATCH", editURL(human.ID), "phone-invalid", `{"body":"fake","author_mode":"owner"}`, 400, nil)
	for _, cm := range []Comment{ordinary, delegated, human} {
		key := "phone-edit-" + agentNumber(cm.ID)
		var edited Comment
		call(phone.Token, "PATCH", editURL(cm.ID), key, change, 200, &edited)
		if edited.ID != cm.ID || edited.AuthorMode != cm.AuthorMode || edited.AuthorAgent != cm.AuthorAgent || edited.Body != "**Markdown**\n- done" || edited.EditedAt == nil {
			t.Fatalf("unexpected edit: %+v", edited)
		}
		retry := call(phone.Token, "PATCH", editURL(cm.ID), key, change, 200, nil)
		if retry.Header().Get("Idempotency-Replayed") != "true" {
			t.Fatal("missing edit receipt")
		}
	}
	var updatedPhone managedAgent
	call(ownerSession, "PATCH", "/me/agents/"+agentNumber(phone.Agent.ID), "", authGrant(phone.Agent.Revision, true, `,"allow_comment_edits":false`), 200, &updatedPhone)
	if updatedPhone.AllowCommentEdits {
		t.Fatal("edit grant not removed")
	}
	call(phone.Token, "PATCH", editURL(human.ID), "phone-edit-"+agentNumber(human.ID), change, 403, nil)
	call(phone.Token, "PATCH", editURL(human.ID), "phone-new", change, 403, nil)

	call(ownerSession, "DELETE", kpath, "", "", 200, nil)
	for _, cm := range []Comment{ordinary, delegated} {
		call(ownerSession, "PATCH", cp(card.ID)+"/comments/"+agentNumber(cm.ID), "", `{"body":"after revocation"}`, 200, nil)
	}
	verifyRead := func(raw string, items []Comment) {
		t.Helper()
		if strings.Contains(raw, "example.invalid") || strings.Contains(raw, "author_agent_key_id") || len(items) != 5 {
			t.Fatalf("unexpected private or duplicate comment data: %s", raw)
		}
		for _, cm := range items[2:4] {
			if cm.Body != "after revocation" || cm.EditedAt == nil {
				t.Fatal("missing agent owner edit")
			}
		}
		if items[0].AuthorMode != "" || items[0].Author != "Renamed owner" || items[1].AuthorMode != "" {
			t.Fatal("historical commenter behavior regressed")
		}
		if items[2].Author != "Agent profile" || items[2].AuthorMode != "agent" || items[3].Author != "Alex" || items[3].AuthorMode != "owner" || items[3].AuthorAgent != "Agent profile" {
			t.Fatal("historical agent name or sponsorship not preserved")
		}
	}
	for _, look := range []struct{ cred, url string }{{ownerSession, cp(card.ID) + "/comments"}, {off.Token, path(card.ID)}} {
		var got []Comment
		raw := call(look.cred, "GET", look.url, "", "", 200, &got).Body.String()
		verifyRead(raw, got)
		if got[2].CanEdit != (look.cred == ownerSession) {
			t.Fatal("edit permission outside browser session")
		}
	}
	var sh struct{ Token string }
	call(ownerSession, "POST", cp(card.ID)+"/share", "", "", 200, &sh)
	var share struct{ Comments []Comment }
	raw := call("", "GET", "/public/share/"+sh.Token, "", "", 200, &share).Body.String()
	verifyRead(raw, share.Comments)
	call(ownerSession, "POST", cp(card.ID)+"/archive", "", fmt.Sprintf(`{"board_id":%d}`, local.ID), 200, nil)
	var archived []Comment
	raw = call(ownerSession, "GET", cp(card.ID)+"/archive/comments?board_id="+agentNumber(local.ID), "", "", 200, &archived).Body.String()
	verifyRead(raw, archived)
	if archived[2].CanEdit || share.Comments[2].CanEdit {
		t.Fatal("editing offered in a read-only view")
	}
	call(ownerSession, "PATCH", cp(card.ID)+"/comments/"+agentNumber(human.ID), "", `{"body":"archived"}`, 403, nil)
	call(off.Token, "GET", path(card.ID), "", "", 403, nil)
}
