package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// The deployed v1 catalog had exactly these shapes and the stable constraint
// names below. This fixture exercises the real upgrade, not just a fresh DB.
const legacyIconNames = "folder briefcase check clock flag bolt bug code tool chart person group star book calendar clipboard target settings mail globe home shield lock heart bookmark search lightbulb rocket tag warning question info"

func legacyIconSchemaFixture() string {
	shapes := "'','" + strings.Join(strings.Fields(legacyIconNames), "','") + "'"
	var sql strings.Builder
	for _, table := range []string{"boards", "lists", "cards"} {
		sql.WriteString("alter table " + table + " add column if not exists icon text not null default '';\n")
		sql.WriteString("alter table " + table + " add column if not exists icon_color text not null default '';\n")
		sql.WriteString("do $$ begin alter table " + table + " add constraint " + table + "_icon_shape check(icon in (" + shapes + ")); exception when duplicate_object then null; end $$;\n")
		sql.WriteString("do $$ begin alter table " + table + " add constraint " + table + "_icon_tint check(icon_color='' or (char_length(icon_color)=7 and icon_color ~ '^#[0-9a-f]{6}$')); exception when duplicate_object then null; end $$;\n")
	}
	return sql.String()
}

func TestIconCatalogContract(t *testing.T) {
	names := strings.Fields(iconShapeNames)
	if len(names) != 132 || !slices.Equal(names[:32], strings.Fields(legacyIconNames)) {
		t.Fatal("catalog count or historical shape identifiers changed")
	}
	seen := map[string]bool{}
	nameRE := regexp.MustCompile(`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`)
	for _, name := range names {
		if seen[name] || !nameRE.MatchString(name) {
			t.Fatalf("invalid or duplicate shape %q", name)
		}
		seen[name] = true
		var p iconPatch
		if err := json.Unmarshal([]byte(fmt.Sprintf(`{"icon":%q}`, name)), &p); err != nil || p.validate() != nil {
			t.Fatalf("API rejects catalog shape %q", name)
		}
	}
	data, err := os.ReadFile("../web/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Components struct {
			Schemas map[string]struct{ Enum []string }
		}
	}
	if err := json.Unmarshal(data, &spec); err != nil || !slices.Equal(spec.Components.Schemas["WriteIcon"].Enum, append([]string{""}, names...)) {
		t.Fatal("OpenAPI icon enumeration differs from the server allowlist", err)
	}
}

