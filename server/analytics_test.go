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
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestReportDates(t *testing.T) {
	q := url.Values{"from": {"2026-03-08"}, "to": {"2026-03-08"}, "tz": {"America/New_York"}}
	p, err := parseWindow(q)
	if err != nil {
		t.Fatal(err)
	}
	for stamp, want := range map[string]int{
		"2026-03-08T04:59:59Z": -1, "2026-03-08T05:00:00Z": 0, "2026-03-09T03:59:59Z": 0, "2026-03-09T04:00:00Z": 1,
	} {
		instant, _ := time.Parse(time.RFC3339, stamp)
		if got := p.day(instant); got != want {
			t.Fatalf("DST day(%s)=%d want %d", stamp, got, want)
		}
	}
	q.Set("from", "2024-01-01")
	q.Set("to", "2024-12-31")
	if _, err := parseWindow(q); err != nil {
		t.Fatal("leap year rejected")
	}
	for k, v := range map[string]string{"from": "2023-12-31", "to": "2023-12-31", "tz": "Invalid/City", "done_list_id": "0"} {
		prev := q.Get(k)
		q.Set(k, v)
		if _, err := parseWindow(q); err == nil {
			t.Fatalf("accepted %s=%s", k, v)
		}
		q.Set(k, prev)
	}
}

func TestAgentReportWindow(t *testing.T) {
	const valid = "from=2024-01-01&to=2024-12-31&tz=Asia%2FAlmaty"
	if _, err := agentReportWindow(valid, false); err != nil {
		t.Fatal("leap year and IANA timezone must work")
	}
	for _, c := range []struct {
		q   string
		all bool
	}{
		{valid + "&from=2024-01-01", false},
		{valid + "&board_id=1", true},
		{valid + "&user_id=1", true},
		{valid + "&auto_done=1", false},
		{valid + "&done_for=1:2", true},
		{valid + "&auto_done=1&done_for=1:-2", true},
		{valid + "&auto_done=1&done_for=1:2" + strings.Repeat("&done_for=1:2", 200), true},
		{valid + strings.Repeat("&done_list_id=1", 201), false},
		{valid + "&done_list_id=%XX", true},
		{"from=2024-01-01&to=2025-01-01", true},
		{"from=2025-01-01&to=2025-01-01&tz=Local", true},
		{"from=2025-01-01&to=2025-01-01&tz=not/a/zone", true},
	} {
		if _, err := agentReportWindow(c.q, c.all); err == nil {
			t.Errorf("accepted invalid query: %s", c.q[:min(len(c.q), 160)])
		}
	}
}

