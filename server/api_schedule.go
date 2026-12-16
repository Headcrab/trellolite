package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"
)

// The planned start is a civil day. Existing deadlines are instants and must
// not be reset to UTC midnight or rounded during calendar rendering.
func (a *api) handleSchedule(w http.ResponseWriter, r *http.Request, s boardScope) {
	var req struct {
		BoardID int64   `json:"board_id"`
		Start   *string `json:"start_date"`
		Due     *string `json:"due_at"`
		TZ      string  `json:"tz"`
	}
	if err := readJSON(w, r, &req); err != nil || req.Start == nil || req.Due == nil {
		writeError(w, 400, "start_date and due_at required")
		return
	}
	if req.BoardID != 0 && req.BoardID != s.boardID {
		writeError(w, 409, "board changed")
		return
	}
	loc, err := reportZone(req.TZ)
	if err != nil {
		writeError(w, 400, "invalid timezone")
		return
	}
	var start, due *time.Time
	if *req.Start != "" {
		d, e := time.Parse(time.DateOnly, *req.Start)
		if e != nil || d.Year() < 1 {
			writeError(w, 400, "invalid start date")
			return
		}
		start = &d
	}
	if *req.Due != "" {
		t, e := time.Parse(time.RFC3339, *req.Due)
		if e != nil || t.UTC().Year() < 1 || t.UTC().Year() > 9999 || t.In(loc).Year() < 1 || t.In(loc).Year() > 9999 {
			writeError(w, 400, "invalid due date")
			return
		}
		if start != nil && t.In(loc).Format(time.DateOnly) < *req.Start {
			writeError(w, 400, "due date precedes start")
			return
		}
		due = &t
	}
	err = a.store.saveSchedule(r.Context(), s, start, due)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 409, "card changed")
		return
	}
	if err != nil {
		a.log.Error("save schedule", "err", err)
		writeError(w, 500, "could not save schedule")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
	a.bus.Publish(Event{Type: "card.updated", Entity: "card", BoardID: s.boardID, Payload: map[string]any{"id": s.id}})
}

func (s *Store) saveSchedule(ctx context.Context, scope boardScope, start, due *time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Lock the destination as well: a list may move together with its cards.
	var id int64
	err = tx.QueryRowContext(ctx, `select c.id from cards c join lists l on c.list_id=l.id
       where c.id=$1 and l.board_id=$2 for update of c for share of l`, scope.id, scope.boardID).Scan(&id)
	if err != nil {
		return err
	}
	ok, err := canAccessBoard(ctx, tx, scope.user.ID, scope.boardID)
	if err != nil {
		return err
	}
	if !ok {
		return sql.ErrNoRows
	}
	if _, err = tx.ExecContext(ctx, "update cards set start_date=$1,due_at=$2 where id=$3", start, due, id); err != nil {
		return err
	}
	return tx.Commit()
}
