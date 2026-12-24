package main

import (
	"errors"
	"net/http"
)

func (a *api) handleListsByBoard(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	items, err := a.store.ListsByBoard(r.Context(), id)
	if err != nil {
		a.log.Error("lists by board", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, items)
}

func (a *api) handleCreateList(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	var req struct {
		Title string `json:"title"`
	}
	if err := readJSON(w, r, &req); err != nil || len(req.Title) == 0 {
		if err != nil {
			a.log.Error("decode create list", "err", err)
		}
		writeError(w, 400, "invalid payload")
		return
	}
	l, err := a.store.CreateList(r.Context(), id, req.Title)
	if err != nil {
		a.log.Error("create list", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 201, l)
	a.bus.Publish(Event{Type: "list.created", Entity: "list", BoardID: l.BoardID, ListID: &l.ID, Payload: l})
}

func (a *api) handleUpdateList(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	var req struct {
		Title *string `json:"title"`
		Pos   *int64  `json:"pos"`
		Color *string `json:"color"`
		iconPatch
	}
	if err := readJSON(w, r, &req); err != nil || req.iconPatch.validate() != nil {
		writeError(w, 400, "invalid payload")
		return
	}
	if req.Title != nil || req.Pos != nil || req.Color != nil || !req.iconPatch.empty() {
		res, err := a.store.db.ExecContext(r.Context(), `update lists set title=coalesce($1,title),pos=coalesce($2,pos),
			color=coalesce($3,color),icon=coalesce($4,icon),icon_color=coalesce($5,icon_color)
			where id=$6 and board_id=$7`, req.Title, req.Pos, req.Color, req.Icon.value, req.IconColor.value, id, s.boardID)
		if err != nil {
			a.log.Error("update list", "err", err)
			writeError(w, 500, "internal error")
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			writeError(w, 404, "not found")
			return
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	if bid, e := a.store.BoardIDByList(r.Context(), id); e == nil {
		aID := id
		a.bus.Publish(Event{Type: "list.updated", Entity: "list", BoardID: bid, ListID: &aID, Payload: map[string]any{"id": id}})
	}
}

func (a *api) handleDeleteList(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	if err := a.store.DeleteList(r.Context(), id); err != nil {
		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("delete list", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	a.bus.Publish(Event{Type: "list.deleted", Entity: "list", BoardID: s.boardID, ListID: &id, Payload: map[string]any{"id": id}})
}

func (a *api) handleMoveList(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	var req struct {
		NewIndex      int   `json:"new_index"`
		TargetBoardID int64 `json:"target_board_id"`
	}
	if err := readJSON(w, r, &req); err != nil {
		writeError(w, 400, "invalid payload")
		return
	}
	srcBid := s.boardID
	if req.TargetBoardID != 0 && req.TargetBoardID != srcBid && !a.hasBoardAccess(r, s.user.ID, req.TargetBoardID) {
		writeError(w, 403, "forbidden")
		return
	}
	appliedIndex, err := a.store.moveList(humanActor(r.Context(), s.user), id, srcBid, req.TargetBoardID, req.NewIndex)
	if err != nil {
		if errors.Is(err, ineligibleAssignee) || errors.Is(err, conflict) {
			agentFailure(w, err)
			return
		}
		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("move list", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	if dstBid, e := a.store.BoardIDByList(r.Context(), id); e == nil {
		a.bus.Publish(Event{Type: "list.moved", Entity: "list", BoardID: dstBid, ListID: &id, Payload: map[string]any{"id": id, "new_index": appliedIndex}})
		if srcBid != 0 && srcBid != dstBid {
			a.bus.Publish(Event{Type: "list.deleted", Entity: "list", BoardID: srcBid, ListID: &id, Payload: map[string]any{"id": id}})
		}
	}
}
