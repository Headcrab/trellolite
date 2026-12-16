package main

import (
	"bufio"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestAssignmentValidation(t *testing.T) {
	for _, s := range []string{"", "user", "a@b", "User <a@example.invalid>", "a@example.invalid,b@example.invalid", "a@example.invalid\r\nBcc: b@example.invalid", "a@example..invalid", "a@-example.invalid"} {
		if safeMailbox(s) {
			t.Errorf("accepted %q", s)
		}
	}
	if !safeMailbox("agent+1@example.invalid") {
		t.Fatal("rejected plain mailbox")
	}
	t.Setenv("PUBLIC_BASE_URL", "https://fallback.example.invalid/")
	t.Setenv("ASSIGNMENT_ORIGIN", "")
	if assignmentOrigin() != "https://fallback.example.invalid" {
		t.Fatal("missing fallback")
	}
	for _, o := range []string{"http://site.invalid", "https://user@site.invalid", "https://site.invalid/oauth", "https://site.invalid/?redirect=other", "https://site.invalid/#fragment"} {
		t.Setenv("ASSIGNMENT_ORIGIN", o)
		if assignmentOrigin() != "" {
			t.Errorf("unsafe assignment origin %s", o)
		}
	}
	for _, date := range []string{"2026-02-30T00:00:00Z", "2026-01-01", "2026-01-01T00:00:00", "0001-01-01T00:00:00+04:00"} {
		if _, err := (assignmentInput{RequestedAt: &date}).parse(); err == nil {
			t.Errorf("accepted date %s", date)
		}
	}
}

// Exercise the real SMTP encoder and envelope, exclusively against loopback.
// The first DATA is rejected temporarily to cover retry and stable Message-ID.
func localAssignmentSMTP(t *testing.T) <-chan string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	t.Setenv("SMTP_HOST", "127.0.0.1")
	t.Setenv("SMTP_PORT", strconv.Itoa(ln.Addr().(*net.TCPAddr).Port))
	t.Setenv("SMTP_USERNAME", "")
	t.Setenv("SMTP_PASSWORD", "")
	t.Setenv("SMTP_FROM", "TrelloLite <notify@example.invalid>")
	t.Setenv("ASSIGNMENT_ORIGIN", "https://board.example.invalid/")
	out := make(chan string, 8)
	go func() {
		first := true
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			func() {
				defer conn.Close()
				conn.SetDeadline(time.Now().Add(5 * time.Second))
				fmt.Fprint(conn, "220 local.test ready\r\n")
				scan := bufio.NewScanner(conn)
				var message strings.Builder
				for scan.Scan() {
					line := scan.Text()
					switch {
					case strings.HasPrefix(line, "RCPT TO:"):
						message.WriteString(line + "\n")
					case line == "DATA":
						fmt.Fprint(conn, "354 go ahead\r\n")
						for scan.Scan() && scan.Text() != "." {
							message.WriteString(scan.Text() + "\n")
						}
						out <- message.String()
						if first {
							first = false
							fmt.Fprint(conn, "451 temporary error\r\n")
							return
						}
					case line == "QUIT":
						fmt.Fprint(conn, "221 bye\r\n")
						return
					}
					fmt.Fprint(conn, "250 local.test\r\n")
				}
			}()
		}
	}()
	return out
}

