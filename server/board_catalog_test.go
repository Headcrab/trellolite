package main

import (
	"bufio"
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
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestBoardCatalog(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("board_catalog_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	must(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	// Serve the real API routes and production UI files from the checkout.
	// A fixture-only endpoint drops one session's catalog connection to
	// verify native EventSource recovery, without changing production routes.
	type fixtureStream struct{ stop context.CancelFunc }
	var streamMu sync.Mutex
	streams := map[string]*fixtureStream{}
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.ServeFile(w, r, "../web/index.html")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/web/") {
			http.FileServer(http.Dir("..")).ServeHTTP(w, r)
			return
		}
		if r.URL.Path == "/api/boards/events" {
			if cookie, err := r.Cookie(a.sessionCookieName()); err == nil {
				c, stop := context.WithCancel(r.Context())
				stream := &fixtureStream{stop}
				streamMu.Lock()
				streams[cookie.Value] = stream
				streamMu.Unlock()
				defer func() {
					stop()
					streamMu.Lock()
					if streams[cookie.Value] == stream {
						delete(streams, cookie.Value)
					}
					streamMu.Unlock()
				}()
				r = r.WithContext(c)
			}
		}
		if r.Method == "POST" && r.URL.Path == "/fixture/disconnect-catalog" {
			cookie, err := r.Cookie(a.sessionCookieName())
			if err != nil {
				http.Error(w, "missing fixture cookie", 400)
				return
			}
			streamMu.Lock()
			stream := streams[cookie.Value]
			streamMu.Unlock()
			if stream == nil {
				http.Error(w, "stream missing", 404)
				return
			}
			stream.stop()
			w.WriteHeader(http.StatusNoContent)
			return
		}
		h.ServeHTTP(w, r)
	}))
	defer ts.Close()
	user := func(name string) (User, string) {
		t.Helper()
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		must(e)
		must(s.MarkEmailVerified(ctx, u.Email))
		se, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		must(e)
		return u, se
	}
	owner, own := user("Owner")
	shared, member := user("Member")
	noAccess, foreign := user("Other")
	_, empty := user("NoBoards")
	ownOther, _, e := s.CreateSession(ctx, owner.ID, time.Hour)
	must(e)
	b, e := s.CreateBoard(ctx, owner.ID, "Before")
	must(e)
	other, e := s.CreateBoard(ctx, owner.ID, "Another")
	must(e)
	mine, e := s.CreateBoard(ctx, shared.ID, "Personal")
	must(e)
	outside, e := s.CreateBoard(ctx, noAccess.ID, "Outside")
	must(e)
	l, e := s.CreateList(ctx, other.ID, "Tasks")
	must(e)
	card, e := s.CreateCard(ctx, l.ID, "Keep task", "", false)
	must(e)
	group, e := s.CreateGroupOwned(ctx, owner.ID, "Shared")
	must(e)
	must(s.AddUserToGroup(ctx, group.ID, owner.ID))
	must(s.AddUserToGroup(ctx, group.ID, shared.ID))
	must(s.AddBoardToGroup(ctx, b.ID, group.ID))

	call := func(t *testing.T, credential, method, path, idempotency, body string, status int, out any) {
		t.Helper()
		req, e := http.NewRequestWithContext(t.Context(), method, ts.URL+"/api/"+path, strings.NewReader(body))
		must(e)
		req.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(credential, "tla_") {
			req.Header.Set("Authorization", "Bearer "+credential)
		} else if credential != "" {
			req.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: credential})
		}
		if idempotency != "" {
			req.Header.Set("Idempotency-Key", idempotency)
		}
		resp, e := ts.Client().Do(req)
		must(e)
		defer resp.Body.Close()
		if resp.StatusCode != status {
			t.Fatalf("%s %s: HTTP %d want %d", method, path, resp.StatusCode, status)
		}
		if out != nil {
			must(json.NewDecoder(resp.Body).Decode(out))
		}
	}
	var key struct{ Token string }
	call(t, own, "POST", "me/agents", "", `{"name":"Writer","all_boards":true,"write":true,"board_ids":[]}`, 201, &key)

	t.Run("real HTTP streams", func(t *testing.T) {
		open := func(credential, path string, status int) <-chan string {
			t.Helper()
			c, cancel := context.WithCancel(t.Context())
			t.Cleanup(cancel)
			req, e := http.NewRequestWithContext(c, "GET", ts.URL+"/api/"+path, nil)
			must(e)
			if credential != "" {
				req.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: credential})
			}
			resp, e := ts.Client().Do(req)
			must(e)
			t.Cleanup(func() { resp.Body.Close() })
			if resp.StatusCode != status {
				t.Fatalf("GET %s: HTTP %d want %d", path, resp.StatusCode, status)
			}
			if status != 200 {
				return nil
			}
			scanner := bufio.NewScanner(resp.Body)
			if !scanner.Scan() || scanner.Text() != ": connected" {
				t.Fatal("stream did not connect")
			}
			messages := make(chan string, 10)
			go func() {
				defer close(messages)
				for scanner.Scan() {
					if line := scanner.Text(); strings.HasPrefix(line, "data: ") {
						select {
						case messages <- strings.TrimPrefix(line, "data: "):
						case <-c.Done():
							return
						}
					}
				}
			}()
			return messages
		}
		expect := func(ch <-chan string) {
			t.Helper()
			select {
			case x, ok := <-ch:
				if !ok || x != "boards.changed" {
					t.Fatalf("unexpected catalog data %q", x)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("catalog event missing")
			}
		}
		quiet := func(ch <-chan string) {
			t.Helper()
			select {
			case m, ok := <-ch:
				if ok {
					t.Fatalf("unauthorized/duplicate catalog event: %q", m)
				} else {
					t.Fatal("stream closed unexpectedly")
				}
			case <-time.After(200 * time.Millisecond):
			}
		}
		open("", "boards/events", 401)
		open(foreign, "boards/"+agentNumber(b.ID)+"/events", 403)
		owners := []<-chan string{open(own, "boards/events", 200), open(ownOther, "boards/events", 200)}
		sharedEvents := open(member, "boards/events", 200)
		foreignEvents := open(foreign, "boards/events", 200)
		emptyEvents := open(empty, "boards/events", 200)
		agentURL := "v1/boards/" + agentNumber(b.ID)
		humanURL := "boards/" + agentNumber(b.ID)
		call(t, key.Token, "PATCH", agentURL, "catalog-rename-1", `{"title":"Agent renamed"}`, 200, nil)
		for _, ch := range owners {
			expect(ch)
		}
		expect(sharedEvents)
		quiet(foreignEvents)
		quiet(emptyEvents)
		call(t, key.Token, "PATCH", agentURL, "catalog-rename-1", `{"title":"Agent renamed"}`, 200, nil)
		quiet(owners[0])
		quiet(sharedEvents)
		call(t, ownOther, "PATCH", humanURL, "", `{"title":"Human renamed"}`, 200, nil)
		for _, ch := range owners {
			expect(ch)
		}
		expect(sharedEvents)
		call(t, own, "PATCH", humanURL, "", `{"color":"#aa5511"}`, 200, nil)
		for _, ch := range owners {
			expect(ch)
		}
		expect(sharedEvents)
		must(s.RemoveUserFromGroup(ctx, group.ID, shared.ID))
		call(t, own, "PATCH", humanURL, "", `{"title":"After access revoked"}`, 200, nil)
		for _, ch := range owners {
			expect(ch)
		}
		quiet(sharedEvents)
		quiet(foreignEvents)
		// The former member can still receive an update to an accessible own board.
		call(t, member, "PATCH", "boards/"+agentNumber(mine.ID), "", `{"title":"Member changed personal board"}`, 200, nil)
		expect(sharedEvents)
		quiet(owners[0])
		quiet(foreignEvents)
		// A revoked session is disconnected at the next catalog event.
		must(s.DeleteSession(ctx, ownOther))
		call(t, own, "PATCH", humanURL, "", `{"title":"After logout"}`, 200, nil)
		expect(owners[0])
		select {
		case _, ok := <-owners[1]:
			if ok {
				t.Fatal("revoked session received an event")
			}
		case <-time.After(5 * time.Second):
			t.Fatal("revoked session still streaming")
		}
		var result Board
		call(t, own, "GET", humanURL, "", "", 200, &result)
		if result.Title != "After logout" || result.Color != "#aa5511" {
			t.Fatalf("unexpected result: %+v", result)
		}
	})

	t.Run("real browsers", func(t *testing.T) {
		browser := os.Getenv("TRELLOLITE_CATALOG_BROWSER")
		if browser == "" {
			t.Skip("set TRELLOLITE_CATALOG_BROWSER to the Chromium executable for real UI coverage")
		}
		must(s.AddUserToGroup(ctx, group.ID, shared.ID))
		must(s.UpdateBoard(ctx, b.ID, "Browser before"))
		more, _, e := s.CreateSession(ctx, owner.ID, time.Hour)
		must(e)
		differentSession, _, e := s.CreateSession(ctx, owner.ID, time.Hour)
		must(e)
		fixture := map[string]any{"different": differentSession, "url": ts.URL, "cookie": a.sessionCookieName(), "owner": own, "second": more, "member": member, "outsider": foreign, "token": key.Token, "board": b.ID, "other": other.ID, "memberBoard": mine.ID, "foreignBoard": outside.ID, "card": card.ID, "empty": empty}
		raw, e := json.Marshal(fixture)
		must(e)
		c, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
		defer cancel()
		cmd := exec.CommandContext(c, "node", "../scripts/board-catalog.browser.cjs")
		cmd.Env = append(os.Environ(), "CHROMIUM_BIN="+browser)
		cmd.Stdin = strings.NewReader(string(raw))
		out, e := cmd.CombinedOutput()
		if e != nil {
			t.Fatalf("browser test: %v\n%s", e, out)
		}
		t.Log(string(out))
	})
}

// Keep card traffic on the per-board stream. A slow catalog subscriber is
// disconnected instead of quietly dropping a rename; cancel is idempotent.
func TestBoardCatalogBuffer(t *testing.T) {
	b := NewEventBus()
	ch, stop := b.SubscribeCatalog()
	b.Publish(Event{Type: "card.updated", BoardID: 17})
	select {
	case <-ch:
		t.Fatal("card event leaked to catalog")
	default:
	}
	for i := 0; i <= cap(ch); i++ {
		b.Publish(Event{Type: "board.updated", BoardID: 17})
	}
	count := 0
	for id := range ch {
		if id != 17 {
			t.Fatal("unexpected internal ID")
		}
		count++
	}
	if count != cap(ch) {
		t.Fatalf("expected %d queued events before reconnect, got %d", cap(ch), count)
	}
	stop()
	next, cancel := b.SubscribeCatalog()
	defer cancel()
	b.Publish(Event{Type: "board.moved", BoardID: 18})
	select {
	case id := <-next:
		if id != 18 {
			t.Fatal("bad move event")
		}
	default:
		t.Fatal("missing move")
	}
}
