package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"database/sql"
	"errors"
	"io"
	"net"
	"net/smtp"
	"net/url"
	"time"
)

// Assignment URLs are private deep links, never public share tokens. A bad
// explicit setting disables delivery rather than falling through to Host.
func assignmentOrigin() string {
	raw := getenv("ASSIGNMENT_ORIGIN", "")
	if raw == "" {
		return accountOrigin()
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.ForceQuery {
		return ""
	}
	return "https://" + u.Host
}

type assignmentMessage struct {
	id                int64
	created           time.Time
	to, subject, body string
}

type assignmentSender func(context.Context, assignmentMessage) error

func (a *api) assignmentWorker(ctx context.Context) {
	send := a.assignmentDelivery(nil)
	if assignmentOrigin() == "" || send == nil {
		a.log.Warn("assignment mail queued: configure a trusted origin and a complete assignment transport")
		return
	}
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			work, err := a.sendNextAssignment(ctx, send)
			if err != nil {
				a.log.Error("assignment outbox unavailable")
			}
			if work && err == nil {
				timer.Reset(time.Second)
			} else {
				timer.Reset(5 * time.Second)
			}
		}
	}
}

// SKIP LOCKED permits several application replicas. A stable Message-ID also
// survives a crash between SMTP acceptance and committing the receipt. SMTP
// itself has no exactly-once guarantee after an ambiguous network failure.
func (a *api) sendNextAssignment(ctx context.Context, send assignmentSender) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var id, bid, cid, uid, aid int64
	var attempts int
	var digest []byte
	var expired bool
	var created time.Time
	err = tx.QueryRowContext(ctx, `select id,board_id,card_id,coalesce(user_id,0),coalesce(profile_id,0),recipient_hash,attempts,created_at,
        created_at < now()-interval '24 hours' from assignment_outbox where status='pending' and next_attempt<=now()
        order by next_attempt,id limit 1 for update skip locked`).Scan(&id, &bid, &cid, &uid, &aid, &digest, &attempts, &created, &expired)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	finish := func(status string) (bool, error) {
		// 30s, 1m, 2m, 4m, 8m, 16m; terminal state after 7 attempts.
		delay := 30 << min(max(attempts-1, 0), 6)
		_, e := tx.ExecContext(ctx, `update assignment_outbox set attempts=$2,status=$3,
            next_attempt=now()+make_interval(secs=>$4::int),finished_at=case when $3='pending' then null else now() end
            where id=$1`, id, attempts, status, delay)
		if e != nil {
			return false, e
		}
		if e = tx.Commit(); e != nil {
			return false, e
		}
		a.log.Info("assignment mail", "outbox_id", id, "status", status, "attempts", attempts)
		return true, nil
	}
	if expired {
		return finish("failed")
	}
	// Check current assignee, board, live scope, and address immediately
	// before sending. Never redirect a queued notice to an edited address.
	var code string
	err = tx.QueryRowContext(ctx, `select c.code from cards c join lists l on l.id=c.list_id
        where c.id=$1 and l.board_id=$2 and coalesce(c.assignee_user_id,0)=$3 and coalesce(c.assignee_agent_id,0)=$4`, cid, bid, uid, aid).Scan(&code)
	if errors.Is(err, sql.ErrNoRows) {
		return finish("cancelled")
	}
	if err != nil {
		return false, err
	}
	email, err := assignmentRecipient(ctx, tx, bid, uid, aid)
	if errors.Is(err, invalidRecipient) {
		return finish("cancelled")
	}
	if err != nil {
		return false, err
	}
	current := sha256.Sum256([]byte(email))
	if !bytes.Equal(current[:], digest) || !cardCodeFormat.MatchString(code) {
		return finish("cancelled")
	}
	origin := assignmentOrigin()
	if origin == "" {
		return false, errors.New("missing assignment origin")
	}
	subject := "TrelloLite: вам назначена задача " + code
	body := "Вам назначена задача " + code + ".\r\n\r\nОткрыть карточку: " + origin + "/?card=" + code + "\r\n\r\nДля просмотра нужен доступ к доске."
	attempts++
	msg := assignmentMessage{id: id, created: created, to: email, subject: subject, body: body}
	if err = send(ctx, msg); err != nil {
		if attempts >= 7 || errors.Is(err, errAssignmentRefused) {
			return finish("failed")
		}
		return finish("pending")
	}
	return finish("sent")
}

// Bound the transaction time. Use implicit TLS on 465 or require STARTTLS
// elsewhere; allow plaintext only for a loopback test/local relay.
func deliverAssignment(host, port string, auth smtp.Auth, from, to string, msg []byte) error {
	if !safeMailbox(from) || !safeMailbox(to) {
		return errors.New("invalid mailbox")
	}
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, port), 5*time.Second)
	if err != nil {
		return err
	}
	defer conn.Close()
	if err = conn.SetDeadline(time.Now().Add(12 * time.Second)); err != nil {
		return err
	}
	cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	if port == "465" {
		conn = tls.Client(conn, cfg)
	}
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		return err
	}
	defer c.Close()
	if port != "465" {
		if available, _ := c.Extension("STARTTLS"); available {
			if err = c.StartTLS(cfg); err != nil {
				return err
			}
		} else if host != "localhost" && !net.ParseIP(host).IsLoopback() {
			return errors.New("SMTP requires TLS")
		}
	}
	if !asciiAddress(to) || !asciiAddress(from) {
		if supported, _ := c.Extension("SMTPUTF8"); !supported {
			return errors.New("SMTPUTF8 unsupported")
		}
	}
	if auth != nil {
		if err = c.Auth(auth); err != nil {
			return err
		}
	}
	if err = c.Mail(from); err != nil {
		return err
	}
	if err = c.Rcpt(to); err != nil {
		return err
	}
	w, err := c.Data()
	if err != nil {
		return err
	}
	if _, err = io.Copy(w, bytes.NewReader(msg)); err != nil {
		return err
	}
	if err = w.Close(); err != nil {
		return err
	}
	_ = c.Quit() // A failed QUIT after a successful DATA must not cause a retry.
	return nil
}
