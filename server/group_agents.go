package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"
)

type groupAgentOptions struct {
	Agents    []agentOption `json:"agents"`
	Available []agentOption `json:"available"`
}

type groupAgentChanges struct {
	Add    []int64 `json:"add"`
	Remove []int64 `json:"remove"`
}

func (delta groupAgentChanges) valid() bool {
	if len(delta.Add)+len(delta.Remove) > 50 {
		return false
	}
	seen := make(map[int64]bool)
	for _, ids := range [][]int64{delta.Add, delta.Remove} {
		for _, id := range ids {
			if id <= 0 || seen[id] {
				return false
			}
			seen[id] = true
		}
	}
	return true
}

func (a *api) handleGroupAgents(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	u, err := a.currentUser(r)
	if err != nil || len(r.Header.Values("Authorization")) > 0 {
		agentFailure(w, problem(401, "session_required", "Sign in as a group manager."))
		return
	}
	gid, err := parseID(r.PathValue("id"))
	if err != nil || gid <= 0 || r.URL.RawQuery != "" {
		agentFailure(w, badInput)
		return
	}
	write := r.Method == "PATCH"
	var delta groupAgentChanges
	if write {
		if !a.allow(agentNumber(u.ID), "group-agent-writes", 60, time.Minute) {
			agentFailure(w, tooMany)
			return
		}
		body, err := agentBody(w, r)
		if err != nil {
			agentFailure(w, err)
			return
		}
		if err = agentDecode(body, &delta); err != nil || !delta.valid() {
			agentFailure(w, badInput)
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	result, err := a.groupAgents(ctx, gid, u.ID, write, delta)
	if err != nil {
		agentFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (a *api) groupAgents(ctx context.Context, gid, uid int64, write bool, delta groupAgentChanges) (any, error) {
	opts := &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead}
	if write {
		opts = &sql.TxOptions{}
	}
	tx, err := a.store.db.BeginTx(ctx, opts)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	auth := `select 1 from user_groups ug join users u on u.id=ug.user_id
        where ug.group_id=$1 and ug.user_id=$2 and ug.role>=2 and u.is_active and u.email_verified`
	var allowed int
	if write {
		// Gate first, then serialize managers on the group and re-check the
		// actor's current membership before changing anything.
		if err = tx.QueryRowContext(ctx, auth, gid, uid).Scan(&allowed); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, forbidden
			}
			return nil, err
		}
		if err = tx.QueryRowContext(ctx, "select 1 from groups where id=$1 for no key update", gid).Scan(&allowed); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, forbidden
			}
			return nil, err
		}
		auth += " for share of ug,u"
	}
	if err = tx.QueryRowContext(ctx, auth, gid, uid).Scan(&allowed); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, forbidden
		}
		return nil, err
	}
	if !write {
		active, err := readGroupAgentOptions(ctx, tx, `select p.id,p.name from agent_profiles p
            join group_agent_profiles m on m.profile_id=p.id where m.group_id=$1 order by p.name,p.id`, gid)
		if err != nil {
			return nil, err
		}
		available, err := readGroupAgentOptions(ctx, tx, `select p.id,p.name from agent_profiles p where p.user_id=$2
            and not exists(select 1 from group_agent_profiles m where m.group_id=$1 and m.profile_id=p.id)
            order by p.name,p.id`, gid, uid)
		if err != nil {
			return nil, err
		}
		return groupAgentOptions{Agents: active, Available: available}, tx.Commit()
	}
	if len(delta.Add) > 0 {
		// Only a profile owner can consent to making their notification
		// identity available to this group. Never read or alter keys here.
		var owned int
		if err = tx.QueryRowContext(ctx, "select count(*) from (select id from agent_profiles where user_id=$1 and id=any($2::bigint[]) for share) owned_profiles", uid, delta.Add).Scan(&owned); err != nil {
			return nil, err
		}
		if owned != len(delta.Add) {
			return nil, problem(400, "invalid_profiles", "Select only your own agent profiles.")
		}
		if _, err = tx.ExecContext(ctx, `insert into group_agent_profiles(group_id,profile_id,profile_owner_id)
            select $1,p.id,p.user_id from agent_profiles p where p.user_id=$2 and p.id=any($3::bigint[])
            on conflict(group_id,profile_id) do nothing`, gid, uid, delta.Add); err != nil {
			return nil, err
		}
	}
	if len(delta.Remove) > 0 {
		if _, err = tx.ExecContext(ctx, "delete from group_agent_profiles where group_id=$1 and profile_id=any($2::bigint[])", gid, delta.Remove); err != nil {
			return nil, err
		}
	}
	return map[string]bool{"ok": true}, tx.Commit()
}

func readGroupAgentOptions(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]agentOption, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	options := []agentOption{}
	for rows.Next() {
		var p agentOption
		if err := rows.Scan(&p.ID, &p.Name); err != nil {
			return nil, err
		}
		options = append(options, p)
	}
	return options, rows.Err()
}
