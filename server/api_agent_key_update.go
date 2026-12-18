package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
)

// Updating an active grant does not create, return, recover, or rotate a token.
// The owner opts into the exact new access; earlier copies keep the same access
// as the current token. Expired or revoked tokens are never revived.
func (a *api) updateAgentGrant(ctx context.Context, owner, id int64, body []byte) (any, error) {
	var req struct {
		Revision           int64   `json:"grant_revision"`
		AllBoards          *bool   `json:"all_boards"`
		BoardIDs           []int64 `json:"board_ids"`
		Write              *bool   `json:"write"`
		CreateBoards       *bool   `json:"create_boards"`
		AllowOwnerComments *bool   `json:"allow_owner_comments"`
		AllowCommentEdits  *bool   `json:"allow_comment_edits"`
		Expiry             string  `json:"expiry"`
		Days               *int    `json:"expires_days"`
	}
	if err := agentDecode(body, &req); err != nil {
		return nil, err
	}
	if req.Revision < 1 || req.AllBoards == nil || req.Write == nil || req.CreateBoards == nil || len(req.BoardIDs) > 100 {
		return nil, badInput
	}
	allBoards, write, createBoards := *req.AllBoards, *req.Write, *req.CreateBoards
	if (allBoards && len(req.BoardIDs) > 0) || (!write && (createBoards || (req.AllowOwnerComments != nil && *req.AllowOwnerComments) || (req.AllowCommentEdits != nil && *req.AllowCommentEdits))) ||
		(!allBoards && !createBoards && len(req.BoardIDs) == 0) {
		return nil, badInput
	}
	days := 0
	switch req.Expiry {
	case "keep", "never":
		if req.Days != nil {
			return nil, badInput
		}
	case "days":
		if req.Days == nil || *req.Days < 1 || *req.Days > 365 {
			return nil, badInput
		}
		days = *req.Days
	default:
		return nil, badInput
	}
	seen := make(map[int64]bool, len(req.BoardIDs))
	for _, board := range req.BoardIDs {
		if board <= 0 || seen[board] {
			return nil, badInput
		}
		seen[board] = true
	}

	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	// Same lock order as issuance and account revocation. Bearer writers and
	// key revocation take the same key lock; competing owner edits use CAS.
	var verified bool
	err = tx.QueryRowContext(ctx, "select email_verified from users where id=$1 and is_active for no key update", owner).Scan(&verified)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if !verified {
		return nil, forbidden
	}
	var revision int64
	err = tx.QueryRowContext(ctx, `select grant_revision from agent_keys where id=$1 and user_id=$2
		and revoked_at is null and (expires_at is null or expires_at>clock_timestamp()) for update`, id, owner).Scan(&revision)
	if err != nil {
		return nil, err
	}
	if revision != req.Revision {
		return nil, problem(409, "stale_grant", "The current grant changed. Refresh before saving.")
	}

	for _, board := range req.BoardIDs {
		ok, err := canAccessBoard(ctx, tx, owner, board)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, forbidden
		}
	}
	result, err := tx.ExecContext(ctx, `update agent_keys
		set all_boards=$3, can_write=$4, create_boards=$5, grant_revision=grant_revision+1,
			allow_comment_edits=$4 and coalesce($9::boolean,allow_comment_edits),
			allow_owner_comments=$4 and coalesce($8::boolean,allow_owner_comments),
			expires_at=case $6::text when 'never' then null
				when 'days' then clock_timestamp()+make_interval(days=>$7::int)
				else expires_at end
		where id=$1 and user_id=$2 and revoked_at is null and (expires_at is null or expires_at>clock_timestamp())`,
		id, owner, allBoards, write, createBoards, req.Expiry, days, req.AllowOwnerComments, req.AllowCommentEdits)
	if err != nil {
		return nil, err
	}
	if changed, err := result.RowsAffected(); err != nil || changed != 1 {
		if err != nil {
			return nil, err
		}
		return nil, missing
	}
	if _, err = tx.ExecContext(ctx, "delete from agent_boards where agent_id=$1", id); err != nil {
		return nil, err
	}
	for _, board := range req.BoardIDs {
		if _, err = tx.ExecContext(ctx, "insert into agent_boards(agent_id,board_id) values ($1,$2)", id, board); err != nil {
			return nil, err
		}
	}

	// Owner-management receipt: no credential, user email, name or board list
	// is logged. The slash namespace cannot occur in bearer idempotency keys.
	auditKey := sha256.Sum256([]byte("/owner-grant/" + agentNumber(revision)))
	auditRequest := sha256.Sum256(body)
	if _, err = tx.ExecContext(ctx, `insert into agent_actions(agent_id,key_hash,request_hash,action,board_id,resource_id)
		values($1,$2,$3,'key.grant_updated',0,$1)`, id, auditKey[:], auditRequest[:]); err != nil {
		return nil, err
	}
	k, err := scanAgent(tx.QueryRowContext(ctx, agentSelect+" where k.id=$1", id))
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return managementAgent(k), nil
}
