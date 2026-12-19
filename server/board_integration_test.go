package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Opt-in; only use an isolated local PostgreSQL test cluster. No application DSN.
func TestBoardContracts(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for local integration tests")
	}
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable", port))
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(err)
	defer db.Close()
	db.SetMaxOpenConns(1)
	ns := fmt.Sprintf("trellolite_test_%d", time.Now().UnixNano())
	// Force every statement to use a unique, disposable fixture schema.
	if _, err = db.Exec("create schema " + ns); err != nil {
		t.Fatal(err)
	}
	defer db.Exec("drop schema " + ns + " cascade")
	_, err = db.Exec("set search_path to " + ns)
	check(err)
	s := NewStore(db)
	ctx := t.Context()
	check(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	newUser := func(name string) (User, string) {
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(e)
		check(s.MarkEmailVerified(ctx, u.Email))
		token, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		check(e)
		return u, token
	}
	alice, owner := newUser("owner")
	bob, member := newUser("member")
	b, e := s.CreateBoard(ctx, alice.ID, "first")
	check(e)
	other, e := s.CreateBoard(ctx, bob.ID, "second")
	check(e)
	l, e := s.CreateList(ctx, b.ID, "queue")
	check(e)
	target, e := s.CreateList(ctx, other.ID, "assigned")
	check(e)
	card, e := s.CreateCard(ctx, l.ID, "sample", "", false)
	check(e)
	parent, e := s.CreateCard(ctx, target.ID, "parent", "", false)
	check(e)
	board, list, item := fmt.Sprintf("/api/boards/%d", b.ID), fmt.Sprintf("/api/lists/%d", l.ID), fmt.Sprintf("/api/cards/%d", card.ID)
	run := func(session, method, path, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if session != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: session})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s status=%d, want %d", method, path, w.Code, status)
		}
		return w.Body.String()
	}
	for _, op := range []struct{ method, path string }{
		{"GET", board}, {"GET", board + "/full"}, {"GET", board + "/members"}, {"GET", board + "/lists"}, {"POST", board + "/lists"},
		{"PATCH", list}, {"DELETE", list}, {"POST", list + "/move"}, {"GET", list + "/cards"}, {"POST", list + "/cards"},
		{"PATCH", item}, {"DELETE", item}, {"POST", item + "/move"}, {"GET", item + "/comments"}, {"POST", item + "/comments"}, {"POST", item + "/share"},
	} {
		t.Run("private "+op.method+" "+op.path, func(t *testing.T) {
			r := httptest.NewRequest(op.method, op.path, nil)
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: member})
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != 403 {
				t.Errorf("private content status=%d, want 403", w.Code)
			}
		})
	}
	refPath := "/api/card-refs/" + strings.ToLower(card.Code)
	run("", "GET", refPath, "", 401)
	run(owner, "GET", "/api/card-refs/bad", "", 400)
	run(member, "GET", refPath, "", 404)
	run(owner, "GET", "/api/card-refs/NOPE-987654321", "", 404)
	run(owner, "GET", refPath, "", 200)
	run(owner, "PATCH", item, `{"code":"NEW-23"}`, 400)
	if card.Code != "FIR-"+agentNumber(card.ID) || !strings.Contains(run(owner, "GET", board+"/full", "", 200), card.Code) {
		t.Fatal("missing board card reference")
	}
	run(owner, "POST", list+"/move", fmt.Sprintf(`{"target_board_id":%d}`, other.ID), 403)
	run(owner, "POST", item+"/move", fmt.Sprintf(`{"target_list_id":%d}`, target.ID), 403)
	run(owner, "PATCH", item, fmt.Sprintf(`{"parent_id":%d}`, parent.ID), 400)
	run(owner, "POST", list+"/cards", fmt.Sprintf(`{"title":"child","parent_id":%d}`, parent.ID), 400)
	checkBoard, checkList, e := s.BoardAndListByCard(ctx, card.ID)
	check(e)
	if checkBoard != b.ID || checkList != l.ID {
		t.Fatal("unexpected reassignment")
	}
	group, e := s.CreateGroupOwned(ctx, alice.ID, "team")
	check(e)
	check(s.AddUserToGroup(ctx, group.ID, bob.ID))
	run(owner, "POST", board+"/groups", fmt.Sprintf(`{"group_id":%d}`, group.ID), 200)
	run(member, "GET", board+"/full", "", 200)
	run(member, "PATCH", board, `{"title":"new"}`, 403)
	run(member, "PATCH", item, `{"title":"new"}`, 200)
	run(member, "POST", item+"/comments", `{"body":"ok"}`, 201)
	var link struct{ Token string }
	check(json.Unmarshal([]byte(run(owner, "POST", item+"/share", "", 200)), &link))
	if link.Token == "" {
		t.Fatal("missing share link")
	}
	public := run("", "GET", "/api/public/share/"+link.Token, "", 200)
	if strings.Contains(public, card.Code) {
		t.Fatal("public link disclosed private reference")
	}
	if !strings.Contains(public, `"body":"ok"`) {
		t.Fatal("shared card comments")
	}
	check(s.RemoveUserFromGroup(ctx, group.ID, bob.ID))
	run(member, "GET", board+"/full", "", 403)
	project, e := s.CreateProject(ctx, alice.ID, "project")
	check(e)
	check(s.SetBoardProject(ctx, b.ID, project.ID))
	check(s.AddProjectMember(ctx, project.ID, bob.ID, 2))
	run(member, "GET", board+"/full", "", 200)
	var child Card
	check(json.Unmarshal([]byte(run(member, "POST", list+"/cards", fmt.Sprintf(`{"title":"child","parent_id":%d}`, card.ID), 201)), &child))
	if child.ParentID == nil || *child.ParentID != card.ID {
		t.Fatal("missing parent")
	}
	// Board/list choices are expectations, never grants. A stale selection
	// must not move the card or publish a move to either board.
	sourceEvents, doneSource := a.bus.Subscribe(b.ID)
	destEvents, doneDest := a.bus.Subscribe(other.ID)
	defer doneSource()
	defer doneDest()
	run(member, "POST", item+"/move", fmt.Sprintf(`{"target_list_id":%d,"target_board_id":%d}`, target.ID, b.ID), 409)
	run(member, "POST", item+"/move", fmt.Sprintf(`{"target_list_id":%d,"expected_list_id":%d}`, target.ID, target.ID), 409)
	if len(sourceEvents) != 0 || len(destEvents) != 0 {
		t.Fatal("stale selection published a move")
	}
	run(member, "POST", item+"/move", fmt.Sprintf(`{"target_list_id":%d}`, target.ID), 200)
	var notification Event
	if len(sourceEvents) != 1 || len(destEvents) != 1 {
		t.Fatal("missing source/destination refresh")
	}
	check(json.Unmarshal(<-sourceEvents, &notification))
	if notification.BoardID != b.ID || notification.Type != "card.moved" || notification.ListID != nil || notification.Payload != nil {
		t.Fatalf("source event must not expose destination: %+v", notification)
	}
	cb, cl, e := s.BoardAndListByCard(ctx, child.ID)
	check(e)
	if cb != other.ID || cl != target.ID {
		t.Fatal("subtree move")
	}
	run(owner, "GET", item+"/comments", "", 403)
	run(owner, "GET", refPath, "", 404)
	var ref cardRef
	check(json.Unmarshal([]byte(run(member, "GET", refPath, "", 200)), &ref))
	if ref.Code != card.Code || ref.BoardID != other.ID || ref.ListID != target.ID || ref.Archived {
		t.Fatal("code did not follow cross-board move")
	}
	if os.Getenv("TRELLOLITE_MOVE_BROWSER") == "1" {
		mux := http.NewServeMux()
		a.routes(mux)
		mux.Handle("GET /web/", http.StripPrefix("/web/", http.FileServer(http.Dir("../web"))))
		mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "../web/index.html") })
		web := httptest.NewServer(withBrowserSecurity(mux))
		defer web.Close()
		cmd := exec.CommandContext(ctx, "node", "../scripts/cross-board-card.browser.cjs", web.URL, agentNumber(b.ID), agentNumber(other.ID), agentNumber(target.ID), agentNumber(alice.ID), agentNumber(bob.ID))
		cmd.Env = append(os.Environ(), "TL_MOVE_FIXTURE_SESSION="+member)
		out, e := cmd.CombinedOutput()
		if e != nil {
			t.Fatalf("cross-board browser: %v: %s", e, out)
		}
		t.Log(string(out))
	}
	run(member, "PATCH", fmt.Sprintf("/api/cards/%d", child.ID), `{"parent_id":0}`, 200)
	run(member, "POST", list+"/move", fmt.Sprintf(`{"target_board_id":%d}`, other.ID), 200)
	run(owner, "GET", list+"/cards", "", 403)
	// No live mail or OAuth calls: verify only the account and session contracts.
	if _, err := s.EnsureOAuthUser(ctx, "fixture", "id", "", "member"); !errors.Is(err, ErrNotFound) {
		t.Fatal("missing identity proof")
	}
	linked, e := s.EnsureOAuthUser(ctx, "fixture", "id", bob.Email, "member")
	check(e)
	if linked.ID != bob.ID {
		t.Fatal("identity mismatch")
	}
	a.putResetToken(alice.Email, "fixture", time.Minute)
	run("", "POST", "/api/auth/reset/confirm", `{"token":"fixture","new_password":"temporary-test-value"}`, 200)
	if _, e = s.UserBySession(ctx, owner); !errors.Is(e, ErrNotFound) {
		t.Fatal("old session still valid")
	}
	_, e = s.Authenticate(ctx, alice.Email, "temporary-test-value")
	check(e)
	_, e = db.Exec("update users set is_active=false where id=$1", bob.ID)
	check(e)
	if _, e = s.UserBySession(ctx, member); !errors.Is(e, ErrNotFound) {
		t.Fatal("disabled user session still valid")
	}
}