func TestManagerReports(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("report_test_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	runSQL := func(q string, params ...any) { t.Helper(); _, err := db.Exec(q, params...); check(err) }
	runSQL("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	runSQL(schema + agentSchema)
	s := NewStore(db)
	newUser := func(name string) (User, string) {
		t.Helper()
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(e)
		check(s.MarkEmailVerified(ctx, u.Email))
		key, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		check(e)
		return u, key
	}
	owner, key := newUser("Алекс")
	_, other := newUser("member")
	b, e := s.CreateBoard(ctx, owner.ID, "Project")
	check(e)
	queue, e := s.CreateList(ctx, b.ID, "Queue")
	check(e)
	done, e := s.CreateList(ctx, b.ID, "Done")
	check(e)
	archive, e := s.CreateList(ctx, b.ID, "Archive")
	check(e)
	// Simulate the previous application before cards had codes.
	var old Card
	check(db.QueryRow("insert into cards(list_id,title) values($1,'legacy') returning id", done.ID).Scan(&old.ID))
	runSQL("update cards set created_at='2025-01-31T19:00:00Z' where id=$1", old.ID)
	check(s.Migrate(ctx))
	runSQL("update analytics_epoch set history_since='2025-02-01T00:00:00Z'")
	check(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	call := func(auth, method, path, body string, want int, out any) {
		t.Helper()
		req := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(auth, "tla_") {
			req.Header.Set("Authorization", "Bearer "+auth)
			req.Header.Set("Idempotency-Key", "request-"+method+strings.ReplaceAll(path, "/", "-"))
		} else if auth != "" {
			req.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: auth})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d, %s", method, path, w.Code, want, w.Body.String())
		}
		if out != nil {
			check(json.Unmarshal(w.Body.Bytes(), out))
		}
	}
	prefix := fmt.Sprintf("boards/%d/analytics?tz=Asia/Almaty&from=2025-02-01&to=2025-02-02", b.ID)
	query := prefix + fmt.Sprintf("&done_list_id=%d&done_list_id=%d&done_list_id=999999", done.ID, archive.ID)
	get := func(path string) boardReport {
		t.Helper()
		var r boardReport
		call(key, "GET", path, "", 200, &r)
		return r
	}
	first := get(query)
	if len(first.Cards) != 1 || first.Cards[0].EnteredAt != nil || len(first.DoneIDs) != 2 || !first.PartialHistory ||
		first.HistorySince.UTC().Format(time.RFC3339) != "2025-02-01T00:00:00Z" || first.Summary.Created != 1 || *first.Summary.Completed != 0 {
		t.Fatal("legacy card or coverage changed on migration")
	}
	if before := get(strings.ReplaceAll(query, "2025-02", "2025-01")); before.Summary.Moves != nil || before.Daily[0].Completed != nil {
		t.Fatal("unknown history shown as zero")
	}
	if unconfigured := get(prefix); unconfigured.Summary.Completed != nil || unconfigured.Summary.Reopened != nil {
		t.Fatal("inferred completion columns")
	}
	call("", "GET", query, "", 401, nil)
	call(other, "GET", query, "", 403, nil)
	call(key, "GET", strings.Replace(query, "2025-02-02", "2025-01-31", 1), "", 400, nil)
	var grant struct{ Token string }
	call(key, "POST", "me/agents", fmt.Sprintf(`{"name":"planner","write":true,"board_ids":[%d]}`, b.ID), 201, &grant)
	var card Card
	cardPath := fmt.Sprintf("v1/lists/%d/cards", queue.ID)
	body := fmt.Sprintf(`{"title":"План","assignee_id":%d}`, owner.ID)
	call(grant.Token, "POST", cardPath, body, 201, &card)
	call(grant.Token, "POST", cardPath, body, 201, nil)
	schedule := fmt.Sprintf("cards/%d/schedule", card.ID)
	plan := `{"start_date":"2025-02-02","due_at":"2025-02-01T19:02:03Z","tz":"Asia/Almaty"}`
	call(other, "PUT", schedule, plan, 403, nil)
	call(key, "PUT", schedule, `{"start_date":"2025-02-02","due_at":"2025-02-01T18:59:59Z","tz":"Asia/Almaty"}`, 400, nil)
	call(key, "PUT", schedule, `{"start_date":""}`, 400, nil)
	call(key, "PUT", schedule, plan, 200, nil)
	move := fmt.Sprintf("cards/%d/move", card.ID)
	target := func(id int64) string { return fmt.Sprintf(`{"target_list_id":%d,"new_index":0}`, id) }
	call(grant.Token, "POST", "v1/"+move, target(done.ID), 200, nil)
	call(grant.Token, "POST", "v1/"+move, target(done.ID), 200, nil)
	for _, id := range []int64{done.ID, archive.ID, queue.ID, done.ID, queue.ID, done.ID} {
		call(key, "POST", move, target(id), 200, nil)
	}
	// Synthetic instants: local midnight, last microsecond and exclusive end.
	runSQL("update cards set created_at='2025-02-01T18:00:00Z' where id=$1", card.ID)
	runSQL(`with seq as (
        select id,row_number() over (order by id) rn from card_list_events where card_id=$1)
        update card_list_events e set occurred_at=(array[
          '2025-02-01T18:00Z','2025-02-01T18:20Z','2025-02-01T18:30Z',
          '2025-02-01T18:50Z','2025-02-01T19:00Z','2025-02-02T18:59:59.999999Z','2025-02-02T19:00Z'
        ]::timestamptz[])[seq.rn] from seq where seq.id=e.id`, card.ID)
	report := get(query)
	if len(report.Cards) != 2 || report.Summary.Created != 2 || *report.Summary.Completed != 1 || *report.Summary.Reopened != 1 ||
		*report.Summary.Moves != 5 || !slices.Equal(report.CompletedIDs, []int64{card.ID}) ||
		!slices.Equal(report.ReopenedIDs, report.CompletedIDs) || *report.Daily[0].Moves != 3 || *report.Daily[1].Moves != 2 ||
		*report.Daily[0].Completed != 1 || *report.Daily[1].Completed != 1 || *report.Daily[1].Reopened != 1 {
		data, _ := json.Marshal(report)
		t.Fatal(string(data))
	}
	var reportKey struct{ Token string }
	call(key, "POST", "me/agents", fmt.Sprintf(`{"name":"report-only","write":false,"board_ids":[%d]}`, b.ID), 201, &reportKey)
	call("", "GET", "v1/"+query, "", 401, nil)
	call(key, "GET", "v1/"+query, "", 401, nil)
	call(reportKey.Token, "GET", query, "", 401, nil)
	var viaAgent boardReport
	call(reportKey.Token, "GET", "v1/"+query, "", 200, &viaAgent)
	// The same period, events and planned dates, through the actual bearer path.
	// Only the timestamp at which the read snapshot started may differ.
	viaAgent.Now = report.Now
	if !reflect.DeepEqual(viaAgent, report) {
		t.Fatal("session/bearer report parity broke")
	}
	call(reportKey.Token, "POST", "v1/"+query, "", 405, nil)
	for _, c := range report.Cards {
		if c.ID == card.ID && (c.Title != "План" || c.Assignee != "Алекс" || c.StartDate != "2025-02-02" || c.DueAt == nil ||
			c.DueAt.UTC().Format(time.RFC3339) != "2025-02-01T19:02:03Z" || c.EnteredAt == nil) {
			t.Fatal("task details lost")
		}
	}
	call(key, "PUT", schedule, `{"start_date":"","due_at":""}`, 200, nil)
	for _, c := range get(query).Cards {
		if c.StartDate != "" || c.DueAt != nil {
			t.Fatal("schedule not cleared")
		}
	}
	// Editing or clearing an existing deadline in the ordinary card dialog
	// must also update the Gantt view, without clearing the planned start.
	call(key, "PUT", schedule, plan, 200, nil)
	call(key, "PATCH", fmt.Sprintf("cards/%d", card.ID), `{"due_at":"2025-02-03T20:10:02Z"}`, 200, nil)
	call(key, "PATCH", fmt.Sprintf("cards/%d", card.ID), `{"due_at":"invalid"}`, 400, nil)
	call(key, "PATCH", fmt.Sprintf("cards/%d", card.ID), `{"title":"Updated"}`, 200, nil)
	for _, c := range get(query).Cards {
		if c.ID == card.ID && (c.DueAt == nil || c.DueAt.UTC().Format(time.RFC3339) != "2025-02-03T20:10:02Z") {
			t.Fatal("deadline editing or omission failed")
		}
	}
	call(key, "PATCH", fmt.Sprintf("cards/%d", card.ID), `{"due_at":""}`, 200, nil)
	for _, c := range get(query).Cards {
		if c.ID == card.ID && (c.StartDate != "2025-02-02" || c.DueAt != nil) {
			t.Fatal("deadline cleared in card dialog remains on Gantt")
		}
	}
	tx, e := db.Begin()
	check(e)
	_, e = tx.Exec("update cards set list_id=$1 where id=$2", queue.ID, card.ID)
	check(e)
	check(tx.Rollback())
	var n int
	check(db.QueryRow("select count(*) from card_list_events where card_id=$1", card.ID).Scan(&n))
	if n != 7 {
		t.Fatal("receipt replay, reordering or rollback left an extra event")
	}
	another, e := s.CreateBoard(ctx, owner.ID, "Another")
	check(e)
	check(s.MoveList(ctx, done.ID, another.ID, 0))
	if moved := get(query); len(moved.Cards) != 0 || *moved.Summary.Completed != 0 {
		t.Fatal("departed card retained")
	}
	check(db.QueryRow("select count(*) from card_list_events where board_id=$1 and kind='import'", another.ID).Scan(&n))
	if n != 2 {
		t.Fatal("missing list import")
	}
	call(key, "DELETE", fmt.Sprintf("cards/%d", card.ID), "", 200, nil)
	check(db.QueryRow("select count(*) from card_list_events where card_id=$1", card.ID).Scan(&n))
	if n != 0 {
		t.Fatal("deleted card retained")
	}

	// A report must include ownership, group and project membership exactly
	// once even when grants overlap; include archive history, not its tasks.
	viewer, session := newUser("viewer")
	path := "analytics?from=2025-02-01&to=2025-02-02&tz=Asia%2FAlmaty&auto_done=1"
	call("", "GET", path, "", 401, nil)
	call(grant.Token, "GET", path, "", 401, nil)
	call(session, "GET", path+"&done_for=bad", "", 400, nil)
	read := func(q string) boardReport {
		t.Helper()
		var r boardReport
		call(session, "GET", q, "", 200, &r)
		return r
	}
	if r := read(path); len(r.Boards)+len(r.Lists)+len(r.Cards)+r.ArchivedCount != 0 || r.Summary.Created != 0 || r.Summary.Completed != nil {
		t.Fatalf("empty scope leaked: %+v", r)
	}
	sample := func(user User, title, column string) (Board, List, Card) {
		t.Helper()
		b, e := s.CreateBoard(ctx, user.ID, title)
		check(e)
		l, e := s.CreateList(ctx, b.ID, column)
		check(e)
		c, e := s.CreateCard(ctx, l.ID, title+" task", "", false)
		check(e)
		runSQL("update cards set created_at='2025-02-01T19:00:00Z' where id=$1", c.ID)
		runSQL("update card_list_events set occurred_at='2025-02-01T19:02:00Z' where card_id=$1", c.ID)
		return b, l, c
	}
	mine, ownDone, active := sample(viewer, "Personal", "Готово")
	groupBoard, groupList, grouped := sample(owner, "Shared", "Queue")
	projectBoard, projectList, archived := sample(owner, "Project member", "Done")
	secret, hiddenList, hidden := sample(owner, "Private", "Secret done")
	privateBoard, _, privateArchive := sample(owner, "Private archive", "Done")
	for id, boardID := range map[int64]int64{archived.ID: projectBoard.ID, privateArchive.ID: privateBoard.ID} {
		call(key, "POST", fmt.Sprintf("cards/%d/archive", id), fmt.Sprintf(`{"board_id":%d}`, boardID), 200, nil)
	}
	group, e := s.CreateGroup(ctx, "Visible")
	check(e)
	check(s.AddUserToGroup(ctx, group.ID, viewer.ID))
	for _, bid := range []int64{mine.ID, groupBoard.ID} {
		check(s.AddBoardToGroup(ctx, bid, group.ID))
	}
	project, e := s.CreateProject(ctx, owner.ID, "Membership")
	check(e)
	check(s.AddProjectMember(ctx, project.ID, viewer.ID, 2))
	check(s.SetBoardProject(ctx, projectBoard.ID, project.ID))
	reopened, e := s.CreateList(ctx, mine.ID, "Again")
	check(e)
	for _, id := range []int64{reopened.ID, ownDone.ID} {
		call(session, "POST", fmt.Sprintf("cards/%d/move", active.ID), target(id), 200, nil)
	}
	runSQL("update card_list_events set occurred_at='2025-02-01T19:03:00Z' where card_id=$1 and kind='move'", active.ID)
	path += fmt.Sprintf("&board_id=%d&done_list_id=%d&done_for=%d:%d", secret.ID, hiddenList.ID, groupBoard.ID, hiddenList.ID)
	r := read(path)
	if len(r.Boards) != 3 || len(r.Cards) != 2 || len(r.Lists) != 4 || len(r.DoneIDs) != 2 || !slices.Contains(r.DoneIDs, ownDone.ID) || !slices.Contains(r.DoneIDs, projectList.ID) ||
		r.ArchivedCount != 1 || r.Summary.Created != 3 || *r.Summary.Completed != 2 || *r.Summary.Moves != 2 || *r.Summary.Reopened != 1 || *r.Daily[1].Reopened != 1 || r.Daily[0].Created != 0 || *r.Daily[1].Completed != 2 ||
		slices.Contains(r.CreatedIDs, hidden.ID) || !slices.Contains(r.CreatedIDs, grouped.ID) || !slices.Contains(r.CompletedIDs, archived.ID) || !slices.Contains(r.CompletedIDs, active.ID) {
		t.Fatalf("invalid ACL, coverage or totals: %+v", r)
	}
	for _, b := range r.Boards {
		if b.ID == mine.ID && (*b.Summary.Reopened != 1 || *b.Summary.Moves != 2) {
			t.Fatal("board movement counts lost")
		}
		if b.Summary.Created != 1 || (b.ID == groupBoard.ID) != (b.Summary.Completed == nil) || (b.ID == projectBoard.ID) != (b.ArchivedCount == 1) {
			t.Fatalf("invalid board subtotal: %+v", b)
		}
	}
	override := fmt.Sprintf("&done_for=%d:%d&done_for=%d:0", groupBoard.ID, groupList.ID, mine.ID)
	if r = read(path + override); *r.Summary.Completed != 2 || slices.Contains(r.CompletedIDs, active.ID) || !slices.Contains(r.CompletedIDs, grouped.ID) {
		t.Fatalf("per-board selections not applied: %+v", r)
	}
	var allowed, allKey struct {
		Token string
		Agent agentKey
	}
	call(session, "POST", "me/agents", fmt.Sprintf(`{"name":"selected boards","board_ids":[%d,%d]}`, groupBoard.ID, projectBoard.ID), 201, &allowed)
	call(session, "POST", "me/agents", `{"name":"all current boards","all_boards":true}`, 201, &allKey)
	baseAgent := "v1/analytics?from=2025-02-01&to=2025-02-02&tz=Asia%2FAlmaty&auto_done=1"
	readAgent := func(token, path string) boardReport {
		t.Helper()
		var r boardReport
		call(token, "GET", path, "", 200, &r)
		return r
	}
	call(allowed.Token, "GET", baseAgent+fmt.Sprintf("&board_id=%d", mine.ID), "", 400, nil)
	call(allowed.Token, "GET", fmt.Sprintf("v1/boards/%d/analytics?from=2025-02-01&to=2025-02-02", mine.ID), "", 403, nil)
	inside := fmt.Sprintf("v1/boards/%d/analytics?from=2025-02-01&to=2025-02-02&tz=Asia%%2FAlmaty&done_list_id=%d", projectBoard.ID, projectList.ID)
	outside := fmt.Sprintf("v1/boards/%d/analytics?from=2025-02-01&to=2025-02-02", secret.ID)
	call(allKey.Token, "GET", outside, "", 403, nil)
	limited := readAgent(allowed.Token, baseAgent+fmt.Sprintf("&done_for=%d:%d&done_for=%d:%d&done_list_id=%d", mine.ID, ownDone.ID, groupBoard.ID, hiddenList.ID, hiddenList.ID))
	if len(limited.Boards) != 2 || len(limited.Lists) != 2 || len(limited.Cards) != 1 || limited.Cards[0].ID != grouped.ID ||
		limited.Summary.Created != 2 || limited.Summary.Completed == nil || *limited.Summary.Completed != 1 ||
		limited.ArchivedCount != 1 || !slices.Equal(limited.DoneIDs, []int64{projectList.ID}) ||
		!slices.Equal(limited.CompletedIDs, []int64{archived.ID}) || slices.Contains(limited.CreatedIDs, active.ID) ||
		slices.Contains(limited.CreatedIDs, hidden.ID) || slices.Contains(limited.CreatedIDs, privateArchive.ID) {
		t.Fatalf("key scope leaked or lost historical data: %+v", limited)
	}
	proj := readAgent(allowed.Token, inside)
	if proj.Board == nil || proj.Board.ID != projectBoard.ID || len(proj.Cards) != 0 || proj.ArchivedCount != 1 ||
		proj.Summary.Created != 1 || proj.Daily[0].Created != 0 || proj.Daily[1].Created != 1 || *proj.Daily[1].Completed != 1 {
		t.Fatalf("local dates or archived activity lost: %+v", proj)
	}
	if before := readAgent(allowed.Token, strings.ReplaceAll(inside, "2025-02-", "2025-01-")); before.Summary.Moves != nil || before.Summary.Completed != nil || !before.PartialHistory {
		t.Fatal("unknown history rendered as measured zero")
	}
	if full := readAgent(allKey.Token, baseAgent); len(full.Boards) != 3 || full.Summary.Created != 3 || full.ArchivedCount != 1 || *full.Summary.Reopened != 1 {
		t.Fatal("all key scope misses permitted history")
	}
	check(s.RemoveUserFromGroup(ctx, group.ID, viewer.ID))
	check(s.RemoveProjectMember(ctx, project.ID, viewer.ID))
	if r = read(path + override); len(r.Boards) != 1 || r.Boards[0].ID != mine.ID || len(r.Cards) != 1 || r.Cards[0].ID != active.ID || r.ArchivedCount != 0 || r.Summary.Created != 1 || r.Summary.Completed != nil {
		t.Fatalf("revocation leaked data: %+v", r)
	}
	call(allowed.Token, "GET", inside, "", 403, nil)
	if out := readAgent(allowed.Token, baseAgent); out.Boards == nil || len(out.Boards)+len(out.Cards)+len(out.Lists)+out.ArchivedCount != 0 || out.Summary.Created != 0 {
		t.Fatal("revoked memberships not reflected in the key report")
	}
	if out := readAgent(allKey.Token, baseAgent); len(out.Boards) != 1 || out.Boards[0].ID != mine.ID || out.ArchivedCount != 0 {
		t.Fatal("all grant ignored current ACL")
	}
	runSQL("update agent_keys set revoked_at=now() where id=$1", allKey.Agent.ID)
	call(allKey.Token, "GET", baseAgent, "", 401, nil)
	for range 29 {
		// Per-owner quota shared between keys, covering aggregates and drilldowns.
		w := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/"+baseAgent, nil)
		req.Header.Set("Authorization", "Bearer "+allowed.Token)
		h.ServeHTTP(w, req)
		if w.Code == 429 && w.Header().Get("Retry-After") == "60" {
			break
		}
		if w.Code != 200 {
			t.Fatalf("unexpected rate-limited report: %d", w.Code)
		}
	}
	call(allowed.Token, "GET", baseAgent, "", 429, nil)

}

// Completion matching is opt-in. Ambiguous names, explicit "none" and
// stale preferences for a moved column must not create phantom counts.
func TestWorkspaceCompletionColumns(t *testing.T) {
	lists := []List{
		{ID: 10, BoardID: 1, Title: "Готово"},
		{ID: 20, BoardID: 2, Title: "DONE"},
		{ID: 21, BoardID: 2, Title: "Done"},
		{ID: 30, BoardID: 3, Title: "  Done "},
		{ID: 40, BoardID: 4, Title: "Closed"},
		{ID: 50, BoardID: 5, Title: " WIP "},
	}
	for _, tc := range []struct {
		overrides map[int64]int64
		want      []int64
	}{
		{nil, nil},
		{map[int64]int64{}, []int64{10, 30}},
		{map[int64]int64{1: 0, 2: 20, 3: 50, 4: 40, 6: 50}, []int64{20, 30, 40}},
	} {
		r := boardReport{Lists: lists}
		done, configured := r.completionColumns(reportWindow{overrides: tc.overrides})
		if !slices.Equal(r.DoneIDs, tc.want) || len(done) != len(tc.want) || len(configured) != len(tc.want) {
			t.Fatalf("overrides=%v ids=%v done=%v configured=%v", tc.overrides, r.DoneIDs, done, configured)
		}
	}
}
