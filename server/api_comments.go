package main

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
)

func (a *api) handleAddComment(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	var req struct {
		Body string `json:"body"`
	}
	if err := readJSON(w, r, &req); err != nil || len(req.Body) == 0 {
		writeError(w, 400, "invalid payload")
		return
	}
	uid := s.user.ID
	c, err := a.store.AddComment(r.Context(), id, req.Body, &uid)
	if err != nil {
		a.log.Error("add comment", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 201, c)
	if bid, lid, e := a.store.BoardAndListByCard(r.Context(), id); e == nil {
		a.bus.Publish(Event{Type: "comment.created", Entity: "comment", BoardID: bid, ListID: &lid, Payload: c})
	}
}

func (a *api) handleCommentsByCard(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	items, err := a.store.CommentsByCard(r.Context(), id, s.user.ID)
	if err != nil {
		a.log.Error("comments by card", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, items)
}

func (a *api) handleEditComment(w http.ResponseWriter, r *http.Request, s boardScope) {
	id, err := parseID(r.PathValue("commentID"))
	if err != nil || id <= 0 {
		writeError(w, 400, "bad comment id")
		return
	}
	var req struct {
		Body string `json:"body"`
	}
	if err := readJSON(w, r, &req); err != nil || strings.TrimSpace(req.Body) == "" || strings.ContainsRune(req.Body, 0) {
		writeError(w, 400, "invalid payload")
		return
	}
	edited, err := a.store.EditComment(r.Context(), s.id, s.user.ID, id, s.boardID, req.Body)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 403, "forbidden")
		return
	}
	if err != nil {
		a.log.Error("edit comment", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	change := map[string]any{"id": id, "card_id": s.id, "body": req.Body, "edited_at": edited}
	writeJSON(w, 200, change)
	a.bus.Publish(Event{Type: "comment.updated", Entity: "comment", BoardID: s.boardID, ListID: &s.listID, Payload: change})
}
