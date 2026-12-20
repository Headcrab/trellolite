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
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestAgentWorkspaceSearchQuery(t *testing.T) {
	for _, s := range []string{"", "q=x&q=y", "q=x&board_id=1", "q=%FF", "q=%00", "q=%GG", "q=" + strings.Repeat("A", 201), "q=" + strings.Repeat("+", 4096)} {
		if _, err := parseAgentWorkspaceSearch(s); err != badInput {
			t.Fatal("invalid query accepted")
		}
	}
	for _, term := range []string{"", "СЪЁМ", strings.Repeat("Я", 200)} {
		got, err := parseAgentWorkspaceSearch("q=" + url.QueryEscape("  "+term+"  "))
		if got != term || err != nil {
			t.Fatalf("valid query rejected: %v", err)
		}
	}
}

func TestAgentWorkspaceSearchScope(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT to isolated loopback PostgreSQL")
	}
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ns := fmt.Sprintf("agent_workspace_search_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	exec := func(q string, args ...any) {
		t.Helper()
		_, err := db.ExecContext(ctx, q, args...)
		check(err)
	}
	exec("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	store := NewStore(db)
	check(store.Migrate(ctx))
	user := func(name string) (User, string) {
		t.Helper()
		u, e := store.CreateUser(ctx, name+"@example.invalid", "", name)
		check(e)
		check(store.MarkEmailVerified(ctx, u.Email))
		session, _, e := store.CreateSession(ctx, u.ID, time.Hour)
		check(e)
		return u, session
	}
	owner, cookie := user("search-owner")
	other, _ := user("search-other")
	board := func(uid int64, name string) List {
		t.Helper()
		b, e := store.CreateBoard(ctx, uid, name)
		check(e)
		l, e := store.CreateList(ctx, b.ID, "Queue")
		check(e)
		return l
	}
	makeCard := func(l List, title, desc string) Card {
		t.Helper()
		c, e := store.CreateCard(ctx, l.ID, title, desc, false)
		check(e)
		return c
	}
	owned := board(owner.ID, "Owned")
	sibling := board(owner.ID, "Another owned")
	shared := board(other.ID, "Group")
	projectList := board(other.ID, "Project")
	private := board(other.ID, "Private-only")
	group, e := store.CreateGroupOwned(ctx, other.ID, "shared group")
	check(e)
	check(store.AddBoardToGroup(ctx, shared.BoardID, group.ID))
	check(store.AddUserToGroup(ctx, group.ID, owner.ID))
	proj, e := store.CreateProject(ctx, other.ID, "test project")
	check(e)
	check(store.SetBoardProject(ctx, projectList.BoardID, proj.ID))
	check(store.AddProjectMember(ctx, proj.ID, owner.ID, 1))

	title := makeCard(owned, "Съёмка Needle", "")
	desc := makeCard(owned, "Description", strings.Repeat("я", 60)+" Needle "+strings.Repeat("я", 140))
	comment := makeCard(shared, "Group", "")
	_, e = store.AddComment(ctx, comment.ID, "Visible comment Needle", &other.ID)
	check(e)
	arch := makeCard(projectList, "Project archive", "")
	_, e = store.AddComment(ctx, arch.ID, "Archived comment Needle", &other.ID)
	check(e)
	exec(`update cards set list_id=null,archived_board_id=$1,archived_at=now(),archived_list_id=$2,
		archived_list_title='Queue',archive_root_id=id where id=$3`, projectList.BoardID, projectList.ID, arch.ID)
	unselected := makeCard(sibling, "Sibling Needle", "")
	sensitive := makeCard(private, "private-search-fixture Needle", "private-description-fixture")
	_, e = store.AddComment(ctx, sensitive.ID, "private-comment-fixture", &other.ID)
	check(e)

	a := newAPI(store, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	call := func(method, path, token, session, body string, status int) []byte {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if session != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: session})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		if strings.HasPrefix(path, "/api/v1/card-search?") && method == http.MethodGet && !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("missing no-store")
		}
		if strings.Contains(w.Body.String(), "private-search-fixture") || strings.Contains(w.Body.String(), "private-description-fixture") ||
			strings.Contains(w.Body.String(), "private-comment-fixture") || strings.Contains(w.Body.String(), "Private-only") {
			t.Fatal("search exceeded board scope")
		}
		return w.Body.Bytes()
	}
	type grant struct {
		Token string
		Agent agentKey
	}
	issue := func(body string) grant {
		t.Helper()
		var g grant
		check(json.Unmarshal(call(http.MethodPost, "/api/me/agents", "", cookie, body, 201), &g))
		return g
	}
	fixed := issue(fmt.Sprintf(`{"name":"Selected","board_ids":[%d,%d,%d],"never_expires":true}`, owned.BoardID, shared.BoardID, projectList.BoardID))
	all := issue(`{"name":"All read","all_boards":true,"never_expires":true}`)
	if !slices.Equal(fixed.Agent.Permissions, []string{"read"}) || !slices.Equal(all.Agent.Permissions, []string{"read"}) {
		t.Fatal("search fixtures should be read-only")
	}
	search := func(g grant, term string) map[int64]agentCardSuggestion {
		t.Helper()
		var hits []agentCardSuggestion
		check(json.Unmarshal(call(http.MethodGet, "/api/v1/card-search?q="+url.QueryEscape(term), g.Token, "", "", 200), &hits))
		if hits == nil || len(hits) > 10 {
			t.Fatal("expected bounded array")
		}
		out := map[int64]agentCardSuggestion{}
		for _, row := range hits {
			out[row.ID] = row
		}
		return out
	}
	for _, term := range []string{"", "not found", "private-comment-fixture", sensitive.Code, "private-description-fixture"} {
		if len(search(fixed, term)) != 0 || len(search(all, term)) != 0 {
			t.Fatal("unexpected result")
		}
	}
	call(http.MethodGet, "/api/v1/card-search?q=Needle", "", cookie, "", 401)
	call(http.MethodPost, "/api/v1/card-search?q=Needle", fixed.Token, "", "", 405)
	call(http.MethodGet, "/api/v1/card-search?q=Needle&board_id=3", fixed.Token, "", "", 400)
	rows := search(fixed, "NEEDLE")
	if len(rows) != 4 || rows[title.ID].Match != "title" || rows[desc.ID].Match != "description" ||
		utf8.RuneCountInString(rows[desc.ID].Excerpt) != 120 || rows[comment.ID].Excerpt != "Visible comment Needle" ||
		!rows[arch.ID].Archived || rows[arch.ID].ListID != 0 || rows[arch.ID].Match != "comment" ||
		rows[title.ID].BoardID != owned.BoardID || rows[title.ID].ListID != owned.ID || rows[title.ID].Archived ||
		rows[arch.ID].BoardID != projectList.BoardID || rows[arch.ID].Code != arch.Code ||
		rows[arch.ID].Excerpt != "Archived comment Needle" {
		t.Fatalf("wrong scoped result: %+v", rows)
	}
	if rows = search(all, "NEEDLE"); len(rows) != 5 || rows[unselected.ID].Title != unselected.Title {
		t.Fatal("all-boards grant did not see currently permitted region")
	}
	if rows = search(fixed, "съём"); len(rows) != 1 || rows[title.ID].Code != title.Code {
		t.Fatal("Cyrillic matching")
	}
	if rows = search(fixed, "#"+strings.ToLower(title.Code)); len(rows) != 1 || rows[title.ID].Match != "code" {
		t.Fatal("exact code matching")
	}
	for i := 0; i < 12; i++ {
		makeCard(owned, "Search limit alias", "")
	}
	if len(search(fixed, "Search limit alias")) != 10 {
		t.Fatal("top-ten cap")
	}

	exec("delete from user_groups where group_id=$1 and user_id=$2", group.ID, owner.ID)
	exec("delete from project_members where project_id=$1 and user_id=$2", proj.ID, owner.ID)
	if len(search(fixed, "Needle")) != 2 || len(search(all, "Needle")) != 3 || len(search(fixed, arch.Code)) != 0 {
		t.Fatal("membership revocation not applied to results and archived snippets")
	}
	// Changing a card's location re-evaluates the key's current grant. Old
	// column and board names are not used to select historical matches.
	exec("update cards set list_id=$1 where id=$2", sibling.ID, title.ID)
	if search(fixed, title.Code)[title.ID].ID != 0 || search(all, title.Code)[title.ID].BoardID != sibling.BoardID {
		t.Fatal("moved card retained previous scope")
	}
	exec("delete from agent_boards where agent_id=$1 and board_id=$2", fixed.Agent.ID, owned.BoardID)
	if len(search(fixed, "Needle")) != 0 {
		t.Fatal("revoked explicit board showed a result")
	}
	exec("update agent_keys set revoked_at=now() where id=$1", all.Agent.ID)
	call(http.MethodGet, "/api/v1/card-search?q=Needle", all.Token, "", "", 401)
}
