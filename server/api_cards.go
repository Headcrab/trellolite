package main

import (
	"database/sql"
	"errors"
	"net/http"
	"time"
)

func (a *api) handleCardsByList(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	items, err := a.store.CardsByList(r.Context(), id)
	if err != nil {
		a.log.Error("cards by list", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, items)
}

func (a *api) handleCreateCard(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	var req struct {
		Title           string `json:"title"`
		Description     string `json:"description"`
		DescriptionIsMD bool   `json:"description_is_md"`
		ParentID        *int64 `json:"parent_id"`
		DueAt           string `json:"due_at"`
		assignmentInput
	}
	if err := readJSON(w, r, &req); err != nil || len(req.Title) == 0 {
		if err != nil {
			a.log.Error("decode create card", "err", err)
		}
		writeError(w, 400, "invalid payload")
		return
	}
	if req.ParentID != nil && *req.ParentID != 0 {
		_, parentList, err := a.store.BoardAndListByCard(r.Context(), *req.ParentID)
		if err != nil || parentList != id {
			writeError(w, 400, "parent must be in the same list")
			return
		}
	}
	var due *time.Time
	if req.DueAt != "" {
		stamp, err := time.Parse(time.RFC3339, req.DueAt)
		if err != nil || stamp.UTC().Year() < 1 || stamp.UTC().Year() > 9999 {
			writeError(w, 400, "invalid due date")
			return
		}
		due = &stamp
	}
	c, err := a.store.createCard(humanActor(r.Context(), s.user), id, req.Title, req.Description, req.DescriptionIsMD, req.ParentID, s.boardID, req.assignmentInput, due)
	if err != nil {
		var inputErr *agentError
		if errors.As(err, &inputErr) {
			agentFailure(w, err)
			return
		}
		a.log.Error("create card", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 201, c)
	if bid, e := a.store.BoardIDByList(r.Context(), c.ListID); e == nil {
		a.bus.Publish(Event{Type: "card.created", Entity: "card", BoardID: bid, ListID: &c.ListID, Payload: c})
	}
}

func (a *api) handleUpdateCard(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	var due *sql.NullTime
	var req struct {
		Title           *string `json:"title"`
		Description     *string `json:"description"`
		Pos             *int64  `json:"pos"`
		DueAt           *string `json:"due_at"`
		Color           *string `json:"color"`
		DescriptionIsMD *bool   `json:"description_is_md"`
		assignmentInput
		ParentID *int64 `json:"parent_id"`
	}
	if err := readJSON(w, r, &req); err != nil {
		writeError(w, 400, "invalid payload")
		return
	}
	// Omitted preserves the deadline, an explicitly empty input clears it.
	if req.DueAt != nil {
		due = &sql.NullTime{}
		if *req.DueAt != "" {
			stamp, err := time.Parse(time.RFC3339, *req.DueAt)
			if err != nil || stamp.UTC().Year() < 1 || stamp.UTC().Year() > 9999 {
				writeError(w, 400, "invalid due date")
				return
			}
			due.Time, due.Valid = stamp, true
		}
	}
	if _, err := req.parse(); err != nil {
		agentFailure(w, err)
		return
	}
	// The legacy parent move is a separate transaction. Check any requested
	// destination before moving a subtree, then recheck when writing.
	if req.ParentID != nil && *req.ParentID != 0 && (idValue(req.AssigneeID) > 0 || idValue(req.AgentID) > 0) {
		if _, err := assignmentRecipient(r.Context(), a.store.db, s.boardID, idValue(req.AssigneeID), idValue(req.AgentID)); err != nil {
			agentFailure(w, err)
			return
		}
	}

	// A parent can move a subtree between lists, but never between boards.
	if req.ParentID != nil && *req.ParentID != 0 {
		parentBoard, parentList, err := a.store.BoardAndListByCard(r.Context(), *req.ParentID)
		if err != nil || parentBoard != s.boardID || *req.ParentID == id {
			writeError(w, 400, "invalid parent")
			return
		}
		var cycle bool
		q := `with recursive sub(id) as (select id from cards where parent_card_id=$1 union select c.id from cards c join sub s on c.parent_card_id=s.id) select exists(select 1 from sub where id=$2)`
		if err := a.store.db.QueryRowContext(r.Context(), q, id, *req.ParentID).Scan(&cycle); err != nil {
			writeError(w, 500, "internal error")
			return
		}
		if cycle {
			writeError(w, 400, "cannot set parent to descendant")
			return
		}
		if s.listID != parentList {
			if err := a.store.MoveCard(humanActor(r.Context(), s.user), id, parentList, 1<<30); err != nil {
				writeError(w, 500, "internal error")
				return
			}
		}
	}

	if err := a.store.UpdateCard(humanActor(r.Context(), s.user), id, req.Title, req.Description, req.Pos, due, req.DescriptionIsMD, s.boardID, req.assignmentInput, req.ParentID); err != nil {
		var inputErr *agentError
		if errors.As(err, &inputErr) {
			agentFailure(w, err)
			return
		}
		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("update card", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	if req.Color != nil {
		if _, err := a.store.db.ExecContext(r.Context(), `update cards set color=$1 where id=$2 and list_id is not null`, *req.Color, id); err != nil {
			a.log.Error("update card color", "err", err)
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	if bid, _, e := a.store.BoardAndListByCard(r.Context(), id); e == nil {
		if req.AssigneeID != nil || req.AgentID != nil {
			a.bus.Publish(Event{Type: "card.assignee_changed", Entity: "card", BoardID: bid, Payload: map[string]any{"id": id, "assignee_id": req.AssigneeID, "assignee_agent_id": req.AgentID}})
		} else {
			a.bus.Publish(Event{Type: "card.updated", Entity: "card", BoardID: bid, Payload: map[string]any{"id": id}})
		}
	}
}

func (a *api) handleDeleteCard(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	res, err := a.store.db.ExecContext(r.Context(), `delete from cards where id=$1 and list_id is not null`, id)
	if err != nil {
		a.log.Error("delete card", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeError(w, 404, "not found")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	a.bus.Publish(Event{Type: "card.deleted", Entity: "card", BoardID: s.boardID, Payload: map[string]any{"id": id}})
}

func (a *api) handleMoveCard(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	var req struct {
		TargetListID int64 `json:"target_list_id"`
		NewIndex     int   `json:"new_index"`
	}
	if err := readJSON(w, r, &req); err != nil {
		writeError(w, 400, "invalid payload")
		return
	}
	dst, err := a.store.BoardIDByList(r.Context(), req.TargetListID)
	if err != nil || (dst != s.boardID && !a.hasBoardAccess(r, s.user.ID, dst)) {
		writeError(w, 403, "forbidden")
		return
	}
	if err := a.store.MoveCard(humanActor(r.Context(), s.user), id, req.TargetListID, req.NewIndex); err != nil {
		if errors.Is(err, ineligibleAssignee) {
			agentFailure(w, err)
			return
		}
		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("move card", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	if bid, _, e := a.store.BoardAndListByCard(r.Context(), id); e == nil {
		a.bus.Publish(Event{Type: "card.moved", Entity: "card", BoardID: bid, Payload: map[string]any{"id": id, "target_list_id": req.TargetListID, "new_index": req.NewIndex}})
	}
}

// handleCreateOrGetShare creates or returns existing share token for a card the user can access.
// Response: { token: string, url: string }
func (a *api) handleCreateOrGetShare(w http.ResponseWriter, r *http.Request, s boardScope) {
	cardID := s.id
	token, err := a.store.GetOrCreateCardShare(r.Context(), cardID)
	if err != nil {
		a.log.Error("create share token", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	// derive base URL
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	// honor X-Forwarded-Proto if present (behind proxy)
	if xf := r.Header.Get("X-Forwarded-Proto"); xf == "https" || xf == "http" {
		scheme = xf
	}
	url := scheme + "://" + r.Host + "/share/" + token
	writeJSON(w, 200, map[string]any{"token": token, "url": url})
}

// handlePublicSharePage serves the public share HTML page. No auth required.
func (a *api) handlePublicSharePage(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "./web/share.html")
}

// handlePublicShareData returns public JSON for a shared card by token. No auth required.
func (a *api) handlePublicShareData(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	if token == "" {
		writeError(w, 400, "bad token")
		return
	}
	c, err := a.store.CardByShareToken(r.Context(), token)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("share fetch", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	// Include comments for this card in the public payload
	comments, err2 := a.store.CommentsByCard(r.Context(), c.ID)
	if err2 != nil {
		// Log but don't fail the whole request
		a.log.Error("share comments fetch", "err", err2)
		comments = nil
	}
	writeJSON(w, 200, map[string]any{
		"card":     c,
		"comments": comments,
	})
}