func TestAssignments(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("assignments_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	exec := func(q string, args ...any) { t.Helper(); _, e := db.Exec(q, args...); check(e) }
	exec("create schema " + ns)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	check(s.Migrate(ctx))
	check(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := testAPI(a)
	messages := localAssignmentSMTP(t)
	t.Setenv("ASSIGNMENT_RESEND_API_KEY", "")
	t.Setenv("ASSIGNMENT_RESEND_FROM", "")
	send := a.assignmentDelivery(nil)
	if send == nil {
		t.Fatal("missing SMTP transport")
	}
	user := func(name string) (User, string) {
		t.Helper()
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(e)
		check(s.MarkEmailVerified(ctx, u.Email))
		key, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		check(e)
		return u, key
	}
	owner, session := user("owner")
	_, other := user("other")
	call := func(cred, method, path, body string, status int, out any) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Host = "untrusted.example.invalid"
		if strings.HasPrefix(cred, "tla_") {
			r.Header.Set("Authorization", "Bearer "+cred)
			r.Header.Set("Idempotency-Key", "same-request")
		} else {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: cred})
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s got %d; expected %d: %s", method, path, w.Code, status, w.Body.String())
		}
		if out != nil {
			check(json.Unmarshal(w.Body.Bytes(), out))
		}
		return w.Body.String()
	}
	board, e := s.CreateBoard(ctx, owner.ID, "Tasks")
	check(e)
	list, e := s.CreateList(ctx, board.ID, "Active")
	check(e)
	otherBoard, e := s.CreateBoard(ctx, owner.ID, "Other")
	check(e)
	otherList, e := s.CreateList(ctx, otherBoard.ID, "Outside")
	check(e)
	old, e := s.CreateCard(ctx, list.ID, "Existing", "", false)
	check(e)
	var grant struct {
		Token string
		Agent agentKey
	}
	call(session, "POST", "me/agents", fmt.Sprintf(`{"name":"temporary","board_ids":[%d],"write":true}`, board.ID), 201, &grant)
	profileBody := fmt.Sprintf(`{"name":"Helper","email":"agent@example.invalid","key_ids":[%d]}`, grant.Agent.ID)
	const profiles = "me/agent-profiles"
	const importPath = "me/assignment-import"
	var p agentProfile
	call(grant.Token, "POST", profiles, profileBody, 401, nil)
	call(other, "POST", profiles, profileBody, 400, nil)
	call(session, "POST", profiles, strings.Replace(profileBody, "agent@", "bad\n@", 1), 400, nil)
	call(session, "POST", profiles, profileBody, 201, &p)
	if p.ID <= 0 || p.Name != "Helper" || len(p.KeyIDs) != 1 {
		t.Fatal("profile missing")
	}
	call(other, "PATCH", profiles+"/"+agentNumber(p.ID), profileBody, 404, nil)
	if raw := call(other, "GET", profiles, "", 200, nil); strings.Contains(raw, p.Email) {
		t.Fatal("sibling account leaked profile")
	}
	if raw := call(session, "GET", profiles, "", 200, nil); !strings.Contains(raw, p.Email) {
		t.Fatal("owner lost contact")
	}
	call(session, "POST", profiles, strings.NewReplacer("Helper", "Another", "agent@", "other@").Replace(profileBody), 400, nil)
	boardPath := "boards/" + agentNumber(board.ID)
	for _, raw := range []string{
		call(session, "GET", boardPath+"/agents", "", 200, nil),
		call(grant.Token, "GET", "v1/"+boardPath+"/agents", "", 200, nil),
	} {
		if strings.Contains(raw, "@") || strings.Contains(raw, "key_ids") || !strings.Contains(raw, "Helper") {
			t.Fatalf("unsafe directory %s", raw)
		}
	}
	if raw := call(session, "GET", "boards/"+agentNumber(otherBoard.ID)+"/agents", "", 200, nil); strings.Contains(raw, "Helper") {
		t.Fatal("agent exposed outside scope")
	}
	makeImport := func(code string) string {
		return fmt.Sprintf(`{"cards":[{"code":"%s","requested_at":"2026-01-01T00:01:02+05:00","assignee_agent_id":%d}]}`, code, p.ID)
	}
	batch := makeImport(old.Code)
	call(grant.Token, "POST", importPath, batch, 401, nil)
	call(other, "POST", importPath, batch, 404, nil)
	call(session, "POST", importPath, strings.Replace(batch, "]}", `,{"code":"ZZZ-99999999","assignee_id":1}]}`, 1), 404, nil)
	for _, n := range []int{1, 0} {
		var result struct{ Updated int }
		call(session, "POST", importPath, batch, 200, &result)
		if result.Updated != n {
			t.Errorf("updated %d; want %d", result.Updated, n)
		}
	}
	call(session, "POST", importPath, strings.Replace(batch, "00:01:02", "00:02:02", 1), 409, nil)
	var card Card
	raw := call(grant.Token, "GET", "v1/cards/"+agentNumber(old.ID), "", 200, &card)
	if strings.Contains(raw, "@") || card.Assignee != "Helper" || idValue(card.AssigneeAgentID) != p.ID ||
		card.RequestedAt == nil || card.RequestedAt.UTC().Format(time.RFC3339) != "2025-12-31T19:01:02Z" ||
		!card.CreatedAt.Equal(old.CreatedAt) || card.DueAt != nil {
		t.Fatal("historical import lost isolation")
	}
	count := func(status string, want int) {
		t.Helper()
		var n int
		check(db.QueryRow("select count(*) from assignment_outbox where status=$1", status).Scan(&n))
		if n != want {
			t.Fatalf("outbox %s: got %d want %d", status, n, want)
		}
	}
	count("pending", 0)
	path := "cards/" + agentNumber(old.ID)
	call(session, "PATCH", path, `{"assignee_id":1,"assignee_agent_id":1}`, 400, nil)
	call(session, "PATCH", path, `{"assignee_email":"recipient@example.invalid"}`, 400, nil)
	call(session, "POST", path+"/move", fmt.Sprintf(`{"target_list_id":%d}`, otherList.ID), 409, nil)
	call(session, "POST", "lists/"+agentNumber(list.ID)+"/move", fmt.Sprintf(`{"target_board_id":%d}`, otherBoard.ID), 409, nil)
	var share struct{ Token string }
	call(session, "POST", path+"/share", "", 200, &share)
	if raw := call("", "GET", "public/share/"+share.Token, "", 200, nil); strings.Contains(raw, "Helper") || strings.Contains(raw, "requested_at") || strings.Contains(raw, "assignee_agent_id") {
		t.Fatal("public share exposed private assignments")
	}
	archiveBody := fmt.Sprintf(`{"board_id":%d}`, board.ID)
	call(session, "POST", path+"/archive", archiveBody, 200, nil)
	if _, err = db.Exec("update cards set assignee_agent_id=null where id=$1", old.ID); err == nil {
		t.Fatal("archived assignment was mutable")
	}
	var archive struct{ Cards []archivedCard }
	if raw := call(session, "GET", boardPath+"/archive", "", 200, &archive); strings.Contains(raw, p.Email) || len(archive.Cards) != 1 ||
		idValue(archive.Cards[0].AssigneeAgentID) != p.ID || archive.Cards[0].RequestedAt == nil {
		t.Fatal("archived assignment damaged or email disclosed")
	}
	call(session, "POST", path+"/restore", archiveBody, 200, nil)
	count("pending", 0)
	create := fmt.Sprintf(`{"title":"PRIVATE","assignee_agent_id":%d,"requested_at":"2026-01-02T10:00:00Z","due_at":"2026-02-01T10:00:00Z"}`, p.ID)
	var newCard Card
	for range 2 {
		call(grant.Token, "POST", "v1/lists/"+agentNumber(list.ID)+"/cards", create, 201, &newCard)
	}
	if newCard.DueAt == nil || newCard.RequestedAt == nil || newCard.Assignee != "Helper" {
		t.Fatal("missing create fields")
	}
	newPath := "cards/" + agentNumber(newCard.ID)
	call(session, "PATCH", newPath, fmt.Sprintf(`{"assignee_agent_id":%d,"requested_at":""}`, p.ID), 200, nil)
	count("pending", 1)
	step := func(want bool) {
		t.Helper()
		worked, e := a.sendNextAssignment(ctx, send)
		check(e)
		if worked != want {
			t.Fatalf("outbox worker: %v, want %v", worked, want)
		}
	}
	receive := func(address string) string {
		t.Helper()
		select {
		case msg := <-messages:
			if !strings.Contains(msg, "RCPT TO:<"+address+">") || strings.Count(msg, "RCPT TO:") != 1 ||
				!strings.Contains(msg, "To: "+address+"\n") || !strings.Contains(msg, "https://board.example.invalid/?card="+newCard.Code) ||
				strings.Contains(msg, "PRIVATE") || strings.Contains(msg, "untrusted") || strings.Contains(msg, "/share/") || strings.Contains(msg, "tla_") {
				t.Fatal("unexpected SMTP envelope or body")
			}
			return msg
		case <-time.After(time.Second):
			t.Fatal("missing SMTP delivery")
			return ""
		}
	}
	step(true)
	first := receive(p.Email)
	count("pending", 1)
	step(false)
	exec("update assignment_outbox set next_attempt=now()")
	step(true)
	second := receive(p.Email)
	id := func(msg string) string {
		_, s, _ := strings.Cut(msg, "Message-ID: ")
		v, _, _ := strings.Cut(s, "\n")
		return v
	}
	if id(first) == "" || id(first) != id(second) {
		t.Fatal("retry lost stable Message-ID")
	}
	count("sent", 1)
	step(false)
	call(session, "PATCH", newPath, fmt.Sprintf(`{"assignee_id":%d}`, owner.ID), 200, nil)
	step(true)
	receive(owner.Email)
	count("sent", 2)
	who := Card{}
	call(grant.Token, "GET", "v1/"+newPath, "", 200, &who)
	if who.AssigneeAgentID != nil || idValue(who.AssigneeUserID) != owner.ID || who.RequestedAt != nil || who.DueAt == nil {
		t.Fatal("human replacement damaged metadata")
	}
	call(session, "PATCH", newPath, fmt.Sprintf(`{"assignee_agent_id":%d}`, p.ID), 200, nil)
	// Use the same outbox and eligibility checks via HTTPS. Recreate the
	// sender between attempts to simulate a restart after an uncertain send.
	t.Setenv("ASSIGNMENT_RESEND_API_KEY", "fake")
	t.Setenv("ASSIGNMENT_RESEND_FROM", "notify@example.invalid")
	var key, payload string
	calls := 0
	stub := assignmentHTTPStub(func(r *http.Request) (*http.Response, error) {
		calls++
		data, e := io.ReadAll(r.Body)
		check(e)
		var mail struct {
			From, Subject, Text string
			To                  []string
		}
		check(json.Unmarshal(data, &mail))
		if mail.From != "notify@example.invalid" || len(mail.To) != 1 || mail.To[0] != p.Email ||
			!strings.Contains(mail.Subject, newCard.Code) || !strings.Contains(mail.Text, "https://board.example.invalid/?card="+newCard.Code) ||
			strings.Contains(string(data), "PRIVATE") || strings.Contains(string(data), "untrusted") || strings.Contains(string(data), "tla_") {
			t.Fatal("unexpected HTTPS assignment content")
		}
		id := r.Header.Get("Idempotency-Key")
		switch calls {
		case 1:
			key, payload = id, string(data)
			return assignmentReply(503, ""), nil
		case 2:
			if key == "" || key != id || payload != string(data) {
				t.Fatal("retry changed key or payload")
			}
			return assignmentReply(200, `{"id":"accepted"}`), nil
		case 3:
			if key == id {
				t.Fatal("different assignments reused the same idempotency key")
			}
			return assignmentReply(403, ""), nil
		default:
			t.Fatal("unexpected HTTP retry")
			return nil, nil
		}
	})
	send = a.assignmentDelivery(stub)
	step(true)
	count("pending", 1)
	step(false)
	exec("update assignment_outbox set next_attempt=now() where status='pending'")
	send = a.assignmentDelivery(stub)
	step(true)
	count("sent", 3)
	reassign := func() {
		call(session, "PATCH", newPath, `{"assignee_id":0}`, 200, nil)
		call(session, "PATCH", newPath, fmt.Sprintf(`{"assignee_agent_id":%d}`, p.ID), 200, nil)
	}
	reassign()
	step(true)
	count("failed", 1)
	step(false)
	reassign()
	call(session, "PATCH", profiles+"/"+agentNumber(p.ID), strings.Replace(profileBody, "agent@", "other@", 1), 200, nil)
	step(true)
	count("cancelled", 1)
	var humanCreated Card
	call(session, "POST", "lists/"+agentNumber(list.ID)+"/cards", create, 201, &humanCreated)
	if idValue(humanCreated.AssigneeAgentID) != p.ID || humanCreated.RequestedAt == nil || humanCreated.DueAt == nil || humanCreated.Assignee != "Helper" {
		t.Fatal("missing browser creation fields")
	}
	call(session, "DELETE", "me/agents/"+agentNumber(grant.Agent.ID), "", 200, nil)
	step(true)
	count("cancelled", 2)
	call(session, "POST", "lists/"+agentNumber(list.ID)+"/cards", create, 400, nil)
	if calls != 3 || len(messages) != 0 {
		t.Fatal("stale assignment sent")
	}
}
