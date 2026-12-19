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
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Cookie and bearer entry points, real throwaway PostgreSQL; no mail worker.
func TestTaskCreatorAndReview(t *testing.T) {
	port, e := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if e != nil || port < 1024 || port > 65535 {
		t.Skip("set isolated PostgreSQL test port")
	}
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("review_%d", time.Now().UnixNano())
	db, e := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(e)
	defer db.Close()
	runSQL := func(q string, v ...any) { t.Helper(); _, e := db.Exec(q, v...); check(e) }
	runSQL("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	check(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	user := func(n string) (User, string) {
		u, e := s.CreateUser(ctx, n+"@example.invalid", "", n)
		check(e)
		check(s.MarkEmailVerified(ctx, u.Email))
		v, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		check(e)
		return u, v
	}
	author, A := user("Author")
	usr, B := user("Worker")
	_, D := user("Outsider")
	board, e := s.CreateBoard(ctx, author.ID, "Task Board")
	check(e)
	work, e := s.CreateList(ctx, board.ID, "Work")
	check(e)
	review, e := s.CreateList(ctx, board.ID, "На проверке")
	check(e)
	group, e := s.CreateGroupOwned(ctx, author.ID, "team")
	check(e)
	check(s.AddBoardToGroup(ctx, board.ID, group.ID))
	check(s.AddUserToGroup(ctx, group.ID, usr.ID))
	request := func(actor, method, path, body, key string, want int) []byte {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(actor, "tla_") {
			r.Header.Set("Authorization", "Bearer "+actor)
			if key != "" {
				r.Header.Set("Idempotency-Key", key)
			}
		} else if actor != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: actor})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s got %d want %d: %s", method, path, w.Code, want, w.Body.String())
		}
		return w.Body.Bytes()
	}
	prof := func(name, c string, write bool) (int64, int64, string) {
		t.Helper()
		var id, k int64
		check(db.QueryRow("insert into agent_profiles(user_id,name,email) values($1,$2,$3) returning id", author.ID, name, name+"@example.invalid").Scan(&id))
		token := "tla_" + strings.Repeat(c, 43)
		sum := sha256.Sum256([]byte(token))
		check(db.QueryRow("insert into agent_keys(user_id,name,token_hash,can_write,all_boards,profile_id) values($1,$2,$3,$4,true,$5) returning id", author.ID, name+" key", sum[:], write, id).Scan(&k))
		return id, k, token
	}
	agent, _, token := prof("Agent", "X", true)
	_, _, wrong := prof("Other", "Y", true)
	_, _, readonly := prof("Read", "Z", false)
	card := func(actor, body string) Card {
		t.Helper()
		prefix := ""
		if strings.HasPrefix(actor, "tla_") {
			prefix = "v1/"
		}
		var c Card
		check(json.Unmarshal(request(actor, "POST", fmt.Sprintf("%slists/%d/cards", prefix, work.ID), body, "create-key-"+fmt.Sprint(time.Now().UnixNano()), 201), &c))
		return c
	}
	info := func(actor string, c Card) reviewState {
		t.Helper()
		prefix := ""
		if strings.HasPrefix(actor, "tla_") {
			prefix = "v1/"
		}
		var v reviewState
		check(json.Unmarshal(request(actor, "GET", fmt.Sprintf("%scards/%d/review", prefix, c.ID), "", "", 200), &v))
		return v
	}
	send := func(actor string, c Card, key string, want int) {
		t.Helper()
		prefix := ""
		if strings.HasPrefix(actor, "tla_") {
			prefix = "v1/"
		}
		request(actor, "POST", fmt.Sprintf("%scards/%d/review", prefix, c.ID), "{}", key, want)
	}
	cc := card(A, fmt.Sprintf(`{"title":"From human","assignee_agent_id":%d,"requested_at":"2026-12-01T12:00:00Z"}`, agent))
	if v := info(token, cc); v.Creator != "Author" || v.CreatorKind != "human" || !v.CanRequest {
		t.Fatalf("human creation: %+v", v)
	}
	send(A, cc, "wrong-account", 403)
	send(wrong, cc, "wrong-agent", 403)
	send(readonly, cc, "read-only1", 403)
	send(D, cc, "outsider1", 403)
	request("", "GET", fmt.Sprintf("cards/%d/review", cc.ID), "", "", 401)
	request(token, "POST", fmt.Sprintf("v1/cards/%d/review", cc.ID), `{"reviewer":7}`, "wrong-input", 400)
	send(token, cc, "review-first", 200)
	send(token, cc, "review-first", 200)
	send(token, cc, "review-other", 409)
	var count int
	var aid, lid int64
	var stamp time.Time
	check(db.QueryRow("select list_id,assignee_agent_id,requested_at from cards where id=$1", cc.ID).Scan(&lid, &aid, &stamp))
	if lid != review.ID || aid != agent || stamp.UTC().Format(time.RFC3339) != "2026-12-01T12:00:00Z" {
		t.Fatalf("placement %d:%d assignee %d:%d request %s", lid, review.ID, aid, agent, stamp)
	}
	check(db.QueryRow("select count(*) from card_review_requests where card_id=$1 and closed_at is null", cc.ID).Scan(&count))
	if count != 1 {
		t.Fatal("duplicate request")
	}
	if v := info(A, cc); v.Reviewer != "Author" || v.RequestedAt == nil || v.CanRequest {
		t.Fatal(v)
	}
	bcards, e := s.CardsByList(ctx, review.ID)
	check(e)
	if len(bcards) != 1 || bcards[0].Reviewer != "Author" {
		t.Fatal(bcards)
	}
	request(A, "POST", fmt.Sprintf("cards/%d/move", cc.ID), fmt.Sprintf(`{"target_list_id":%d}`, work.ID), "", 200)
	if v := info(token, cc); v.Reviewer != "" || !v.CanRequest {
		t.Fatal(v)
	}
	ca := card(token, fmt.Sprintf(`{"title":"From agent","assignee_id":%d}`, usr.ID))
	if v := info(B, ca); v.Creator != "Agent" || v.CreatorKind != "agent" || !v.CanRequest {
		t.Fatal(v)
	}
	// New agent creator is the profile AS OF CREATION. It is never its owner.
	send(A, ca, "wrong-owner", 403)
	send(B, ca, "send-agent", 200)
	if v := info(B, ca); v.Reviewer != "Agent" || v.CanRequest {
		t.Fatal(v)
	}
	void, e := s.CreateCard(ctx, work.ID, "Legacy", "", false)
	check(e)
	runSQL("update cards set assignee_user_id=$1 where id=$2", usr.ID, void.ID)
	check(s.Migrate(ctx))
	if v := info(B, void); v.Creator != "" || v.CanRequest {
		t.Fatal(v)
	}
	send(B, void, "legacy-unknown", 409)
	// Simulate pre-migration creation records. Human attribution is evidence;
	// a key's present link is not past evidence. Do not manufacture a profile.
	runSQL("delete from card_creators where card_id in ($1,$2)", cc.ID, ca.ID)
	check(s.Migrate(ctx))
	if v := info(token, cc); v.Creator != "Author" || !v.CanRequest {
		t.Fatal(v)
	}
	request(A, "POST", fmt.Sprintf("cards/%d/move", ca.ID), fmt.Sprintf(`{"target_list_id":%d}`, work.ID), "", 200)
	if v := info(B, ca); v.Creator != "Agent key" || v.CanRequest {
		t.Fatal(v)
	}
	send(B, ca, "old-profile", 409)
	// A creator who lost eligibility cannot be sent the task even when the assignee remains eligible.
	peer := card(B, fmt.Sprintf(`{"title":"User leaves","assignee_id":%d}`, author.ID))
	runSQL("delete from user_groups where user_id=$1 and group_id=$2", usr.ID, group.ID)
	send(A, peer, "left-user", 409)
	check(s.AddUserToGroup(ctx, group.ID, usr.ID))
	// Cross-board creator history is redacted for a viewer without access to the origin.
	target, e := s.CreateBoard(ctx, usr.ID, "Peer board")
	check(e)
	l, e := s.CreateList(ctx, target.ID, "Work")
	check(e)
	own := card(A, `{"title":"Moved task"}`)
	request(B, "POST", fmt.Sprintf("cards/%d/move", own.ID), fmt.Sprintf(`{"target_list_id":%d}`, l.ID), "", 200)
	runSQL("delete from user_groups where user_id=$1 and group_id=$2", usr.ID, group.ID)
	if v := info(B, own); v.Creator != "" || v.CreatorKind != "" {
		t.Fatal("leaked origin", v)
	}
	check(s.AddUserToGroup(ctx, group.ID, usr.ID))
	dup, e := s.CreateList(ctx, board.ID, "Review")
	check(e)
	if v := info(token, cc); v.CanRequest || v.Reason != "review_column" {
		t.Fatal(v)
	}
	send(token, cc, "ambiguous-column", 409)
	runSQL("delete from lists where id=$1", dup.ID)
	if os.Getenv("TRELLOLITE_REVIEW_BROWSER") == "1" {
		real := card(A, fmt.Sprintf(`{"title":"Browser handoff","assignee_id":%d}`, usr.ID))
		mux := http.NewServeMux()
		a.routes(mux)
		mux.Handle("GET /web/", http.StripPrefix("/web/", http.FileServer(http.Dir("../web"))))
		mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "../web/index.html") })
		ts := httptest.NewServer(withBrowserSecurity(mux))
		defer ts.Close()
		cmd := exec.Command("node", "../scripts/review.browser.cjs", ts.URL, real.Code)
		cmd.Env = append(os.Environ(), "TL_REVIEW_LOCAL_TEST_SESSION="+B)
		if out, e := cmd.CombinedOutput(); e != nil {
			t.Fatalf("browser: %v %s", e, out)
		} else {
			t.Log(string(out))
		}
		if v := info(B, real); v.Reviewer != "Author" {
			t.Fatal(v)
		}
	}
}
