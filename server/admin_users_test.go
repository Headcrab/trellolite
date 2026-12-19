package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"golang.org/x/crypto/bcrypt"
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

// Test double for both OAuth providers; no outgoing network access.
type loginFixtures map[string]string

func (f loginFixtures) RoundTrip(r *http.Request) (*http.Response, error) {
	value, ok := f[r.URL.Host+r.URL.Path]
	if !ok {
		return nil, fmt.Errorf("unexpected fixture path %s", r.URL.Path)
	}
	return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(value))}, nil
}
func TestAdminLoginDirectory(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("requires isolated PostgreSQL")
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("login_directory_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	must(s.Migrate(ctx))
	// Simulate existing users on a pre-migration installation.
	_, err = db.Exec("alter table users drop column last_login_at")
	must(err)
	member, err := s.CreateUser(ctx, "member@example.invalid", "", "Member")
	must(err)
	hash, err := bcrypt.GenerateFromPassword([]byte("test-only"), bcrypt.MinCost)
	must(err)
	alice, err := s.CreateUser(ctx, "alice_1@example.invalid", string(hash), "Alice")
	must(err)
	_, err = s.CreateUser(ctx, "aliceZ1@example.invalid", "", "Alice")
	must(err)
	must(s.Migrate(ctx))
	must(s.Migrate(ctx))
	admin, err := s.CreateUser(ctx, "admin@example.invalid", "", "Admin")
	must(err)
	_, err = db.Exec("update users set is_admin=true where id=$1", admin.ID)
	must(err)
	adm, _, err := s.CreateSession(ctx, admin.ID, time.Hour)
	must(err)
	mem, _, err := s.CreateSession(ctx, member.ID, time.Hour)
	must(err)
	_, err = s.CreateBoard(ctx, alice.ID, "Fixture")
	must(err)
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	call := func(method, path, body, key string, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if key != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: key})
		}
		if strings.Contains(path, "/callback") {
			r.AddCookie(&http.Cookie{Name: "oauth_state", Value: "test-state"})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: %d != %d: %s", method, path, w.Code, status, w.Body)
		}
		return w
	}
	rows := func(q string) []adminUser {
		t.Helper()
		res := call("GET", "admin/users?"+q, "", adm, 200)
		var result []adminUser
		must(json.Unmarshal(res.Body.Bytes(), &result))
		if result == nil {
			t.Fatal("expected a list")
		}
		return result
	}
	find := func(q string) adminUser {
		t.Helper()
		r := rows("q=" + q)
		if len(r) != 1 {
			t.Fatalf("expected exact match: %s got %d", q, len(r))
		}
		return r[0]
	}
	for _, v := range []struct {
		key  string
		code int
	}{{"", 401}, {mem, 403}} {
		r := call("GET", "admin/users?q=alice", "", v.key, v.code)
		if strings.Contains(r.Body.String(), "last_login_at") {
			t.Fatal("leaked metadata")
		}
	}
	group, err := s.CreateGroupOwned(ctx, member.ID, "Group")
	must(err)
	g := call("GET", fmt.Sprintf("groups/%d/users/search?q=Alice", group.ID), "", mem, 200).Body.String()
	if !strings.Contains(g, alice.Email) || strings.Contains(g, "last_login_at") {
		t.Fatal("incorrect group directory projection")
	}
	const target = "ALICE_1@EXAMPLE.INVALID"
	if find(target).LastLoginAt != nil {
		t.Fatal("old account should have unknown login")
	}
	body := `{"Email":"alice_1@example.invalid","Password":"test-only"}`
	call("POST", "auth/login", body, "", 403)
	must(s.MarkEmailVerified(ctx, alice.Email))
	wrong := strings.Replace(body, "test-only", "incorrect", 1)
	call("POST", "auth/login", wrong, "", 401)
	if find(target).LastLoginAt != nil {
		t.Fatal("failed logins must not count")
	}
	login := call("POST", "auth/login", body, "", 200)
	key := login.Result().Cookies()[0].Value
	first := find(target).LastLoginAt
	if first == nil {
		t.Fatal("success not recorded")
	}
	if w := call("GET", "auth/me", "", key, 200); strings.Contains(w.Body.String(), "last_login_at") {
		t.Fatal("metadata in auth/me")
	}
	call("POST", "auth/logout", "", key, 200)
	call("POST", "auth/login", wrong, "", 401)
	if v := find(target).LastLoginAt; v == nil || !v.Equal(*first) {
		t.Fatal("logout/activity should not modify login")
	}
	call("POST", "auth/login", body, "", 200)
	if v := find(target).LastLoginAt; v == nil || !v.After(*first) {
		t.Fatal("later login missing")
	}
	for _, provider := range []string{"GITHUB", "GOOGLE"} {
		t.Setenv("OAUTH_"+provider+"_CLIENT_ID", "fixture")
		t.Setenv("OAUTH_"+provider+"_CLIENT_SECRET", "fixture")
	}
	orig := http.DefaultTransport
	defer func() { http.DefaultTransport = orig }()
	http.DefaultTransport = loginFixtures{"github.com/login/oauth/access_token": `{"access_token":"fixture"}`, "api.github.com/user": `{"id":1234,"login":"Fixture"}`, "api.github.com/user/emails": `[{"email":"git@example.invalid","verified":true,"primary":true}]`, "oauth2.googleapis.com/token": `{"access_token":"fixture"}`, "openidconnect.googleapis.com/v1/userinfo": `{"sub":"fixture","email":"goo@example.invalid","email_verified":true,"name":"Google"}`}
	for _, pair := range [][3]string{{"github", "1234", "git@example.invalid"}, {"google", "fixture", "goo@example.invalid"}} {
		u, err := s.EnsureOAuthUser(ctx, pair[0], pair[1], pair[2], "Fixture")
		must(err)
		_, err = s.CreateBoard(ctx, u.ID, "Existing")
		must(err)
		call("GET", "auth/oauth/"+pair[0]+"/callback?code=fake&state=wrong", "", "", 400)
		if find(pair[2]).LastLoginAt != nil {
			t.Fatal("OAuth failure counted")
		}
		call("GET", "auth/oauth/"+pair[0]+"/callback?code=fake&state=test-state", "", "", 302)
		if find(pair[2]).LastLoginAt == nil {
			t.Fatal("OAuth success missing", pair[0])
		}
	}
	for _, dir := range []string{"asc", "desc"} {
		var prev *time.Time
		nulls := false
		for _, u := range rows("sort=last_login_at&direction=" + dir) {
			if u.LastLoginAt == nil {
				nulls = true
				continue
			}
			if nulls || prev != nil && (dir == "asc" && u.LastLoginAt.Before(*prev) || dir == "desc" && u.LastLoginAt.After(*prev)) {
				t.Fatal("unstable date order", dir)
			}
			prev = u.LastLoginAt
		}
	}
	if r := rows("q=Alice&sort=name&direction=desc"); len(r) != 2 || r[0].ID != alice.ID {
		t.Fatal("unstable tie order")
	}
	if r := rows("sort=email&direction=asc&limit=1"); len(r) != 1 || r[0].ID != admin.ID {
		t.Fatal("sort must precede limit")
	}
	call("GET", "admin/users?sort=unsupported", "", adm, 400)
	call("GET", "admin/users?direction=unsupported", "", adm, 400)
	if len(rows("q=missing")) != 0 {
		t.Fatal("expected empty results")
	}
}
