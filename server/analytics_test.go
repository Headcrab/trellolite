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
}
