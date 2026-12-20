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
	"testing"
	"time"
)

func TestAgentSidebar(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	ctx := t.Context()
	ns := fmt.Sprintf("agent_sidebar_%d", time.Now().UnixNano())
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
	newBoard := func(uid int64, title string) int64 {
		t.Helper()
		b, e := s.CreateBoard(ctx, uid, title)
		check(e)
		return b.ID
	}
	a, b, hidden, shared, foreign := newBoard(owner.ID, "A"), newBoard(owner.ID, "B"), newBoard(owner.ID, "Excluded"), newBoard(member.ID, "Shared"), newBoard(member.ID, "Private")
	group, err := s.CreateGroupOwned(ctx, member.ID, "Readers")
	check(err)
	check(s.AddUserToGroup(ctx, group.ID, owner.ID))
	check(s.AddBoardToGroup(ctx, shared, group.ID))
	exec("update boards set pos=id*1000")
	folder := func(uid, bid int64, name string) {
		exec("insert into personal_board_folders(user_id,board_id,name) values ($1,$2,$3) on conflict(user_id,board_id) do update set name=excluded.name", uid, bid, name)
	}
	folder(owner.ID, hidden, "NeverDisclose")
	folder(member.ID, shared, "OtherPersonal")
	grant := func(sess, name string, write bool, ids ...int64) string {
		t.Helper()
		payload, e := json.Marshal(map[string]any{"name": name, "board_ids": ids, "write": write})
		check(e)
		w := req(sess, "POST", "/api/me/agents", "", string(payload), 201)
		var data struct{ Token string }
		check(json.Unmarshal(w.Body.Bytes(), &data))
		return data.Token
	}
	writer := grant(session, "Writer", true, a, b, shared)
	reader := grant(session, "Reader", false, a, b, shared)
	peer := grant(memberSession, "Peer", true, shared, foreign)
	const path = "/api/v1/me/sidebar"
	get := func(token string) agentSidebar {
		t.Helper()
		w := req(token, "GET", path, "", "", 200)
		var out agentSidebar
		check(json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}
	ids := func(s agentSidebar) []int64 {
		out := []int64{}
		for _, board := range s.Boards {
			out = append(out, board.ID)
		}
		return out
	}
	body := func(version, fields string) string { return fmt.Sprintf(`{"expected_version":%q,%s}`, version, fields) }
	assign := func(v, n string, set ...int64) string {
		raw, e := json.Marshal(set)
		check(e)
		return body(v, fmt.Sprintf(`"op":"assign","name":%q,"board_ids":%s`, n, raw))
	}
	move := func(v string, src, dst int64, after bool) string {
		return body(v, fmt.Sprintf(`"op":"move","board_id":%d,"anchor_id":%d,"after":%t`, src, dst, after))
	}
	rename := func(v, from, to string) string {
		return body(v, fmt.Sprintf(`"op":"rename","from":%q,"name":%q`, from, to))
	}
	put := func(token, key, input string, status int) *httptest.ResponseRecorder {
		t.Helper()
		return req(token, "POST", path, key, input, status)
	}
	ws := get(writer)
	rs := get(reader)
	if !slices.Equal(ids(ws), []int64{a, b, shared}) || !ws.CanWrite || !ws.Boards[0].CanMove || ws.Boards[2].CanMove || rs.CanWrite || rs.Boards[0].CanMove {
		t.Fatalf("wrong scope/permissions: %+v, %+v", ws, rs)
	}
	req(session, "GET", path, "", "", 401)
	req("", "GET", path, "", "", 401)
	if strings.Contains(req(writer, "GET", path, "", "", 200).Body.String(), "NeverDisclose") || ws.Boards[2].Folder != "" {
		t.Fatal("private folder leaked")
	}
	folder(owner.ID, hidden, "Sprint")
	if get(writer).Version != ws.Version {
		t.Fatal("hidden names affect visible version")
	}
	put(reader, "read-only", assign(rs.Version, "Try", a), 403)
	put(writer, "deny-scope", assign(ws.Version, "Cannot", a, hidden), 403)
	put(writer, "deny-other", assign(ws.Version, "Cannot", foreign), 403)
	put(writer, "foreign-user", body(ws.Version, fmt.Sprintf(`"op":"assign","name":"Bad","board_ids":[%d],"user_id":%d`, a, member.ID)), 400)
	put(writer, "", assign(ws.Version, "No idem", a), 400)
	sub, unsub := api.bus.Subscribe(a)
	defer unsub()
	pair := assign(ws.Version, "Sprint", a, shared)
	w := put(writer, "assign-pair", pair, 200)
	var first agentSidebar
	check(json.Unmarshal(w.Body.Bytes(), &first))
	if first.Version == ws.Version || first.Boards[0].Folder != "Sprint" || first.Boards[1].Folder != "" || first.Boards[2].Folder != "Sprint" {
		t.Fatalf("wrong assignment: %+v", first)
	}
	if put(writer, "assign-pair", pair, 200).Header().Get("Idempotency-Replayed") != "true" {
		t.Fatal("missing replay")
	}
	put(writer, "stale-put", assign(ws.Version, "Stale", b), 409)
	put(writer, "name-valid", assign(first.Version, strings.Repeat("x", 81), b), 400)
	put(writer, "rename-ok", rename(first.Version, "Sprint", "Work"), 200)
	var hiddenFolder string
	check(db.QueryRow("select name from personal_board_folders where user_id=$1 and board_id=$2", owner.ID, hidden).Scan(&hiddenFolder))
	if hiddenFolder != "Sprint" || get(peer).Boards[0].Folder != "OtherPersonal" {
		t.Fatal("cross-scope or cross-account write")
	}
	ws = get(writer)
	put(writer, "read-only-share", move(ws.Version, shared, a, false), 403)
	put(writer, "denied-anchor", move(ws.Version, a, hidden, false), 403)
	var positions = []int64{}
	for _, id := range []int64{hidden, shared, foreign} {
		var p int64
		check(db.QueryRow("select pos from boards where id=$1", id).Scan(&p))
		positions = append(positions, p)
	}
	put(writer, "move-board", move(ws.Version, b, a, false), 200)
	if !slices.Equal(ids(get(writer)), []int64{b, a, shared}) {
		t.Fatal("move not persisted")
	}
	for i, id := range []int64{hidden, shared, foreign} {
		var p int64
		check(db.QueryRow("select pos from boards where id=$1", id).Scan(&p))
		if p != positions[i] {
			t.Fatal("non-source position changed")
		}
	}
	ws = get(writer)
	put(writer, "clear-folder", assign(ws.Version, "", a), 200)
	put(writer, "join-folder", assign(get(writer).Version, "Next", b), 200)
	put(writer, "collision", rename(get(writer).Version, "Work", "Next"), 409)
	select {
	case <-sub:
		t.Fatal("private sidebar broadcast")
	default:
	}

	// Two keys for one issuer both read the same opaque version, but only one
	// write may commit. Their edits target different rows in the namespace.
	writer2 := grant(session, "Second Writer", true, a, b, shared)
	version := get(writer).Version
	if version != get(writer2).Version {
		t.Fatal("same scope should have the same view")
	}
	responses := make(chan int, 2)
	go func() { responses <- send(writer, "POST", path, "parallel-a", assign(version, "alpha", a)).Code }()
	go func() { responses <- send(writer2, "POST", path, "parallel-b", assign(version, "beta", b)).Code }()
	status := map[int]int{}
	for range 2 {
		status[<-responses]++
	}
	if status[200] != 1 || status[409] != 1 {
		t.Fatalf("parallel CAS: %v", status)
	}
	// A retry must re-read the current snapshot even after ACL changes.
	check(s.RemoveUserFromGroup(ctx, group.ID, owner.ID))
	if !slices.Equal(ids(get(writer)), []int64{b, a}) {
		t.Fatal("lost group ACL still visible")
	}
	replay := put(writer, "assign-pair", pair, 200)
	if strings.Contains(replay.Body.String(), "Work") {
		t.Fatal("replay disclosed lost scope")
	}
	put(writer, "acl-denied", assign(get(writer).Version, "X", shared), 403)
	exec("delete from agent_boards where agent_id=(select id from agent_keys where name='Writer') and board_id=$1", a)
	put(writer, "assign-pair", pair, 403)
	exec("update agent_keys set revoked_at=now() where name='Writer'")
	req(writer, "GET", path, "", "", 401)
	put(writer, "assign-pair", pair, 401)
	exec("update users set is_active=false where id=$1", member.ID)
	req(peer, "GET", path, "", "", 401)
}
