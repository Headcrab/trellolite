package main

import "net/http"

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
	items, err := a.store.CommentsByCard(r.Context(), id)
	if err != nil {
		a.log.Error("comments by card", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, items)
}
