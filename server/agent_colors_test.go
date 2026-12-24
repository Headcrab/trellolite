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

func TestAgentColors(t *testing.T) {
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
	ns := fmt.Sprintf("agent_colors_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	dbExec := func(q string, args ...any) {
		t.Helper()
		_, err := db.Exec(q, args...)
		must(err)
	}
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
	call := func(cred, method, path, key, body string, status int, out any) *httptest.ResponseRecorder {
		t.Helper()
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
		if w.Code != status {
			t.Fatalf("%s %s body=%s: got %d want %d (%s)", method, path, body, w.Code, status, w.Body)
		}
		if out != nil {
			must(json.Unmarshal(w.Body.Bytes(), out))
		}
		return w
	}
	owner, ownerSession := user("owner")
	editor, editorSession := user("editor")
	foreign, foreignSession := user("unrelated")
	board, err := s.CreateBoard(ctx, owner, "Board")
	must(err)
	other, err := s.CreateBoard(ctx, foreign, "Outside")
	must(err)
	list, err := s.CreateList(ctx, board.ID, "List")
	must(err)
	outside, err := s.CreateList(ctx, other.ID, "Other list")
	must(err)
	outsideCard, err := s.CreateCard(ctx, outside.ID, "Other card", "", false)
	must(err)
	group, err := s.CreateGroupOwned(ctx, owner, "team")
	must(err)
	must(s.AddUserToGroup(ctx, group.ID, owner))
	must(s.AddUserToGroup(ctx, group.ID, editor))
	must(s.AddBoardToGroup(ctx, board.ID, group.ID))

	type issueResult struct {
		Token string
		Agent agentKey
	}
	keyFor := func(session, label string, all, write bool) issueResult {
		t.Helper()
		boards := "[]"
		if !all {
			boards = fmt.Sprintf("[%d]", board.ID)
		}
		body := fmt.Sprintf(`{"name":%q,"all_boards":%t,"write":%t,"board_ids":%s}`, label, all, write, boards)
		var out issueResult
		call(session, "POST", "me/agents", "", body, 201, &out)
		if out.Token == "" {
			t.Fatal("missing issued credential")
		}
		return out
	}
	writer := keyFor(ownerSession, "owner writer", false, true)
	member := keyFor(editorSession, "editor writer", false, true)
	reader := keyFor(ownerSession, "owner reader", false, false)
	stranger := keyFor(foreignSession, "other account", true, true)
	boardURL := "v1/boards/" + agentNumber(board.ID)
	listURL := "v1/lists/" + agentNumber(list.ID)
	var card Card
	call(writer.Token, "POST", listURL+"/cards", "create-card",
		fmt.Sprintf(`{"title":"Card","description":"Preserve description","assignee_id":%d,"requested_at":"2026-01-01T00:00:00Z","due_at":"2026-02-01T00:00:00Z"}`, owner), 201, &card)
	cardURL := "v1/cards/" + agentNumber(card.ID)
	baseline := card
	events, stop := a.bus.Subscribe(board.ID)
	defer stop()
	event := func(typ string, id int64) {
		t.Helper()
		select {
		case raw := <-events:
			var event struct {
				Type    string
				BoardID int64 `json:"board_id"`
				Payload map[string]int64
			}
			must(json.Unmarshal(raw, &event))
			if event.Type != typ || event.BoardID != board.ID || len(event.Payload) != 1 || event.Payload["id"] != id {
				t.Fatalf("unexpected event %s", raw)
			}
		default:
			t.Fatalf("missing event %s", typ)
		}
	}
	noEvent := func() {
		t.Helper()
		select {
		case raw := <-events:
			t.Fatalf("unexpected event %s", raw)
		default:
		}
	}

	var b Board
	patch := func(token, path, key, body string, status int, out any) *httptest.ResponseRecorder {
		t.Helper()
		return call(token, "PATCH", path, key, body, status, out)
	}
	const color = `{"color":"#FAa018"}`
	for _, each := range []string{boardURL, listURL, cardURL} {
		patch(ownerSession, each, "cookie-only", color, 401, nil)
		patch(reader.Token, each, "read-only", color, 403, nil)
		patch(stranger.Token, each, "foreign-key", color, 403, nil)
		patch(writer.Token, each, "", color, 400, nil)
		for _, invalid := range []string{
			`{}`, `{"color":null}`, `{"color":123}`, `{"color":"#abc"}`, `{"color":"#ffff0000"}`,
			`{"color":" #faA018"}`, `{"color":"faA018"}`, `{"color":"rgb(0,0,0)"}`, `{"color":"#faG018"}`,
			`{"color":"#faA018","unused":true}`,
		} {
			patch(writer.Token, each, "invalid-example", invalid, 400, nil)
		}
	}
	patch(member.Token, boardURL, "member-board", color, 403, nil)
	patch(writer.Token, "v1/boards/"+agentNumber(other.ID), "foreign-board", color, 403, nil)
	patch(writer.Token, "v1/lists/"+agentNumber(outside.ID), "foreign-list", color, 403, nil)
	patch(writer.Token, "v1/cards/"+agentNumber(outsideCard.ID), "foreign-card", color, 403, nil)
	// Renaming uses the same scoped owner grant as recoloring.
	ownOutside, err := s.CreateBoard(ctx, owner, "Not granted")
	must(err)
	rename := `{"title":"  Рабочий проект  "}`
	patch(writer.Token, "v1/boards/"+agentNumber(ownOutside.ID), "not-granted", rename, 403, nil)
	patch(member.Token, boardURL, "member-rename", rename, 403, nil)
	patch(reader.Token, boardURL, "reader-rename", rename, 403, nil)
	patch(stranger.Token, boardURL, "stranger-rename", rename, 403, nil)
	patch(ownerSession, boardURL, "cookie-rename", rename, 401, nil)
	patch(writer.Token, boardURL, "", rename, 400, nil)
	for _, invalid := range []string{
		`{"title":" "}`, `{"title":""}`, `{"title":7}`, `{"title":null,"color":"#123abc"}`,
		`{"title":"Valid","color":null}`, `{"title":"Valid","color":"bad"}`,
		`{"title":"Valid","unknown":1}`, `{"title":"one\u0000two"}`,
		fmt.Sprintf(`{"title":%q}`, strings.Repeat("я", 201)),
	} {
		patch(writer.Token, boardURL, "invalid-rename", invalid, 400, nil)
	}
	call(writer.Token, "POST", listURL+"/cards", "color-on-create", `{"title":"new","color":"#123abc"}`, 400, nil)
	noEvent()

	patch(writer.Token, boardURL, "board-color", color, 200, &b)
	if b.ID != board.ID || b.Color != "#faa018" || b.Title != board.Title {
		t.Fatalf("unexpected board: %+v", b)
	}
	event("board.updated", board.ID)
	if r := patch(writer.Token, boardURL, "board-color", color, 200, &b); r.Header().Get("Idempotency-Replayed") != "true" {
		t.Fatal("board replay not identified")
	}
	if r := patch(writer.Token, boardURL, "board-color", `{"color":"#123abc"}`, 409, nil); !strings.Contains(r.Body.String(), "idempotency_conflict") {
		t.Fatal("different request reused idempotency key")
	}
	noEvent()

	// A title-only change must preserve color and board identity.
	// Exercise the agent's public HTTP entry point over loopback, not a store helper.
	ts := httptest.NewServer(h)
	defer ts.Close()
	req, err := http.NewRequestWithContext(ctx, http.MethodPatch, ts.URL+"/api/"+boardURL, strings.NewReader(rename))
	must(err)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+writer.Token)
	req.Header.Set("Idempotency-Key", "board-rename")
	resp, err := ts.Client().Do(req)
	must(err)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("title-only board PATCH: got HTTP %d, want 200", resp.StatusCode)
	}
	must(json.NewDecoder(resp.Body).Decode(&b))
	if b.ID != board.ID || b.Title != "Рабочий проект" || b.Color != "#faa018" {
		t.Fatalf("unexpected renamed board: %+v", b)
	}
	event("board.updated", board.ID)
	if r := patch(writer.Token, boardURL, "board-rename", rename, 200, &b); r.Header().Get("Idempotency-Replayed") != "true" {
		t.Fatal("board rename replay not identified")
	}
	patch(writer.Token, boardURL, "board-rename", `{"title":"Different"}`, 409, nil)
	noEvent()
	patch(writer.Token, boardURL, "board-combined", `{"title":"Project","color":"#Aa5511"}`, 200, &b)
	if b.Title != "Project" || b.Color != "#aa5511" {
		t.Fatalf("unexpected combined board update: %+v", b)
	}
	event("board.updated", board.ID)

	var l List
	patch(member.Token, listURL, "list-color", color, 200, &l)
	if l.Title != list.Title || l.Pos != list.Pos || l.Color != "#faa018" {
		t.Fatalf("unexpected list: %+v", l)
	}
	event("list.updated", list.ID)
	patch(member.Token, listURL, "list-title", `{"title":"Renamed","color":"#ee3456"}`, 200, &l)
	if l.Title != "Renamed" || l.Color != "#ee3456" {
		t.Fatalf("unexpected combined list write: %+v", l)
	}
	event("list.updated", list.ID)
	patch(member.Token, cardURL, "card-color", color, 200, &card)
	if card.Color != "#faa018" || card.Title != baseline.Title || card.Description != baseline.Description ||
		card.Pos != baseline.Pos || card.Code != baseline.Code || idValue(card.AssigneeUserID) != owner ||
		card.AssigneeAgentID != nil || card.DueAt == nil || card.RequestedAt == nil ||
		!card.DueAt.Equal(*baseline.DueAt) || !card.RequestedAt.Equal(*baseline.RequestedAt) {
		t.Fatalf("color-only write damaged other card attributes: %+v", card)
	}
	event("card.updated", card.ID)

	var snapshot struct {
		Board Board
		Lists []List
		Cards map[int64][]Card
	}
	call(reader.Token, "GET", boardURL, "", "", 200, &snapshot)
	if snapshot.Board.ID != board.ID || snapshot.Board.Title != "Project" || snapshot.Board.Color != "#aa5511" || snapshot.Cards[list.ID][0].Code != baseline.Code || snapshot.Lists[0].Color != "#ee3456" || snapshot.Cards[list.ID][0].Color != "#faa018" {
		t.Fatal("fresh board read did not reflect all writes")
	}
	for _, x := range []struct {
		path, typ string
		id        int64
	}{
		{boardURL, "board.updated", board.ID}, {listURL, "list.updated", list.ID}, {cardURL, "card.updated", card.ID},
	} {
		r := patch(writer.Token, x.path, "clear-"+x.typ, `{"color":""}`, 200, nil)
		if strings.Contains(r.Body.String(), `"color"`) {
			t.Fatal("cleared color remained in response")
		}
		event(x.typ, x.id)
	}
	r := call(reader.Token, "GET", boardURL, "", "", 200, nil)
	if strings.Contains(r.Body.String(), `"color"`) {
		t.Fatal("fresh board read contained cleared colors")
	}
	var receipts, outbox int
	must(db.QueryRow("select count(*) from agent_actions").Scan(&receipts))
	must(db.QueryRow("select count(*) from assignment_outbox where card_id=$1 and status='pending'", card.ID).Scan(&outbox))
	if receipts != 10 || outbox != 1 {
		t.Fatalf("unexpected side effects: %d receipts (want 10), %d pending (want original 1)", receipts, outbox)
	}

	// The old owner still has membership, but no longer has the stronger
	// owner privilege required to write or replay a board color update.
	dbExec("update boards set created_by=$1 where id=$2", editor, board.ID)
	call(writer.Token, "GET", boardURL, "", "", 200, nil)
	patch(writer.Token, boardURL, "board-color", color, 403, nil)
	patch(writer.Token, boardURL, "new-owner-check", color, 403, nil)
	patch(writer.Token, boardURL, "board-rename", rename, 403, nil)
	patch(member.Token, boardURL, "new-owner-check", color, 200, &b)
	event("board.updated", board.ID)
	must(s.RemoveUserFromGroup(ctx, group.ID, owner))
	patch(writer.Token, cardURL, "clear-card.updated", `{"color":""}`, 403, nil)
	patch(writer.Token, cardURL, "membership-revoked", color, 403, nil)
	noEvent()
}
