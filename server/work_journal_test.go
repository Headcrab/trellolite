package main

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/json"
	"encoding/xml"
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

func TestWorkJournalDates(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want int64
	}{{"1900-01-01", 1}, {"1900-02-28", 59}, {"1900-03-01", 61}, {"2026-12-30", 46386}} {
		got, err := journalDate(tc.in)
		if err != nil || got != tc.want {
			t.Errorf("%s: got %d %v want %d", tc.in, got, err, tc.want)
		}
	}
	for _, s := range []string{"1900-02-29", "2026-02-30", "1899-12-31", "2026-1-01", "2026-12-30T10:00:00Z"} {
		if _, err := journalDate(s); err == nil {
			t.Errorf("accepted %s", s)
		}
	}
}
func TestDecodeJournal(t *testing.T) {
	for _, in := range []string{
		`{"rows":[]}`, `{"rows":[{"card_id":0,"description":"x"}]}`, `{"rows":[{"card_id":1,"description":"x"},{"card_id":1,"description":"y"}]}`,
		`{"rows":[{"card_id":1,"description":""}]}`, `{"rows":[{"card_id":1,"description":"x","date":"2026-02-30"}]}`, `{"rows":[{"card_id":1,"description":"a\u0000b"}]}`,
		`{"rows":[{"card_id":1,"description":"x","extra":42}]}`, `{"rows":[{"card_id":1,"description":"x"}]} {}`,
	} {
		if _, err := decodeJournal(strings.NewReader(in)); err == nil {
			t.Errorf("accepted %s", in)
		}
	}
	rows, err := decodeJournal(strings.NewReader(`{"rows":[{"card_id":1,"date":"","executor":"Кто-то","applicant":"","equipment":"","description":"=1+2"}]}`))
	if err != nil || len(rows) != 1 || rows[0].Description != "=1+2" {
		t.Fatal(rows, err)
	}
}
func TestWorkJournalWorkbook(t *testing.T) {
	rows := []journalRow{
		{CardID: 1, Date: "2026-12-30", Executor: "Тестовый исполнитель", Applicant: "=1+2", Equipment: "<Tag>&", Description: "Проверка\nВторая строка"},
		{CardID: 2, Description: "@cmd", Equipment: "+1"},
	}
	data, err := workJournalXLSX(rows)
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	if len(z.File) != 6 {
		t.Fatal("wrong package")
	}
	var sheet string
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		content, err := io.ReadAll(r)
		r.Close()
		if err != nil {
			t.Fatal(err)
		}
		d := xml.NewDecoder(bytes.NewReader(content))
		for {
			_, err = d.Token()
			if err == io.EOF {
				break
			}
			if err != nil {
				t.Fatalf("%s: %v", f.Name, err)
			}
		}
		if f.Name == "xl/worksheets/sheet1.xml" {
			sheet = string(content)
		}
	}
	for _, v := range []string{"Дата", "Исполнитель", "Заявитель", "Оборудование", "Описание работ", "=1+2", "&lt;Tag&gt;&amp;", "@cmd", "A1:E3", "46386", "inlineStr"} {
		if !strings.Contains(sheet, v) {
			t.Errorf("missing %s", v)
		}
	}
	if strings.Contains(sheet, "<f>") || strings.Contains(sheet, "<f ") {
		t.Fatal("formula injection")
	}
	// Optional isolated test artifact for independent spreadsheet validation.
	if path := os.Getenv("TRELLOLITE_JOURNAL_TEST_FILE"); path != "" {
		if err = os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

// Uses only the opt-in isolated locally listening fixture database.
func TestWorkJournalHTTP(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("isolated PostgreSQL fixture not configured")
	}
	dsn := fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable", port)
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	must := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	ns := fmt.Sprintf("trellolite_journal_%d", time.Now().UnixNano())
	_, err = admin.Exec("create schema " + ns)
	must(err)
	defer admin.Exec("drop schema " + ns + " cascade")
	db, err := sql.Open("pgx", dsn+" search_path="+ns)
	must(err)
	defer db.Close()
	store := NewStore(db)
	ctx := t.Context()
	must(store.Migrate(ctx))
	a := newAPI(store, slog.New(slog.NewTextHandler(io.Discard, nil)))
	newUser := func(name string) (User, string) {
		u, e := store.CreateUser(ctx, name+"@example.invalid", "", name)
		must(e)
		must(store.MarkEmailVerified(ctx, u.Email))
		s, _, e := store.CreateSession(ctx, u.ID, time.Hour)
		must(e)
		return u, s
	}
	owner, session := newUser("journal-owner")
	stranger, otherSession := newUser("journal-other")
	board, e := store.CreateBoard(ctx, owner.ID, "Journal fixture")
	must(e)
	other, e := store.CreateBoard(ctx, stranger.ID, "Foreign")
	must(e)
	list, e := store.CreateList(ctx, board.ID, "Queue")
	must(e)
	otherList, e := store.CreateList(ctx, other.ID, "Queue")
	must(e)
	card, e := store.CreateCard(ctx, list.ID, "Selected fixture", "Description", false)
	must(e)
	archive, e := store.CreateCard(ctx, list.ID, "Archived fixture", "Old", false)
	must(e)
	foreign, e := store.CreateCard(ctx, otherList.ID, "Foreign fixture", "Secret fixture", false)
	must(e)
	done, e := store.CreateList(ctx, board.ID, "Готово")
	must(e)
	_, e = store.CreateCard(ctx, done.ID, "Unselected fixture", "No", false)
	must(e)
	mux := http.NewServeMux()
	a.routes(mux)
	mux.Handle("GET /web/", http.StripPrefix("/web/", http.FileServer(http.Dir("../web"))))
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "../web/index.html") })
	h := withBrowserSecurity(mux)
	call := func(token, method, path string, body any, want int) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, bytes.NewReader(raw))
		r.Header.Set("Content-Type", "application/json")
		if token != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: token})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d want %d: %s", method, path, w.Code, want, w.Body.String())
		}
		return w
	}
	call(session, "POST", fmt.Sprintf("/api/cards/%d/archive", archive.ID), map[string]any{"board_id": board.ID}, 200)
	path := fmt.Sprintf("/api/boards/%d/work-journal", board.ID)
	payload := func(ids ...int64) any {
		rows := []journalRow{}
		for _, id := range ids {
			rows = append(rows, journalRow{CardID: id, Description: "Literal =2+2"})
		}
		return map[string]any{"rows": rows}
	}
	call("", "POST", path, payload(card.ID), 401)
	call(otherSession, "POST", path, payload(card.ID), 403)
	call(session, "POST", path, payload(foreign.ID), 409)
	call(session, "POST", path, payload(card.ID, card.ID), 400)
	w := call(session, "POST", path, payload(card.ID, archive.ID), 200)
	if w.Header().Get("Content-Type") != journalContentType || w.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("incorrect download headers")
	}
	z, e := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	must(e)
	if len(z.File) != 6 {
		t.Fatal("not workbook")
	}
	if os.Getenv("TRELLOLITE_JOURNAL_BROWSER") == "1" {
		srv := httptest.NewServer(h)
		defer srv.Close()
		command := exec.CommandContext(ctx, "node", "../scripts/work-journal.browser.cjs", srv.URL, strconv.FormatInt(board.ID, 10), strconv.FormatInt(card.ID, 10), strconv.FormatInt(archive.ID, 10))
		command.Env = append(os.Environ(), "TL_JOURNAL_FIXTURE_SESSION="+session)
		out, e := command.CombinedOutput()
		if e != nil {
			t.Fatalf("browser: %v: %s", e, out)
		}
		t.Log(string(out))
	}
}
