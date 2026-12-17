package main

import (
	"database/sql"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestBoardOrderAnchors(t *testing.T) {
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
	ns := fmt.Sprintf("order_test_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	check(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	check(s.Migrate(ctx))
	user, err := s.CreateUser(ctx, "author@example.invalid", "", "Author")
	check(err)
	check(s.MarkEmailVerified(ctx, user.Email))
	key, _, err := s.CreateSession(ctx, user.ID, time.Hour)
	check(err)
	other, err := s.CreateUser(ctx, "other@example.invalid", "", "Other")
	check(err)
	create := func(id int64, title string) int64 {
		b, err := s.CreateBoard(ctx, id, title)
		check(err)
		return b.ID
	}
	first := create(user.ID, "A")
	private := create(other.ID, "private")
	create(user.ID, "hidden in search")
	second := create(user.ID, "B")
	third := create(user.ID, "C")
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	move := func(id int64, body string, want int) {
		t.Helper()
		req := httptest.NewRequest("POST", fmt.Sprintf("/api/boards/%d/move", id), strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: key})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("move %d %s: status %d, expected %d: %s", id, body, w.Code, want, w.Body.String())
		}
	}
	expect := func(order string) {
		t.Helper()
		boards, err := s.ListBoards(ctx, user.ID, "all")
		check(err)
		titles := []string{}
		for _, b := range boards {
			titles = append(titles, b.Title)
		}
		if got := strings.Join(titles, ","); got != order {
			t.Fatalf("got %s, expected %s", got, order)
		}
	}
	anchor := func(id int64, after bool) string { return fmt.Sprintf(`{"anchor_id":%d,"after":%t}`, id, after) }
	move(first, anchor(second, true), 200)
	expect("hidden in search,B,A,C")
	move(third, anchor(second, false), 200)
	expect("hidden in search,C,B,A")
	move(first, anchor(private, false), 404)
	move(first, anchor(9999, false), 404)
	move(private, anchor(second, false), 403)
	move(first, anchor(first, true), 400)
	move(first, `{"anchor_id":1,"new_index":0}`, 400)
	move(first, `{}`, 400)
	expect("hidden in search,C,B,A")
	move(third, `{"new_index":0}`, 200)
	move(second, anchor(third, false), 200)
	move(first, anchor(second, false), 200)
	expect("A,B,C,hidden in search")
}
