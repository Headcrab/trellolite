package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strings"
)

var cardCodeFormat = regexp.MustCompile(`^[A-Za-z0-9]{1,4}-[1-9][0-9]{0,18}$`)

type cardRef struct {
	ID       int64  `json:"id"`
	Code     string `json:"code"`
	BoardID  int64  `json:"board_id"`
	ListID   int64  `json:"list_id"`
	Archived bool   `json:"archived"`
}

// Both paths use a repeatable-read snapshot for location and current access.
// Codes are not public shares. Do not disclose whether a private code exists.
func resolveCardRef(ctx context.Context, tx *sql.Tx, code string, uid, agentID int64) (cardRef, error) {
	var ref cardRef
	if !cardCodeFormat.MatchString(code) {
		return ref, badInput
	}
	err := tx.QueryRowContext(ctx, `select c.id,c.code,coalesce(c.archived_board_id,l.board_id),
        coalesce(c.list_id,0),c.archived_at is not null
        from cards c left join lists l on l.id=c.list_id where c.code=$1`, strings.ToUpper(code)).
		Scan(&ref.ID, &ref.Code, &ref.BoardID, &ref.ListID, &ref.Archived)
	if err != nil {
		return cardRef{}, err
	}
	if agentID != 0 {
		if ref.Archived {
			return cardRef{}, missing
		}
		var granted bool
		if err = tx.QueryRowContext(ctx, "select exists(select 1 from agent_boards where agent_id=$1 and board_id=$2)", agentID, ref.BoardID).Scan(&granted); err != nil {
			return cardRef{}, err
		}
		if !granted {
			return cardRef{}, missing
		}
	}
	ok, err := canAccessBoard(ctx, tx, uid, ref.BoardID)
	if err != nil {
		return cardRef{}, err
	}
	if !ok {
		return cardRef{}, missing
	}
	return ref, nil
}

func (a *api) handleCardRef(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	u, err := a.currentUser(r)
	if err != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	ctx := r.Context()
	tx, err := a.store.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		writeError(w, 500, "could not resolve card")
		return
	}
	defer tx.Rollback()
	ref, err := resolveCardRef(ctx, tx, r.PathValue("code"), u.ID, 0)
	switch {
	case errors.Is(err, sql.ErrNoRows), errors.Is(err, missing):
		writeError(w, 404, "card not found")
	case errors.Is(err, badInput):
		writeError(w, 400, "invalid card code")
	case err != nil || tx.Commit() != nil:
		writeError(w, 500, "could not resolve card")
	default:
		writeJSON(w, 200, ref)
	}
}
