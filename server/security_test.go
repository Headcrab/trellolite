package main

import (
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func testAPI(a *api) http.Handler {
	mux := http.NewServeMux()
	a.routes(mux)
	return withLogging(a.log, withBrowserSecurity(mux))
}

func TestHTTPPolicy(t *testing.T) {
	var logs bytes.Buffer
	a := newAPI(nil, slog.New(slog.NewTextHandler(&logs, nil)))
	handler := testAPI(a)
	for _, tc := range []struct {
		method, path, origin string
		want                 int
	}{
		{"GET", "/api/health", "", 200},
		{"POST", "/api/auth/logout", "https://board.example", 200},
		{"POST", "/api/auth/logout", "https://other.example", 403},
		{"GET", "/api/cards/1/share", "", 405},
		{"POST", "/api/cards/1/share", "", 401},
		{"GET", "/api/boards/1/full", "", 401},
		{"GET", "/api/boards/1/events", "", 401},
		{"GET", "/api/lists/1/cards", "", 401},
		{"GET", "/api/cards/1/comments", "", 401},
	} {
		t.Run(tc.method+" "+tc.path+" "+tc.origin, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, "https://board.example"+tc.path, nil)
			if tc.origin != "" {
				r.Header.Set("Origin", tc.origin)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != tc.want {
				t.Fatalf("status %d; want %d", w.Code, tc.want)
			}
			for k, v := range map[string]string{"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff"} {
				if w.Header().Get(k) != v {
					t.Errorf("%s: want %s", k, v)
				}
			}
		})
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /share/{token}", a.handleHealth)
	w := httptest.NewRecorder()
	withLogging(a.log, withBrowserSecurity(mux)).ServeHTTP(w, httptest.NewRequest("GET", "/share/test-only-link?test-value", nil))
	if !strings.Contains(logs.String(), "/share/{token}") || strings.Contains(logs.String(), "test-only-link") || strings.Contains(logs.String(), "test-value") {
		t.Fatal("logs must contain route templates only")
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("share cache policy")
	}
}

func TestMailAndSessionPolicy(t *testing.T) {
	for _, key := range []string{"PUBLIC_BASE_URL", "RAILWAY_PUBLIC_DOMAIN", "COOKIE_SECURE", "RAILWAY_ENVIRONMENT_ID", "SMTP_HOST"} {
		t.Setenv(key, "")
	}
	for raw, want := range map[string]string{
		"":                            "",
		"https://board.example/":      "https://board.example",
		"http://board.example":        "",
		"http://localhost:8080":       "http://localhost:8080",
		"https://board.example/board": "",
	} {
		t.Setenv("PUBLIC_BASE_URL", raw)
		if accountOrigin() != want {
			t.Fatalf("invalid origin policy for %s", raw)
		}
	}
	t.Setenv("PUBLIC_BASE_URL", "")
	t.Setenv("RAILWAY_PUBLIC_DOMAIN", "board.example")
	if accountOrigin() != "https://board.example" {
		t.Fatal("Railway origin")
	}
	a := newAPI(nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	w := httptest.NewRecorder()
	a.setSessionCookie(w, "test", time.Now().Add(time.Hour))
	a.setStateCookie(w, "test")
	a.clearSessionCookie(w)
	cs := w.Result().Cookies()
	if len(cs) != 3 {
		t.Fatal("cookie count")
	}
	for _, c := range cs {
		if !c.Secure || !c.HttpOnly {
			t.Fatal("cookie flags")
		}
	}
	const address = "member@example.invalid"
	a.putResetToken(address, "first", time.Minute)
	a.putResetToken(address, "second", time.Minute)
	if _, ok := a.takeResetToken("first"); ok {
		t.Fatal("superseded link usable")
	}
	if email, ok := a.takeResetToken("second"); !ok || email != address {
		t.Fatal("valid link rejected")
	}
	if _, ok := a.takeResetToken("second"); ok {
		t.Fatal("link reused")
	}
	a.putVerifyToken(address, "expired", -time.Second)
	if _, ok := a.takeVerifyToken("expired"); ok {
		t.Fatal("expired verification accepted")
	}
}

func TestRateLimitUsesAddress(t *testing.T) {
	a := newAPI(nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := a.withRateLimit("test", 1, time.Minute, a.handleHealth)
	for i, addr := range []string{"[::1]:1111", "[::1]:1112", "127.0.0.1:1113"} {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = addr
		w := httptest.NewRecorder()
		handler(w, r)
		if w.Code != []int{200, 429, 200}[i] {
			t.Fatalf("%s status %d", addr, w.Code)
		}
	}
}
