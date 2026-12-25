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
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestCardPriorities(t *testing.T) {
	port, e := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if e != nil || port < 1024 || port > 65535 {
		t.Skip("isolated local PostgreSQL required")
	}
	must := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("prio_%d", time.Now().UnixNano())
	db, e := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(e)
	defer db.Close()
	_, e = db.Exec("create schema " + ns)
	must(e)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	// Start exactly one migration behind, including a preexisting styled card.
	_, e = db.Exec(schema + agentSchema + agentGrantSchema + analyticsSchema + archiveSchema + cardCodeSchema + assignmentSchema + groupAgentSchema + commentAuthorshipSchema + completionSchema + attachmentSchema + reviewSchema + boardFolderSchema + smartFolderSchema + iconSchema)
	must(e)
	user := func(name string) (User, string) {
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		must(e)
		must(s.MarkEmailVerified(ctx, u.Email))
		k, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		must(e)
		return u, k
	}
	owner, k := user("QaPriority")
	_, unrelated := user("OtherPriority")
	second, _, e := s.CreateSession(ctx, owner.ID, time.Hour)
	must(e)
	var board, list, legacy int64
	must(db.QueryRow("insert into boards(title,created_by) values('QA',$1) returning id", owner.ID).Scan(&board))
	must(db.QueryRow("insert into lists(board_id,title) values($1,'Tasks') returning id", board).Scan(&list))
	must(db.QueryRow("insert into cards(list_id,title,pos,icon,icon_color) values($1,'Preexisting',1000,'star','#112233') returning id", list).Scan(&legacy))
	must(s.Migrate(ctx))
	must(s.Migrate(ctx))
	if _, e := db.Exec("update cards set priority=5 where id=$1", legacy); e == nil {
		t.Fatal("database accepted invalid priority")
	}
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	api := testAPI(a)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.ServeFile(w, r, "../web/index.html")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/web/") {
			http.FileServer(http.Dir("..")).ServeHTTP(w, r)
			return
		}
		api.ServeHTTP(w, r)
	}))
	defer ts.Close()
	call := func(cred, method, path, key, body string, status int, out any) {
		t.Helper()
		r, e := http.NewRequestWithContext(ctx, method, ts.URL+"/api/"+path, strings.NewReader(body))
		must(e)
		r.Header.Set("Content-Type", "application/json")
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		if strings.HasPrefix(cred, "tla_") {
			r.Header.Set("Authorization", "Bearer "+cred)
		} else if cred != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: cred})
		}
		res, e := ts.Client().Do(r)
		must(e)
		defer res.Body.Close()
		raw, e := io.ReadAll(res.Body)
		must(e)
		if res.StatusCode != status {
			t.Fatalf("%s %s: %d want %d (%s)", method, path, res.StatusCode, status, raw)
		}
		if out != nil {
			must(json.Unmarshal(raw, out))
		}
	}
	listPath := fmt.Sprintf("lists/%d/cards", list)
	legacyPath := fmt.Sprintf("cards/%d", legacy)
	bPath := fmt.Sprintf("boards/%d", board)
	key := func(name string, write bool) string {
		var g struct{ Token string }
		call(k, "POST", "me/agents", "", fmt.Sprintf(`{"name":"%s","board_ids":[%d],"write":%t}`, name, board, write), 201, &g)
		return g.Token
	}
	writer, reader := key("Priority writer", true), key("Priority reader", false)
	var c Card
	call(reader, "GET", "v1/"+legacyPath, "", "", 200, &c)
	if c.Priority != 0 || c.Icon != "star" || c.IconColor != "#112233" {
		t.Fatal("migration modified legacy card")
	}
	var normal, low Card
	call(k, "POST", listPath, "", `{"title":"Normal","priority":2}`, 201, &normal)
	call(writer, "POST", "v1/"+listPath, "priority-create-low", `{"title":"Low","priority":1}`, 201, &low)
	if normal.Priority != 2 || low.Priority != 1 {
		t.Fatal("creation lost priority")
	}
	for i, bad := range []string{"-1", "5", "1.1", "1.0", `"3"`, "null", "true", "{}", "[]"} {
		for j, path := range []string{legacyPath, "v1/" + legacyPath, listPath, "v1/" + listPath} {
			method := "PATCH"
			credential := k
			body := `{"priority":` + bad + `}`
			if j%2 == 1 {
				credential = writer
			}
			if j >= 2 {
				method = "POST"
				body = `{"title":"invalid","priority":` + bad + `}`
			}
			call(credential, method, path, fmt.Sprintf("invalid-prio-%d-%d", i, j), body, 400, nil)
		}
	}
	call(k, "PATCH", legacyPath, "", `{"priority":4}`, 200, nil)
	call(k, "PATCH", legacyPath, "", `{"description":"legacy patch"}`, 200, nil)
	call(writer, "PATCH", "v1/"+legacyPath, "priority-legacy-write", `{"description":"updated"}`, 200, &c)
	if c.Priority != 4 || c.IconColor != "#112233" {
		t.Fatal("unrelated writes overwrote fields")
	}
	call(reader, "PATCH", "v1/"+legacyPath, "priority-denied-readonly", `{"priority":2}`, 403, nil)
	call(unrelated, "PATCH", legacyPath, "", `{"priority":2}`, 403, nil)
	var share struct{ Token string }
	call(k, "POST", legacyPath+"/share", "", "{}", 200, &share)
	var pub struct{ Card Card }
	call("", "GET", "public/share/"+share.Token, "", "", 200, &pub)
	if pub.Card.Priority != 4 {
		t.Fatal("shared card lost priority")
	}
	call(k, "POST", legacyPath+"/archive", "", fmt.Sprintf(`{"board_id":%d}`, board), 200, nil)
	var archive struct{ Cards []archivedCard }
	call(reader, "GET", "v1/"+bPath+"/archive", "", "", 200, &archive)
	if len(archive.Cards) != 1 || archive.Cards[0].Priority != 4 {
		t.Fatal("archive lost priority")
	}
	call(k, "POST", legacyPath+"/restore", "", fmt.Sprintf(`{"board_id":%d,"target_list_id":%d}`, board, list), 200, nil)
	call(reader, "GET", "v1/"+legacyPath, "", "", 200, &c)
	if c.Priority != 4 {
		t.Fatal("restore lost priority")
	}
	call(writer, "PATCH", "v1/"+legacyPath, "priority-clear-zero", `{"priority":0}`, 200, &c)
	if c.Priority != 0 || c.Icon != "star" {
		t.Fatal("clear failed")
	}
	if browser := os.Getenv("TRELLOLITE_PRIORITY_BROWSER"); browser != "" {
		fixture, _ := json.Marshal(map[string]any{"url": ts.URL, "cookie": a.sessionCookieName(), "owner": k, "second": second, "board": board, "list": list, "normal": normal.ID, "low": low.ID, "legacy": legacy})
		cmd := exec.CommandContext(ctx, "node", "../scripts/card-priority.browser.cjs")
		cmd.Stdin = strings.NewReader(string(fixture))
		cmd.Env = append(os.Environ(), "CHROMIUM_BIN="+browser)
		out, e := cmd.CombinedOutput()
		if e != nil {
			t.Fatalf("browser: %v\n%s", e, out)
		}
		t.Log(string(out))
	}
}
