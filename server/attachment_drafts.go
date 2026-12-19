package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

const attachmentDraftTTL = 30 * time.Minute

func (a *api) attachmentDraftWorker(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		child, cancel := context.WithTimeout(ctx, 10*time.Second)
		_, err := a.store.expireAttachmentDrafts(child)
		cancel()
		if err != nil && ctx.Err() == nil {
			a.log.Error("expire attachment drafts", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (s *Store) expireAttachmentDrafts(ctx context.Context) (int64, error) {
	result, err := s.db.ExecContext(ctx, `delete from card_attachments where draft_expires_at <= now()`)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

func (a *api) attachmentDiscard(w http.ResponseWriter, r *http.Request, s boardScope) {
	id, err := parseID(r.PathValue("fileID"))
	if err != nil || id <= 0 {
		writeError(w, 400, "invalid attachment")
		return
	}
	ctx := r.Context()
	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		writeError(w, 500, "cleanup failed")
		return
	}
	defer tx.Rollback()
	if _, err = a.lockAttachmentCard(ctx, tx, s); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, 403, "forbidden")
		} else {
			writeError(w, 500, "cleanup failed")
		}
		return
	}
	_, err = tx.ExecContext(ctx, `delete from card_attachments where id=$1 and card_id=$2 and draft_user_id=$3 and draft_expires_at is not null`,
		id, s.id, s.user.ID)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		writeError(w, 500, "cleanup failed")
		return
	}
	// Idempotent and deliberately does not disclose another user's draft.
	w.WriteHeader(http.StatusNoContent)
}

func validAttachmentCaption(body string) bool {
	if body == "" || !utf8.ValidString(body) || strings.ContainsRune(body, 0) {
		return false
	}
	units := 0
	for _, r := range body {
		units += utf16.RuneLen(r)
		if units > 4096 {
			return false
		}
	}
	return true
}

func (a *api) attachmentCommit(w http.ResponseWriter, r *http.Request, s boardScope) {
	id, err := parseID(r.PathValue("fileID"))
	if err != nil || id <= 0 {
		writeError(w, 400, "invalid attachment")
		return
	}
	var req struct {
		Body string `json:"body"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	if err = readJSON(w, r, &req); err != nil {
		writeError(w, 400, "invalid comment")
		return
	}
	body := strings.TrimSpace(req.Body)
	if !validAttachmentCaption(body) {
		writeError(w, 400, "invalid comment")
		return
	}

	ctx := r.Context()
	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		writeError(w, 500, "upload failed")
		return
	}
	defer tx.Rollback()
	listID, err := a.lockAttachmentCard(ctx, tx, s)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 403, "forbidden")
		return
	}
	if err != nil {
		writeError(w, 500, "upload failed")
		return
	}
	var commentID *int64
	var active bool
	err = tx.QueryRowContext(ctx, `select comment_id,coalesce(draft_expires_at>now(),false)
  from card_attachments where id=$1 and card_id=$2 and draft_user_id=$3 for update`, id, s.id, s.user.ID).Scan(&commentID, &active)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 404, "draft not found")
		return
	}
	if err != nil {
		writeError(w, 500, "upload failed")
		return
	}
	if commentID != nil {
		// A lost HTTP response can be retried without posting twice.
		writeJSON(w, 200, map[string]int64{"comment_id": *commentID})
		return
	}
	if !active {
		writeError(w, 404, "draft not found")
		return
	}
	cm, err := addComment(ctx, tx, s.id, body, &s.user.ID)
	if err == nil {
		_, err = tx.ExecContext(ctx, `update card_attachments set comment_id=$2,draft_expires_at=null where id=$1`, id, cm.ID)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		a.log.Error("commit comment attachment", "err", err)
		writeError(w, 500, "upload failed")
		return
	}
	writeJSON(w, 201, map[string]int64{"comment_id": cm.ID})
	a.bus.Publish(Event{Type: "comment.created", Entity: "comment", BoardID: s.boardID, ListID: &listID, Payload: cm})
}
