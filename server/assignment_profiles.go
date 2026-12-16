package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/mail"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgconn"
)

// Distinct DTOs: the email and key IDs are visible only in owner settings.
type agentOption struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}
type profileInput struct {
	Name   string  `json:"name"`
	Email  string  `json:"email"`
	KeyIDs []int64 `json:"key_ids"`
}
type agentProfile struct {
	ID int64 `json:"id"`
	profileInput
}

// A single plain mailbox; support existing users with UTF-8 local parts (no display names, groups, quoted addresses,
// whitespace, comments, IP literals or header delimiters).
func safeMailbox(s string) bool {
	if !utf8.ValidString(s) || len(s) > 254 || strings.ContainsAny(s, "()<>,:;\\\"[]") || strings.IndexFunc(s, func(r rune) bool { return r < 33 || r > 126 && !unicode.IsLetter(r) && !unicode.IsDigit(r) }) >= 0 {
		return false
	}
	local, host, ok := strings.Cut(s, "@")
	if !ok || len(local) > 64 || !strings.Contains(host, ".") {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if c > 126 || c != '-' && !unicode.IsLetter(c) && !unicode.IsDigit(c) {
				return false
			}
		}
	}
	parsed, err := mail.ParseAddress(s)
	return err == nil && parsed.Address == s && parsed.Name == ""
}

func asciiAddress(s string) bool {
	return strings.IndexFunc(s, func(r rune) bool { return r > 127 }) < 0
}

func boardAgents(ctx context.Context, db queryer, bid int64) ([]agentOption, error) {
	rows, err := db.QueryContext(ctx, "select id,name from board_agent_directory where board_id=$1 order by name,id", bid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []agentOption{}
	for rows.Next() {
		var p agentOption
		if err = rows.Scan(&p.ID, &p.Name); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (a *api) handleBoardAgents(w http.ResponseWriter, r *http.Request, s boardScope) {
	out, err := boardAgents(r.Context(), a.store.db, s.boardID)
	if err != nil {
		agentFailure(w, err)
		return
	}
	writeJSON(w, 200, out)
}

func (a *api) manageProfiles(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	u, err := a.currentUser(r)
	if err != nil || len(r.Header.Values("Authorization")) != 0 {
		agentFailure(w, problem(401, "session_required", "Sign in to manage assignments."))
		return
	}
	if !u.EmailVerified {
		agentFailure(w, forbidden)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	var out any
	status := 200
	if r.Method == "GET" {
		out, err = a.listProfiles(ctx, u.ID)
	} else {
		if !a.allow(agentNumber(u.ID), "profile-writes", 30, time.Minute) {
			agentFailure(w, tooMany)
			return
		}
		body, e := agentBody(w, r)
		if e != nil {
			agentFailure(w, e)
			return
		}
		if r.URL.Path == "/api/me/assignment-import" {
			out, err = a.importAssignments(ctx, u.ID, body)
		} else {
			var id int64
			if r.Method == "PATCH" {
				id, err = parseID(r.PathValue("id"))
				if err != nil || id <= 0 {
					agentFailure(w, badInput)
					return
				}
			} else {
				status = 201
			}
			out, err = a.saveProfile(ctx, u.ID, id, body)
		}
	}
	if err != nil {
		agentFailure(w, err)
		return
	}
	writeJSON(w, status, out)
}

func (a *api) listProfiles(ctx context.Context, owner int64) ([]agentProfile, error) {
	rows, err := a.store.db.QueryContext(ctx, `select p.id,p.name,p.email,
        coalesce((select json_agg(k.id order by k.id) from agent_keys k where k.profile_id=p.id
            and k.user_id=p.user_id and k.revoked_at is null and (k.expires_at is null or k.expires_at>now())),'[]')
        from agent_profiles p where p.user_id=$1 order by p.id`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []agentProfile{}
	for rows.Next() {
		var p agentProfile
		var keys []byte
		if err = rows.Scan(&p.ID, &p.Name, &p.Email, &keys); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(keys, &p.KeyIDs); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (a *api) saveProfile(ctx context.Context, owner, id int64, body []byte) (agentProfile, error) {
	p := agentProfile{ID: id}
	if err := agentDecode(body, &p.profileInput); err != nil {
		return agentProfile{}, err
	}
	p.Name = strings.TrimSpace(p.Name)
	if !agentText(p.Name, 80) || strings.Contains(p.Name, "@") || strings.IndexFunc(p.Name, unicode.IsControl) >= 0 ||
		!safeMailbox(p.Email) || !asciiAddress(p.Email) || p.KeyIDs == nil || len(p.KeyIDs) > 30 {
		return agentProfile{}, badInput
	}
	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		return agentProfile{}, err
	}
	defer tx.Rollback()
	// Serialize edits within the account; updating a profile never reassigns
	// another profile's keys, changes board grants or sends mail by itself.
	var ownerID int64
	if err = tx.QueryRowContext(ctx, "select id from users where id=$1 and is_active and email_verified for update", owner).Scan(&ownerID); err != nil {
		return agentProfile{}, err
	}
	if id == 0 {
		err = tx.QueryRowContext(ctx, "insert into agent_profiles(user_id,name,email) values($1,$2,$3) returning id", owner, p.Name, p.Email).Scan(&p.ID)
	} else {
		err = tx.QueryRowContext(ctx, "update agent_profiles set name=$2,email=$3 where user_id=$1 and id=$4 returning id", owner, p.Name, p.Email, id).Scan(&p.ID)
	}
	if err != nil {
		var dbErr *pgconn.PgError
		if errors.As(err, &dbErr) && dbErr.Code == "23505" {
			return agentProfile{}, problem(409, "duplicate_profile", "This profile name or email is already in use.")
		}
		return agentProfile{}, err
	}
	if _, err = tx.ExecContext(ctx, "update agent_keys set profile_id=null where user_id=$1 and profile_id=$2", owner, p.ID); err != nil {
		return agentProfile{}, err
	}
	if len(p.KeyIDs) > 0 {
		res, err := tx.ExecContext(ctx, `update agent_keys set profile_id=$1 where user_id=$2 and profile_id is null
            and revoked_at is null and (expires_at is null or expires_at>now()) and id=any($3::bigint[])`, p.ID, owner, p.KeyIDs)
		if err != nil {
			return agentProfile{}, err
		}
		if n, _ := res.RowsAffected(); n != int64(len(p.KeyIDs)) {
			return agentProfile{}, problem(400, "invalid_keys", "Select distinct, active, unlinked keys from this account.")
		}
	}
	return p, tx.Commit()
}
