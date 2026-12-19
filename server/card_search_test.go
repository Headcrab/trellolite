package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestCardSearchPreview(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("requires isolated local PostgreSQL")
	}
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ns := fmt.Sprintf("preview_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	sqlExec := func(q string, args ...any) { t.Helper(); _, e := db.ExecContext(ctx, q, args...); check(e) }
	sqlExec("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	check(s.Migrate(ctx))
	user := func(name string) (User, string) {
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(e)
		check(s.MarkEmailVerified(ctx, u.Email))
		tok, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		check(e)
		return u, tok
	}
	me, token := user("reader")
	other, _ := user("other")
	board := func(owner int64, name string) (Board, List) {
		b, e := s.CreateBoard(ctx, owner, name)
		check(e)
		l, e := s.CreateList(ctx, b.ID, "Queue")
		check(e)
		return b, l
	}
	card := func(l List, title, body string) Card {
		c, e := s.CreateCard(ctx, l.ID, title, body, false)
		check(e)
		return c
	}
	_, myList := board(me.ID, "My board")
	groupBoard, groupList := board(other.ID, "Group board")
	projectBoard, projectList := board(other.ID, "Project board")
	_, privateList := board(other.ID, "PRIVATE BOARD")
	group, e := s.CreateGroupOwned(ctx, other.ID, "team")
	check(e)
	check(s.AddBoardToGroup(ctx, groupBoard.ID, group.ID))
	check(s.AddUserToGroup(ctx, group.ID, me.ID))
	project, e := s.CreateProject(ctx, other.ID, "project")
	check(e)
	check(s.SetBoardProject(ctx, projectBoard.ID, project.ID))
	check(s.AddProjectMember(ctx, project.ID, me.ID, 1))
	title := card(myList, "Needle title", "")
	desc := card(groupList, "Visible group", "two NEEDLE words")
	comment := card(projectList, "Visible project", "")
	_, e = s.AddComment(ctx, comment.ID, "needle in comment", &other.ID)
	check(e)
	ru := card(myList, "Съёмка", "Проверка")
	private := card(privateList, "SECRET Needle", "unlisted-only")
	_, e = s.AddComment(ctx, private.ID, "hiddenphrase", &other.ID)
	check(e)
	arch := card(myList, "Stored note", "archiveneedle")
	sqlExec(`update cards set list_id=null,archived_board_id=$1,archived_at=now(),archived_list_id=$2,archived_list_title='Queue',archive_root_id=id where id=$3`, myList.BoardID, myList.ID, arch.ID)
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	mux := http.NewServeMux()
	a.routes(mux)
	lookup := func(q, session string, want int) []cardSuggestion {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/card-search?"+q, nil)
		if session != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: session})
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("search status/cache: %d, %v", w.Code, w.Header())
		}
		if strings.Contains(w.Body.String(), "SECRET") || strings.Contains(w.Body.String(), "PRIVATE BOARD") {
			t.Fatal("private result leaked")
		}
		if want != 200 {
			return nil
		}
		var v []cardSuggestion
		check(json.Unmarshal(w.Body.Bytes(), &v))
		if v == nil {
			t.Fatal("not an array")
		}
		return v
	}
	search := func(term string) []cardSuggestion { return lookup("q="+url.QueryEscape(term), token, 200) }
	for _, bad := range []string{"q=a&q=b", "q=" + strings.Repeat("a", 201), "q=%00", "q=%FF", "extra=1&q=ok"} {
		lookup(bad, token, 400)
	}
	lookup("q=needle", "", 401)
	for _, empty := range []string{"", "    ", "hiddenphrase", "unlisted-only", "%", "nonexistent", private.Code} {
		if v := search(empty); len(v) != 0 {
			t.Fatalf("unexpected %q matches %v", empty, v)
		}
	}
	if ruHits := search("СЪЁМ"); len(ruHits) != 1 || ruHits[0].Code != ru.Code {
		t.Fatal("case-insensitive Cyrillic title")
	}
	v := search("needle")
	if len(v) != 4 || v[0].Code != title.Code {
		t.Fatalf("matches: %+v", v)
	}
	for _, item := range []struct {
		code, kind, excerpt string
		archived            bool
	}{{title.Code, "title", "", false}, {desc.Code, "description", "two NEEDLE words", false}, {comment.Code, "comment", "needle in comment", false}, {arch.Code, "description", "archiveneedle", true}} {
		if !slices.ContainsFunc(v, func(x cardSuggestion) bool {
			return x.Code == item.code && x.Match == item.kind && x.Excerpt == item.excerpt && x.Archived == item.archived
		}) {
			t.Fatalf("missing %#v", item)
		}
	}
	if v = search("#" + strings.ToLower(title.Code)); len(v) < 1 || v[0].Code != title.Code || v[0].Match != "code" {
		t.Fatalf("exact: %v", v)
	}
	if v = search(strings.Split(title.Code, "-")[0] + "-"); len(v) < 1 {
		t.Fatal("partial code not matched")
	}
	for i := 0; i < 12; i++ {
		card(myList, "result-limit", "")
	}
	if len(search("result-limit")) != 10 {
		t.Fatal("preview cap")
	}
	if os.Getenv("TRELLOLITE_SEARCH_BROWSER") == "1" {
		mux.Handle("GET /web/", http.StripPrefix("/web/", http.FileServer(http.Dir("../web"))))
		mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "../web/index.html") })
		srv := httptest.NewServer(withBrowserSecurity(mux))
		defer srv.Close()
		cmd := exec.CommandContext(ctx, "node", "../scripts/card-search.browser.cjs")
		cmd.Env = append(os.Environ(), "TL_PREVIEW_URL="+srv.URL, "TL_PREVIEW_COOKIE="+a.sessionCookieName(), "TL_PREVIEW_SESSION="+token, "TL_PREVIEW_CODE="+title.Code, "TL_PREVIEW_ARCHIVE="+arch.Code)
		out, e := cmd.CombinedOutput()
		if e != nil {
			t.Fatalf("Chromium: %s: %v", out, e)
		}
		t.Log(strings.TrimSpace(string(out)))
	}
	// The very next request after revocation must lose both matches and snippets.
	sqlExec("delete from user_groups where group_id=$1 and user_id=$2", group.ID, me.ID)
	sqlExec("delete from project_members where project_id=$1 and user_id=$2", project.ID, me.ID)
	if len(search("needle")) != 2 || len(search("comment")) != 0 {
		t.Fatal("revoked result returned")
	}
}
