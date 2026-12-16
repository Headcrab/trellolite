package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

var (
	errAssignmentRefused   = errors.New("assignment mail refused")
	errAssignmentTransient = errors.New("assignment mail not acknowledged")
)

// Only assignments opt in. Partial configuration pauses the worker, never
// switches providers; verification and password resets stay on their own path.
func (a *api) assignmentDelivery(rt http.RoundTripper) assignmentSender {
	key := getenv("ASSIGNMENT_RESEND_API_KEY", "")
	from := getenv("ASSIGNMENT_RESEND_FROM", "")
	if key == "" && from == "" {
		if getenv("SMTP_HOST", "") == "" || getenv("SMTP_PORT", "") == "" || getenv("SMTP_FROM", "") == "" {
			return nil
		}
		return func(_ context.Context, msg assignmentMessage) error {
			return a.sendEmailID(msg.to, msg.subject, msg.body, "assignment-"+agentNumber(msg.id))
		}
	}
	if key == "" || strings.IndexFunc(key, func(r rune) bool { return r < 33 || r > 126 }) >= 0 || !safeMailbox(from) {
		return nil
	}
	client := &http.Client{
		Transport:     rt,
		Timeout:       10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return func(ctx context.Context, msg assignmentMessage) error {
		if !safeMailbox(msg.to) {
			return errAssignmentRefused
		}
		payload, err := json.Marshal(map[string]any{
			"from": from, "to": []string{msg.to}, "subject": msg.subject, "text": msg.body,
		})
		if err != nil {
			return errAssignmentRefused
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.resend.com/emails", bytes.NewReader(payload))
		if err != nil {
			return errAssignmentRefused
		}
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "TrelloLite/1.0")
		// The same outbox event gets the same key across restarts. Resend's
		// 24-hour deduplication window covers the entire outbox lifetime.
		req.Header.Set("Idempotency-Key", "trellolite/assignment-"+agentNumber(msg.id)+"-"+agentNumber(msg.created.UnixMicro()))
		resp, err := client.Do(req)
		if err != nil {
			return errAssignmentTransient
		}
		defer resp.Body.Close()
		// Do not return or log provider payloads or transport errors.
		code := resp.StatusCode
		if code == 408 || code == 425 || code == 429 || code >= 500 {
			return errAssignmentTransient
		}
		if code != http.StatusOK && code != http.StatusConflict {
			return errAssignmentRefused
		}
		const limit = 4096
		body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
		var result struct{ ID, Name string }
		if err != nil || len(body) > limit || json.Unmarshal(body, &result) != nil {
			return errAssignmentTransient
		}
		if code == http.StatusConflict {
			if result.Name == "invalid_idempotent_request" {
				return errAssignmentRefused
			}
			return errAssignmentTransient
		}
		if strings.TrimSpace(result.ID) == "" {
			return errAssignmentTransient
		}
		return nil
	}
}