func TestEntityIcons(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	must := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("entity_icons_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	// Populate the previous schema before adding any new icon columns.
	_, err = db.Exec(schema + agentSchema + agentGrantSchema + analyticsSchema + archiveSchema + cardCodeSchema + assignmentSchema + groupAgentSchema + commentAuthorshipSchema + completionSchema + attachmentSchema + reviewSchema + boardFolderSchema + smartFolderSchema)
	must(err)
	user := func(name string) (User, string) {
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		must(e)
		must(s.MarkEmailVerified(ctx, u.Email))
		token, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		must(e)
		return u, token
	}
	owner, own := user("Owner")
	member, shared := user("Member")
	foreign, outsider := user("Foreign")
	secondary, _, err := s.CreateSession(ctx, owner.ID, time.Hour)
	must(err)
	var boardID, listID, cardID int64
	must(db.QueryRow("insert into boards(title,color,created_by) values('Legacy board','#112233',$1) returning id", owner.ID).Scan(&boardID))
	must(db.QueryRow("insert into lists(board_id,title,color) values($1,'Legacy list','#445566') returning id", boardID).Scan(&listID))
	must(db.QueryRow("insert into cards(list_id,title,description,color) values($1,'Legacy original','Keep this description','#778899') returning id", listID).Scan(&cardID))
	// Simulate deployed v1 with old nonempty glyphs and prove the formerly
	// rejected shape is now valid. Preserve all legacy presentation fields.
	_, err = db.Exec(legacyIconSchemaFixture())
	must(err)
	for i, table := range []string{"boards", "lists", "cards"} {
		id := []int64{boardID, listID, cardID}[i]
		_, err = db.Exec("update "+table+" set icon=$1,icon_color=$2 where id=$3", []string{"check", "tool", "folder"}[i], "#22aa77", id)
		must(err)
		if _, e := db.Exec("update "+table+" set icon='weighbridge' where id=$1", id); e == nil {
			t.Fatalf("v1 %s unexpectedly accepts a new icon", table)
		}
	}
	must(s.Migrate(ctx))
	for i, table := range []string{"boards", "lists", "cards"} {
		id := []int64{boardID, listID, cardID}[i]
		var shape, tint string
		must(db.QueryRow("select icon,icon_color from "+table+" where id=$1", id).Scan(&shape, &tint))
		if shape != []string{"check", "tool", "folder"}[i] || tint != "#22aa77" {
			t.Fatalf("catalog migration damaged existing %s glyph", table)
		}
		// Prove every shape is also accepted by PostgreSQL, not only the API.
		for _, shape := range strings.Fields(iconShapeNames) {
			_, err = db.Exec("update "+table+" set icon=$1 where id=$2", shape, id)
			must(err)
		}
		if _, e := db.Exec("update "+table+" set icon='unknown-shape' where id=$1", id); e == nil {
			t.Fatalf("v2 %s accepts unknown icon", table)
		}
	}
	// The older migration reuses the same constraint name and must not try to
	// narrow the catalog again during rollback, when new icons already exist.
	_, err = db.Exec(legacyIconSchemaFixture())
	must(err)
	for i, table := range []string{"boards", "lists", "cards"} {
		id := []int64{boardID, listID, cardID}[i]
		var before, after int64
		const q = "select oid::bigint from pg_constraint where conrelid=$1::regclass and conname=$2"
		must(db.QueryRow(q, table, table+"_icon_shape").Scan(&before))
		must(s.Migrate(ctx))
		must(db.QueryRow(q, table, table+"_icon_shape").Scan(&after))
		if before != after {
			t.Fatalf("unchanged catalog rebuilt %s constraint", table)
		}
		var shape string
		must(db.QueryRow("select icon from "+table+" where id=$1", id).Scan(&shape))
		if shape != "graduation-cap" {
			t.Fatalf("restart changed new %s shape %q", table, shape)
		}
		_, err = db.Exec("update "+table+" set icon='',icon_color='' where id=$1", id)
		must(err)
	}
	b, err := s.GetBoard(ctx, boardID)
	must(err)
	l, err := s.GetList(ctx, listID)
	must(err)
	cards, err := s.CardsByList(ctx, listID)
	must(err)
	if b.Color != "#112233" || l.Color != "#445566" || len(cards) != 1 || cards[0].Color != "#778899" || b.Icon != "" || l.Icon != "" || cards[0].Icon != "" {
		t.Fatal("migration damaged existing appearance")
	}
	code := cards[0].Code
	extra, err := s.CreateCard(ctx, listID, "Unchanged legacy marker", "", false)
	must(err)
	otherBoard, err := s.CreateBoard(ctx, owner.ID, "Another board")
	must(err)
	private, err := s.CreateBoard(ctx, foreign.ID, "Private board")
	must(err)
	otherList, err := s.CreateList(ctx, private.ID, "Private list")
	must(err)
	otherCard, err := s.CreateCard(ctx, otherList.ID, "Private card", "", false)
	must(err)
	group, err := s.CreateGroupOwned(ctx, owner.ID, "Test team")
	must(err)
	must(s.AddUserToGroup(ctx, group.ID, member.ID))
	must(s.AddBoardToGroup(ctx, boardID, group.ID))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := testAPI(a)
	type fixtureStream struct{ stop context.CancelFunc }
	var streamMu sync.Mutex
	streams := map[string]*fixtureStream{}
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Only on this disposable test server: disconnect one selected-board
		// stream to exercise EventSource's native reconnect and missed writes.
		if r.Method == "POST" && r.URL.Path == "/fixture/close-board-stream" {
			cookie, e := r.Cookie(a.sessionCookieName())
			if e != nil {
				w.WriteHeader(400)
				return
			}
			streamMu.Lock()
			stream := streams[cookie.Value+"/api/boards/"+r.URL.Query().Get("board")+"/events"]
			streamMu.Unlock()
			if stream == nil {
				w.WriteHeader(404)
				return
			}
			stream.stop()
			w.WriteHeader(204)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/boards/") && strings.HasSuffix(r.URL.Path, "/events") && r.URL.Path != "/api/boards/events" {
			if cookie, e := r.Cookie(a.sessionCookieName()); e == nil {
				key := cookie.Value + r.URL.Path
				c, stop := context.WithCancel(r.Context())
				stream := &fixtureStream{stop: stop}
				streamMu.Lock()
				streams[key] = stream
				streamMu.Unlock()
				defer func() {
					stop()
					streamMu.Lock()
					if streams[key] == stream {
						delete(streams, key)
					}
					streamMu.Unlock()
				}()
				r = r.WithContext(c)
			}
		}
		if r.URL.Path == "/" {
			http.ServeFile(w, r, "../web/index.html")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/web/") {
			http.FileServer(http.Dir("..")).ServeHTTP(w, r)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer ts.Close()
	call := func(t *testing.T, cred, method, path, key, body string, status int, out any) http.Header {
		t.Helper()
		r, e := http.NewRequestWithContext(t.Context(), method, ts.URL+"/api/"+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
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
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		bytes, e := io.ReadAll(res.Body)
		if e != nil {
			t.Fatal(e)
		}
		if res.StatusCode != status {
			t.Fatalf("%s %s: HTTP %d want %d (%s)", method, path, res.StatusCode, status, bytes)
		}
		if out != nil {
			if err := json.Unmarshal(bytes, out); err != nil {
				t.Fatal(err)
			}
		}
		return res.Header
	}
	type grant struct{ Token string }
	keyFor := func(session, name string, all, write bool) string {
		var g grant
		ids := "[]"
		if !all {
			ids = fmt.Sprintf("[%d]", boardID)
		}
		call(t, session, "POST", "me/agents", "", fmt.Sprintf(`{"name":%q,"all_boards":%t,"write":%t,"board_ids":%s}`, name, all, write, ids), 201, &g)
		return g.Token
	}
	writer := keyFor(own, "Writer", false, true)
	reader := keyFor(own, "Reader", false, false)
	sharedWriter := keyFor(shared, "Shared", false, true)
	stranger := keyFor(outsider, "Stranger", true, true)
	boardPath := "boards/" + agentNumber(boardID)
	listPath := "lists/" + agentNumber(listID)
	cardPath := "cards/" + agentNumber(cardID)
	paths := []string{boardPath, listPath, cardPath}
	type snapshot struct {
		Board Board
		Lists []List
		Cards map[int64][]Card
	}
	read := func(t *testing.T, cred string) snapshot {
		t.Helper()
		var x snapshot
		path := boardPath + "/full"
		if strings.HasPrefix(cred, "tla_") {
			path = "v1/" + boardPath
		}
		call(t, cred, "GET", path, "", "", 200, &x)
		return x
	}
	type appearance struct{ Icon, Tint, Color string }
	verify := func(t *testing.T, x snapshot, icons []appearance) {
		t.Helper()
		var active Card
		for _, c := range x.Cards[listID] {
			if c.ID == cardID {
				active = c
			}
			if c.ID == extra.ID && c.Icon != "" {
				t.Fatal("other card changed")
			}
		}
		if active.Code != code || active.Description != "Keep this description" || x.Board.Title != "Legacy board" || x.Lists[0].Title != "Legacy list" || active.Title != "Legacy original" || active.ListID != listID {
			t.Fatalf("appearance write damaged identity/fields: %+v", active)
		}
		actual := []appearance{{x.Board.Icon, x.Board.IconColor, x.Board.Color}, {x.Lists[0].Icon, x.Lists[0].IconColor, x.Lists[0].Color}, {active.Icon, active.IconColor, active.Color}}
		for i, v := range actual {
			if v != icons[i] {
				t.Fatalf("resource %d appearance %+v want %+v", i, v, icons[i])
			}
		}
	}
	t.Run("API and permissions", func(t *testing.T) {
		events, cancel := a.bus.Subscribe(boardID)
		defer cancel()
		catalog, closeCatalog := a.bus.SubscribeCatalog()
		defer closeCatalog()
		checkEvent := func(kind string) {
			t.Helper()
			select {
			case raw := <-events:
				var ev Event
				if err := json.Unmarshal(raw, &ev); err != nil {
					t.Fatal(err)
				}
				if ev.Type != kind {
					t.Fatalf("event %s want %s", ev.Type, kind)
				}
			case <-time.After(time.Second):
				t.Fatal("missing update event")
			}
		}
		checkCatalog := func() {
			t.Helper()
			select {
			case id := <-catalog:
				if id != boardID {
					t.Fatal("wrong catalog board")
				}
			case <-time.After(time.Second):
				t.Fatal("missing catalog event")
			}
		}
		none := func() {
			t.Helper()
			select {
			case raw := <-events:
				t.Fatalf("unexpected event %s", raw)
			default:
			}
			select {
			case id := <-catalog:
				t.Fatalf("unexpected catalog event %d", id)
			default:
			}
		}
		const green = `{"icon":"check","icon_color":"#16A34A"}`
		for i, p := range paths {
			call(t, own, "PATCH", p, "", green, 200, nil)
			checkEvent([]string{"board.updated", "list.updated", "card.updated"}[i])
			if i == 0 {
				checkCatalog()
			}
		}
		greenValues := []appearance{{"check", "#16a34a", "#112233"}, {"check", "#16a34a", "#445566"}, {"check", "#16a34a", "#778899"}}
		verify(t, read(t, secondary), greenValues)
		verify(t, read(t, reader), greenValues)
		for _, p := range paths {
			for _, invalid := range []string{
				`{"icon":"<svg onload=alert(1)>","title":"Unwanted"}`, `{"icon":"😀"}`, `{"icon":"CHECK"}`, `{"icon":"check-red"}`, `{"icon":null}`, `{"icon":5}`,
				`{"icon_color":"red"}`, `{"icon_color":"#abc"}`, `{"icon_color":"url(javascript:alert(1))"}`, `{"icon_color":"#aaBbCc\n"}`, `{"icon_color":null}`,
			} {
				call(t, own, "PATCH", p, "", invalid, 400, nil)
				call(t, writer, "PATCH", "v1/"+p, "invalid-icon", invalid, 400, nil)
			}
			call(t, outsider, "PATCH", p, "", green, 403, nil)
			call(t, writer, "PATCH", "v1/"+p, "", green, 400, nil)
			call(t, reader, "PATCH", "v1/"+p, "reader-denied", green, 403, nil)
			call(t, stranger, "PATCH", "v1/"+p, "foreign-denied", green, 403, nil)
		}
		call(t, shared, "PATCH", boardPath, "", green, 403, nil)
		call(t, sharedWriter, "PATCH", "v1/"+boardPath, "shared-denied", green, 403, nil)
		call(t, writer, "PATCH", "v1/boards/"+agentNumber(otherBoard.ID), "ungranted-board", green, 403, nil)
		call(t, writer, "PATCH", "v1/lists/"+agentNumber(otherList.ID), "ungranted-list", green, 403, nil)
		call(t, writer, "PATCH", "v1/cards/"+agentNumber(otherCard.ID), "ungranted-card", green, 403, nil)
		verify(t, read(t, reader), greenValues)
		none()
		for i, p := range paths {
			reqID := fmt.Sprintf("red-check-%d", i)
			cred := writer
			if i > 0 {
				cred = sharedWriter
			} // existing shared editor rights
			call(t, cred, "PATCH", "v1/"+p, reqID, `{"icon_color":"#DC2626"}`, 200, nil)
			checkEvent([]string{"board.updated", "list.updated", "card.updated"}[i])
			if i == 0 {
				checkCatalog()
			}
			if h := call(t, cred, "PATCH", "v1/"+p, reqID, `{"icon_color":"#DC2626"}`, 200, nil); h.Get("Idempotency-Replayed") != "true" {
				t.Fatal("missing replay header")
			}
		}
		redValues := []appearance{{"check", "#dc2626", "#112233"}, {"check", "#dc2626", "#445566"}, {"check", "#dc2626", "#778899"}}
		verify(t, read(t, own), redValues)
		verify(t, read(t, reader), redValues)
		none()
		var smart struct{ Cards []Card }
		call(t, reader, "GET", "v1/smart-folders/cards?filters="+urlEncodedIconTest(code), "", "", 200, &smart)
		if len(smart.Cards) != 1 || smart.Cards[0].Code != code || smart.Cards[0].Icon != "check" || smart.Cards[0].IconColor != "#dc2626" {
			t.Fatal("smart reference lost glyph")
		}
		// The old standalone color write does not alter glyph or tint.
		for i, p := range paths {
			call(t, own, "PATCH", p, "", `{"color":"#abcdef"}`, 200, nil)
			checkEvent([]string{"board.updated", "list.updated", "card.updated"}[i])
			if i == 0 {
				checkCatalog()
			}
			redValues[i].Color = "#abcdef"
		}
		verify(t, read(t, reader), redValues)
		for i, p := range paths {
			call(t, writer, "PATCH", "v1/"+p, fmt.Sprintf("reset-icon-%d", i), `{"icon":"","icon_color":""}`, 200, nil)
			checkEvent([]string{"board.updated", "list.updated", "card.updated"}[i])
			if i == 0 {
				checkCatalog()
			}
			redValues[i].Icon = ""
			redValues[i].Tint = ""
		}
		verify(t, read(t, own), redValues)
		none()
		// Database-level validation cannot be bypassed by storing markup/tints.
		if _, err := db.Exec("update boards set icon='<svg>' where id=$1", boardID); err == nil {
			t.Fatal("invalid shape at rest")
		}
		if _, err := db.Exec("update cards set icon_color='url(evil)' where id=$1", cardID); err == nil {
			t.Fatal("invalid tint at rest")
		}
	})
	t.Run("expanded catalog writes and ACL", func(t *testing.T) {
		newShapes := []string{"plc", "weighbridge", "graduation-cap"}
		colors := []string{"#123abc", "#dc2626", "#16a34a"}
		v := make([]appearance, 3)
		for i, p := range paths {
			body := fmt.Sprintf(`{"icon":%q,"icon_color":%q}`, newShapes[i], colors[i])
			call(t, outsider, "PATCH", p, "", body, 403, nil)
			call(t, reader, "PATCH", "v1/"+p, "expanded-denied", body, 403, nil)
			call(t, stranger, "PATCH", "v1/"+p, "expanded-denied-foreign", body, 403, nil)
			if i == 0 {
				call(t, sharedWriter, "PATCH", "v1/"+p, "expanded-denied-shared-board", body, 403, nil)
			}
			call(t, own, "PATCH", p, "", body, 200, nil)
			call(t, writer, "PATCH", "v1/"+p, fmt.Sprintf("expanded-tint-%d", i), `{"icon_color":"#7c3aed"}`, 200, nil)
			v[i] = appearance{newShapes[i], "#7c3aed", "#abcdef"}
		}
		verify(t, read(t, secondary), v)
		verify(t, read(t, reader), v)
		for i, p := range paths {
			call(t, writer, "PATCH", "v1/"+p, fmt.Sprintf("expanded-to-legacy-%d", i), `{"icon":"check"}`, 200, nil)
			v[i].Icon = "check"
		}
		verify(t, read(t, own), v)
		for i, p := range paths {
			call(t, own, "PATCH", p, "", `{"icon":"","icon_color":""}`, 200, nil)
			v[i].Icon, v[i].Tint = "", ""
		}
		verify(t, read(t, reader), v)
	})
	t.Run("read-only shortcuts archive and share", func(t *testing.T) {
		call(t, writer, "PATCH", "v1/"+cardPath, "secondary-icon", `{"icon":"star","icon_color":"#7c3aed"}`, 200, nil)
		var hits []cardSuggestion
		call(t, own, "GET", "card-search?q="+code, "", "", 200, &hits)
		if len(hits) == 0 || hits[0].Code != code || hits[0].Icon != "star" || hits[0].IconColor != "#7c3aed" {
			t.Fatal("search suggestion lost appearance")
		}
		var agentHits []agentCardSuggestion
		call(t, reader, "GET", "v1/card-search?q="+code, "", "", 200, &agentHits)
		if len(agentHits) == 0 || agentHits[0].Icon != "star" || agentHits[0].IconColor != "#7c3aed" {
			t.Fatal("agent search suggestion lost appearance")
		}
		var share struct{ Token string }
		call(t, own, "POST", cardPath+"/share", "", "{}", 200, &share)
		var public struct{ Card Card }
		call(t, "", "GET", "public/share/"+share.Token, "", "", 200, &public)
		if public.Card.Icon != "star" || public.Card.IconColor != "#7c3aed" {
			t.Fatal("public card share lost glyph")
		}
		call(t, own, "POST", cardPath+"/archive", "", fmt.Sprintf(`{"board_id":%d}`, boardID), 200, nil)
		var archive struct{ Cards []archivedCard }
		call(t, reader, "GET", "v1/"+boardPath+"/archive", "", "", 200, &archive)
		if len(archive.Cards) != 1 || archive.Cards[0].Code != code || archive.Cards[0].Icon != "star" || archive.Cards[0].IconColor != "#7c3aed" {
			t.Fatal("archive lost stored icon")
		}
		call(t, own, "POST", cardPath+"/restore", "", fmt.Sprintf(`{"board_id":%d,"target_list_id":%d}`, boardID, listID), 200, nil)
		var restored Card
		call(t, reader, "GET", "v1/"+cardPath, "", "", 200, &restored)
		if restored.Code != code || restored.Icon != "star" || restored.IconColor != "#7c3aed" {
			t.Fatal("restore changed icon or card identity")
		}
		call(t, own, "PATCH", cardPath, "", `{"icon":"","icon_color":""}`, 200, nil)
	})

	t.Run("real browsers", func(t *testing.T) {
		browser := os.Getenv("TRELLOLITE_ICON_BROWSER")
		if browser == "" {
			t.Skip("set TRELLOLITE_ICON_BROWSER to Chromium executable")
		}
		// Restore predictable legacy marker colors for the visual and reset test.
		for i, p := range paths {
			call(t, own, "PATCH", p, "", fmt.Sprintf(`{"icon":"","icon_color":"","color":%q}`, []string{"#112233", "#445566", "#778899"}[i]), 200, nil)
		}
		fixture := map[string]any{"url": ts.URL, "cookie": a.sessionCookieName(), "owner": own, "second": secondary, "member": shared, "memberID": member.ID, "group": group.ID, "token": writer, "board": boardID, "otherBoard": otherBoard.ID, "list": listID, "card": cardID, "extra": extra.ID, "code": code}
		raw, e := json.Marshal(fixture)
		must(e)
		cmd := exec.CommandContext(t.Context(), "node", "../scripts/entity-icons.browser.cjs")
		cmd.Env = append(os.Environ(), "CHROMIUM_BIN="+browser)
		cmd.Stdin = strings.NewReader(string(raw))
		out, e := cmd.CombinedOutput()
		if e != nil {
			t.Fatalf("browser icon scenario: %v\n%s", e, out)
		}
		t.Log(string(out))
	})
}

func urlEncodedIconTest(code string) string {
	// Immutable codes contain only alphanumerics and a hyphen.
	return "%7B%22text%22%3A%22" + code + "%22%7D"
}
