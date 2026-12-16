package main

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type assignmentHTTPStub func(*http.Request) (*http.Response, error)

func (f assignmentHTTPStub) RoundTrip(r *http.Request) (*http.Response, error) {
	defer r.Body.Close()
	return f(r)
}

func assignmentReply(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

func TestAssignmentTransportConfig(t *testing.T) {
	a := new(api)
	t.Setenv("SMTP_HOST", "127.0.0.1")
	t.Setenv("SMTP_PORT", "2525")
	t.Setenv("SMTP_FROM", "smtp@example.invalid")
	const from = "notify@example.invalid"
	for _, test := range []struct{ key, from string }{
		{"", from}, {"fake", ""}, {"fake", "bad"}, {"fake\r\nBcc: bad", from}, {"fake", "bad@example.invalid,other@example.invalid"},
	} {
		t.Setenv("ASSIGNMENT_RESEND_API_KEY", test.key)
		t.Setenv("ASSIGNMENT_RESEND_FROM", test.from)
		if a.assignmentDelivery(nil) != nil {
			t.Fatal("unexpected SMTP fallback on invalid Resend configuration")
		}
	}
	t.Setenv("SMTP_HOST", "")
	t.Setenv("ASSIGNMENT_RESEND_API_KEY", "fake")
	t.Setenv("ASSIGNMENT_RESEND_FROM", from)
	t.Setenv("PUBLIC_BASE_URL", "https://board.example.invalid")
	if a.assignmentDelivery(nil) == nil || mailReady() {
		t.Fatal("assignment transport must be independent of account SMTP")
	}
}

func TestAssignmentResend(t *testing.T) {
	t.Setenv("ASSIGNMENT_RESEND_API_KEY", "fake")
	t.Setenv("ASSIGNMENT_RESEND_FROM", "notify@example.invalid")
	t.Setenv("SMTP_HOST", "")
	msg := assignmentMessage{id: 42, created: time.UnixMicro(123), to: "agent@example.invalid", subject: "subject", body: "body"}
	for _, test := range []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"accepted", 200, `{"id":"a5cd"}`, nil},
		{"missing id", 200, `{"id":" "}`, errAssignmentTransient},
		{"malformed", 200, `{"id":"a5cd"} garbage`, errAssignmentTransient},
		{"oversize", 200, `{"id":"a5cd"}` + strings.Repeat(" ", 4096), errAssignmentTransient},
		{"refuse redirect", 307, "", errAssignmentRefused},
		{"bad credentials", 401, "sensitive data", errAssignmentRefused},
		{"unverified sender", 403, "sensitive data", errAssignmentRefused},
		{"concurrent retry", 409, `{"name":"concurrent_idempotent_requests"}`, errAssignmentTransient},
		{"payload changed", 409, `{"name":"invalid_idempotent_request"}`, errAssignmentRefused},
		{"rate limit", 429, "sensitive data", errAssignmentTransient},
		{"outage", 503, "sensitive data", errAssignmentTransient},
		{"network failure", 0, "", errAssignmentTransient},
	} {
		t.Run(test.name, func(t *testing.T) {
			calls := 0
			send := new(api).assignmentDelivery(assignmentHTTPStub(func(r *http.Request) (*http.Response, error) {
				calls++
				deadline, ok := r.Context().Deadline()
				if !ok || time.Until(deadline) > 10*time.Second || calls != 1 || r.Method != "POST" || r.URL.String() != "https://api.resend.com/emails" ||
					r.Header.Get("Authorization") != "Bearer fake" || r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Idempotency-Key") != "trellolite/assignment-42-123" {
					t.Fatal("unexpected outbound request")
				}
				if test.status == 0 {
					return nil, errors.New("sensitive network failure")
				}
				resp := assignmentReply(test.status, test.body)
				resp.Header.Set("Location", "https://other.example.invalid/")
				return resp, nil
			}))
			if got := send(t.Context(), msg); got != test.want || calls != 1 {
				t.Fatal("unexpected result or number of HTTP requests")
			}
		})
	}
}
