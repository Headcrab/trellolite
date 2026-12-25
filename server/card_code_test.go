package main

import (
	"database/sql"
	"fmt"
	"os"
	"strconv"
	"testing"
	"time"
)

// Exercise the prior schema, including detached cards and writers with no
// knowledge of codes. No deployment database URL is consulted.
func TestCardCodeMigration(t *testing.T) {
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
	ns := fmt.Sprintf("refs_test_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	exec := func(q string, a ...any) { t.Helper(); _, err := db.Exec(q, a...); check(err) }
	exec("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	legacy := schema + agentSchema + analyticsSchema + archiveSchema
	exec(legacy)
	s := NewStore(db)
	u, err := s.CreateUser(ctx, "codes@example.invalid", "", "owner")
	check(err)
	b, err := s.CreateBoard(ctx, u.ID, "TrelloLite: sample")
	check(err)
	l, err := s.CreateList(ctx, b.ID, "Doing")
	check(err)
	exec("insert into cards(list_id,title) values ($1,'active'), ($1,'saved')", l.ID)
	exec(`update cards set list_id=null, archived_at=now(), archived_list_title='Doing',
        archived_board_id=$1,archived_list_id=$2,archive_root_id=id where title='saved'`, b.ID, l.ID)
	snapshot := func() string {
		t.Helper()
		var v string
		check(db.QueryRow(`select (select jsonb_agg(to_jsonb(c)-'code'-'assignee_agent_id'-'requested_at'-'is_completed'-'completed_at'-'icon'-'icon_color'-'priority' order by c.id) from cards c)::text
        ||(select jsonb_agg(to_jsonb(e) order by e.id) from card_list_events e)::text`).Scan(&v))
		return v
	}
	before := snapshot()
	check(s.Migrate(ctx))
	check(s.Migrate(ctx))
	if snapshot() != before {
		t.Fatal("backfill changed data or history")
	}
	var n int
	check(db.QueryRow("select count(*) from cards where code='TL-'||id::text and requested_at is null and assignee_agent_id is null and not is_completed and completed_at is null and icon='' and icon_color='' and priority=0").Scan(&n))
	if n != 2 {
		t.Fatal("missing active/archived code or invented assignment, request date, or icon")
	}
	if _, err = db.Exec("update cards set title='edit' where archived_at is not null"); err == nil {
		t.Fatal("archive write protection lost")
	}
	for _, q := range []string{"code='NEW-1'", "code=null", "id=id+1000"} {
		if _, err = db.Exec("update cards set " + q + " where title='active'"); err == nil {
			t.Fatalf("identity changed: %s", q)
		}
	}
	for input, want := range map[string]string{
		"Сеть и базы данных": "SBD", "DevOps": "DO", "42": "42", "Audio and Video": "AV", "Engine": "ENG", "研究": "CARD", "📌": "CARD",
	} {
		var got string
		check(db.QueryRow("select card_code_prefix($1)", input).Scan(&got))
		if got != want {
			t.Fatalf("%s => %s, want %s", input, got, want)
		}
	}
	project, err := s.CreateProject(ctx, u.ID, "North Star")
	check(err)
	check(s.SetBoardProject(ctx, b.ID, project.ID))
	exec("update boards set title='another' where id=$1", b.ID)
	exec(legacy) // rolling back must leave the generation trigger in place
	const count = 12
	results := make(chan error, count)
	for range count {
		go func() {
			_, err := db.ExecContext(ctx, "insert into cards(list_id,title) values ($1,'old writer')", l.ID)
			results <- err
		}()
	}
	for range count {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	exec("update projects set name='renamed' where id=$1", project.ID)
	check(s.Migrate(ctx))
	check(db.QueryRow("select count(distinct code) from cards where code='NS-'||id::text").Scan(&n))
	if n != count {
		t.Fatalf("%d distinct project codes after concurrent writes, want %d", n, count)
	}
	check(db.QueryRow("select count(*) from cards where code='TL-'||id::text").Scan(&n))
	if n != 2 {
		t.Fatal("board or project changes rewrote prior codes")
	}
}
