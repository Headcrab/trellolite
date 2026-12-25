package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// The attachment and card share a transaction with the retry receipt and the
// existing assignment/outbox writes. Nothing is staged on the server before Save.
func (a *api) createAttachedCard(w http.ResponseWriter, r *http.Request, s boardScope) {
	key := r.Header.Get("Idempotency-Key")
	if !agentKeyPattern.MatchString(key) || len(r.Header.Values("Idempotency-Key")) != 1 {
		writeError(w, 400, "invalid request key")
		return
	}
	if !a.allow(fmt.Sprint(s.user.ID), "attachment-user", 30, time.Minute) {
		writeError(w, 429, "too many uploads")
		return
	}
	f, status, msg := readAttachmentForm(w, r, true)
	if status != 0 {
		writeError(w, status, msg)
		return
	}
	var req createCardInput
	dec := json.NewDecoder(bytes.NewReader(f.cardJSON))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || strings.TrimSpace(req.Title) == "" {
		writeError(w, 400, "invalid card")
		return
	}
	due, valid := req.dueDate()
	if !valid {
		writeError(w, 400, "invalid due date")
		return
	}

	payloadDigest := sha256.Sum256(f.data)
	cardDigest := sha256.Sum256(f.cardJSON)
	h := sha256.New()
	h.Write(cardDigest[:])
	h.Write(payloadDigest[:])
	h.Write([]byte(f.name))
	digest := h.Sum(nil)
	ctx := humanActor(r.Context(), s.user)
	tx, err := a.store.db.BeginTx(ctx, nil)
	fail := func(err error) {
		a.log.Error("create card with attachment", "err", err)
		writeError(w, 500, "internal error")
	}
	if err != nil {
		fail(err)
		return
	}
	defer tx.Rollback()
	var boardID int64
	err = tx.QueryRowContext(ctx, `select b.id from lists l join boards b on b.id=l.board_id where l.id=$1 and b.id=$2
  for update of b for share of l`, s.id, s.boardID).Scan(&boardID)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 403, "forbidden")
		return
	}
	if err != nil {
		fail(err)
		return
	}
	allowed, err := canAccessBoard(ctx, tx, s.user.ID, boardID)
	if err != nil {
		fail(err)
		return
	}
	if !allowed {
		writeError(w, 403, "forbidden")
		return
	}

	inserted, err := tx.ExecContext(ctx, `insert into attached_card_requests(user_id,list_id,request_key,request_digest)
  values($1,$2,$3,$4) on conflict do nothing`, s.user.ID, s.id, key, digest)
	if err != nil {
		fail(err)
		return
	}
	n, err := inserted.RowsAffected()
	if err != nil {
		fail(err)
		return
	}
	if n == 0 {
		var original []byte
		err = tx.QueryRowContext(ctx, `select request_digest from attached_card_requests where user_id=$1 and list_id=$2 and request_key=$3`, s.user.ID, s.id, key).Scan(&original)
		if err != nil {
			fail(err)
			return
		}
		if !bytes.Equal(original, digest) {
			writeJSON(w, 409, map[string]string{"code": "request_conflict", "error": "request key already used"})
			return
		}
		// Do not disclose a record that may have moved or been deleted since creation.
		w.Header().Set("Idempotency-Replayed", "true")
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if req.ParentID != nil && *req.ParentID != 0 {
		var parent int64
		err = tx.QueryRowContext(ctx, "select id from cards where id=$1 and list_id=$2 for share", *req.ParentID, s.id).Scan(&parent)
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, 400, "parent must be in the same list")
			return
		}
		if err != nil {
			fail(err)
			return
		}
	}
	var size int64
	err = tx.QueryRowContext(ctx, `select coalesce(sum(f.size_bytes),0) from card_attachments f join cards c on c.id=f.card_id
  left join lists l on l.id=c.list_id where coalesce(l.board_id,c.archived_board_id)=$1
  and (f.draft_expires_at is null or f.draft_expires_at>now())`, boardID).Scan(&size)
	if err != nil {
		fail(err)
		return
	}
	if size+int64(len(f.data)) > attachmentBoardMax {
		writeError(w, 409, "attachment quota reached")
		return
	}
	c, err := createCardTx(ctx, tx, s.id, req.Title, req.Description, req.DescriptionIsMD, req.ParentID, boardID, req.assignmentInput, due, req.Priority.value)
	if err != nil {
		var inputErr *agentError
		if errors.As(err, &inputErr) {
			agentFailure(w, err)
			return
		}
		fail(err)
		return
	}
	_, err = tx.ExecContext(ctx, `insert into card_attachments(card_id,filename,media_type,size_bytes,payload) values($1,$2,$3,$4,$5)`,
		c.ID, f.name, f.kind, len(f.data), f.data)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		fail(err)
		return
	}
	writeJSON(w, 201, c)
	a.bus.Publish(Event{Type: "card.created", Entity: "card", BoardID: boardID, ListID: &c.ListID, Payload: c})
}
