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

func TestAgentCardLifecycle(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	ctx := t.Context()
	ns := fmt.Sprintf("agent_card_lifecycle_%d", time.Now().UnixNano())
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
			t.Fatalf("%s %s returned %d, want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		return w
	}
	b1, e := s.CreateBoard(ctx, owner.ID, "Source")
	check(e)
	b2, e := s.CreateBoard(ctx, member.ID, "Target")
	check(e)
	foreign, e := s.CreateBoard(ctx, member.ID, "Not in ACL")
	check(e)
	g, e := s.CreateGroupOwned(ctx, member.ID, "Shared")
	check(e)
	check(s.AddUserToGroup(ctx, g.ID, owner.ID))
	check(s.AddBoardToGroup(ctx, b2.ID, g.ID))
	l1, e := s.CreateList(ctx, b1.ID, "Source private title")
	check(e)
	l2, e := s.CreateList(ctx, b2.ID, "Target title")
	check(e)
	l3, e := s.CreateList(ctx, b2.ID, "Restore here")
	check(e)
	card, e := s.CreateCard(ctx, l1.ID, "Parent", "Data", false)
	check(e)
	kid, e := s.CreateCard(ctx, l1.ID, "Child", "Child content", false)
	check(e)
	exec("update cards set parent_card_id=$1,priority=3 where id=$2", card.ID, kid.ID)
	com, e := s.AddComment(ctx, card.ID, "kept", &owner.ID)
	check(e)
	exec("insert into card_attachments(card_id,comment_id,filename,media_type,size_bytes,payload) values($1,$2,'fixture.txt','text/plain',3,'abc')", card.ID, com.ID)
	grant := func(sess, name string, write bool, ids ...int64) string {
		t.Helper()
		p, e := json.Marshal(map[string]any{"name": name, "write": write, "board_ids": ids})
		check(e)
		w := req(sess, "POST", "/api/me/agents", "", string(p), 201)
		var data struct{ Token string }
		check(json.Unmarshal(w.Body.Bytes(), &data))
		return data.Token
	}
	w := grant(session, "Full", true, b1.ID, b2.ID)
	rd := grant(session, "Read", false, b1.ID, b2.ID)
	src := grant(session, "Source", true, b1.ID)
	dst := grant(session, "Target", true, b2.ID)
	outsider := grant(memberSession, "Other", true, foreign.ID)
	cp := "/api/v1/cards/" + agentNumber(card.ID)
	arc := "/api/v1/boards/" + agentNumber(b2.ID) + "/archive"
	move := func(source, il, target, ol int64) string {
		return fmt.Sprintf(`{"source_board_id":%d,"expected_list_id":%d,"target_board_id":%d,"target_list_id":%d,"new_index":2147483647}`, source, il, target, ol)
	}
	body := move(b1.ID, l1.ID, b2.ID, l2.ID)
	for _, key := range []string{src, dst, rd, outsider} {
		req(key, "POST", cp+"/transfer", "nok-scope", body, 403)
	}
	req(session, "POST", cp+"/transfer", "no-cookie", body, 401)
	req(w, "POST", cp+"/transfer", "bad-index", move(b1.ID, l2.ID, b2.ID, l2.ID), 409)
	req(w, "POST", cp+"/transfer", "bad-target", move(b1.ID, l1.ID, b2.ID, l1.ID), 409)
	req(w, "POST", cp+"/transfer", "", body, 400)
	req(src, "GET", arc, "", "", 403)
	req(outsider, "GET", cp+"/history", "", "", 403)
	assertList := func(list int64) {
		t.Helper()
		for _, id := range []int64{card.ID, kid.ID} {
			var got sql.NullInt64
			var priority int
			check(db.QueryRow("select list_id, priority from cards where id=$1", id).Scan(&got, &priority))
			if id == kid.ID && priority != 3 {
				t.Fatal("moving/archive/restore discarded child priority")
			}
			if got.Int64 != list {
				t.Fatalf("card %d in %v want %d", id, got, list)
			}
		}
	}
	assertList(l1.ID)
	// An ineligible assignee on a descendant rejects the whole subtree/receipt/historical events.
	guest, _ := user("source-guest")
	sg, e := s.CreateGroupOwned(ctx, owner.ID, "Source group")
	check(e)
	check(s.AddUserToGroup(ctx, sg.ID, guest.ID))
	check(s.AddBoardToGroup(ctx, b1.ID, sg.ID))
	exec("update cards set assignee_user_id=$1 where id=$2", guest.ID, kid.ID)
	if resp := req(w, "POST", cp+"/transfer", "move-guard", body, 409); !strings.Contains(resp.Body.String(), "ineligible_assignee") {
		t.Fatal(resp.Body.String())
	}
	assertList(l1.ID)
	exec("update cards set assignee_user_id=null where id=$1", kid.ID)
	// Fill the destination with compressed synthetic quota bytes; exactly the same
	// quota as web uploads. Failure must leave the source tree and its receipt alone.
	budget, e := s.CreateCard(ctx, l2.ID, "Budget", "", false)
	check(e)
	exec("insert into card_attachments(card_id,filename,media_type,size_bytes,payload) select $1,'quota.bin','application/octet-stream',$2,repeat('q',$2)::bytea from generate_series(1,32)", budget.ID, attachmentMax)
	if resp := req(w, "POST", cp+"/transfer", "move-guard", body, 409); !strings.Contains(resp.Body.String(), "attachment_quota") {
		t.Fatal(resp.Body.String())
	}
	assertList(l1.ID)
	exec("delete from card_attachments where card_id=$1", budget.ID)
	es, end := api.bus.Subscribe(b1.ID)
	defer end()
	resp := req(w, "POST", cp+"/transfer", "move-guard", body, 200)
	assertList(l2.ID)
	decodePlace := func(raw string, board, list int64) {
		t.Helper()
		var got struct {
			ID    int64 `json:"id"`
			Board int64 `json:"board_id"`
			List  int64 `json:"list_id"`
		}
		check(json.Unmarshal([]byte(raw), &got))
		if got.ID != card.ID || got.Board != board || got.List != list {
			t.Fatalf("wrong placement: %s", raw)
		}
	}
	decodePlace(resp.Body.String(), b2.ID, l2.ID)
	var msg Event
	check(json.Unmarshal(<-es, &msg))
	if msg.BoardID != b1.ID || msg.Payload != nil {
		t.Fatal("source event reveals destination")
	}
	if req(w, "POST", cp+"/transfer", "move-guard", body, 200).Header().Get("Idempotency-Replayed") != "true" {
		t.Fatal("missing replay")
	}
	var par int64
	var code string
	check(db.QueryRow("select parent_card_id,code from cards where id=$1", kid.ID).Scan(&par, &code))
	if par != card.ID || code != kid.Code {
		t.Fatal("child identity or nesting lost")
	}
	history := func(token string) []historyEntry {
		t.Helper()
		res := req(token, "GET", cp+"/history", "", "", 200)
		var h struct {
			Board  int64          `json:"board_id"`
			Card   int64          `json:"card_id"`
			Events []historyEntry `json:"events"`
		}
		check(json.Unmarshal(res.Body.Bytes(), &h))
		if h.Board != b2.ID || h.Card != card.ID {
			t.Fatalf("wrong history location: %s", res.Body.String())
		}
		return h.Events
	}
	all := history(w)
	limited := history(dst)
	if len(all) == 0 || len(limited) == 0 || len(all) <= len(limited) {
		t.Fatalf("history scopes %d vs %d", len(all), len(limited))
	}
	for _, v := range limited {
		if v.FromBoard != nil && *v.FromBoard == b1.ID || v.ToBoard != nil && *v.ToBoard == b1.ID || v.FromTitle == l1.Title || v.ToTitle == l1.Title {
			t.Fatal("history leaked source")
		}
	}
	req(src, "GET", cp+"/history", "", "", 403)
	req(w, "GET", cp+"/history?before=0", "", "", 400)
	req(w, "GET", cp+"/history?junk=1", "", "", 400)
	req(w, "GET", cp+"/history?before="+agentNumber(all[0].ID), "", "", 200)
	ar := fmt.Sprintf(`{"board_id":%d,"expected_list_id":%d}`, b2.ID, l2.ID)
	req(rd, "POST", cp+"/archive", "arch-read", ar, 403)
	req(src, "POST", cp+"/archive", "arch-deny", ar, 403)
	req(w, "POST", cp+"/archive", "arch-stale", fmt.Sprintf(`{"board_id":%d,"expected_list_id":%d}`, b2.ID, l1.ID), 409)
	assertList(l2.ID)
	req(w, "POST", cp+"/archive", "arch-write", ar, 200)
	assertList(0)
	req(w, "GET", cp, "", "", 403)
	var view struct {
		Board Board
		Cards []archivedCard
		Lists []List
		Can   bool `json:"can_restore"`
	}
	check(json.Unmarshal(req(rd, "GET", arc, "", "", 200).Body.Bytes(), &view))
	if view.Can || view.Board.ID != b2.ID || len(view.Cards) != 2 || len(view.Lists) != 2 || view.Cards[0].ArchivedBy != "Full" {
		t.Fatalf("bad archived view: %+v", view)
	}
	comments := req(w, "GET", cp+"/archive/comments", "", "", 200)
	var cms []Comment
	check(json.Unmarshal(comments.Body.Bytes(), &cms))
	if len(cms) != 1 || cms[0].ID != com.ID || cms[0].CanEdit {
		t.Fatal("archive comment mismatch")
	}
	page := history(w)
	if page[0].Kind != "archive" || page[0].ActorKind != "agent" {
		t.Fatalf("wrong actor: %+v", page[0])
	}
	var at time.Time
	for _, c := range view.Cards {
		if c.ID == card.ID {
			at = c.ArchivedAt
		}
	}
	restore := func(when time.Time, lid int64) string {
		return fmt.Sprintf(`{"board_id":%d,"expected_archived_at":%q,"target_list_id":%d}`, b2.ID, when.Format(time.RFC3339Nano), lid)
	}
	req(w, "POST", cp+"/restore", "stale-date", restore(at.Add(time.Hour), l3.ID), 409)
	req(w, "POST", cp+"/restore", "cross-list", restore(at, l1.ID), 409)
	assertList(0)
	req(w, "POST", cp+"/restore", "restore-one", restore(at, l3.ID), 200)
	assertList(l3.ID)
	req(w, "POST", cp+"/restore", "restore-one", restore(at, l3.ID), 200)
	req(w, "GET", cp+"/archive/comments", "", "", 409)
	var n int
	check(db.QueryRow("select count(*) from card_attachments where card_id=$1 and comment_id=$2", card.ID, com.ID).Scan(&n))
	if n != 1 {
		t.Fatal("file detached")
	}
	check(s.RemoveUserFromGroup(ctx, g.ID, owner.ID))
	req(w, "GET", arc, "", "", 403)
	req(w, "POST", cp+"/transfer", "move-guard", body, 403)
	exec("update agent_keys set revoked_at=now() where name='Full'")
	req(w, "GET", cp+"/history", "", "", 401)
	req(w, "POST", cp+"/restore", "restore-one", restore(at, l3.ID), 401)
}
