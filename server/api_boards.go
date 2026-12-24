package main

import (
	"errors"
	"net/http"
	"strings"
	"time"
)

func (a *api) handleListBoards(w http.ResponseWriter, r *http.Request) {
	u, errU := a.currentUser(r)
	if errU != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	scope := r.URL.Query().Get("scope")
	if scope == "" {
		scope = "mine"
	}
	items, err := a.store.ListBoards(r.Context(), u.ID, scope)
	if err != nil {
		a.log.Error("list boards", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, items)
}

func (a *api) handleCreateBoard(w http.ResponseWriter, r *http.Request) {
	u, errU := a.currentUser(r)
	if errU != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	var req struct {
		Title     string `json:"title"`
		ProjectID int64  `json:"project_id"`
	}
	if err := readJSON(w, r, &req); err != nil || len(req.Title) == 0 {
		if err != nil {
			a.log.Error("decode create board", "err", err)
		}
		writeError(w, 400, "invalid payload")
		return
	}
	b, err := a.store.CreateBoard(r.Context(), u.ID, req.Title)
	if err != nil {
		a.log.Error("create board", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	if req.ProjectID != 0 {
		if ok, _ := a.store.CanAccessProject(r.Context(), req.ProjectID, u.ID); ok {
			_ = a.store.SetBoardProject(r.Context(), b.ID, req.ProjectID)
		}
	}
	writeJSON(w, 201, b)
}

func (a *api) handleGetBoard(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	b, err := a.store.GetBoard(r.Context(), id)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("get board", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, b)
}

func (a *api) handleUpdateBoard(w http.ResponseWriter, r *http.Request) {
	id, err := parseID(r.PathValue("id"))
	if err != nil {
		writeError(w, 400, "bad id")
		return
	}
	u, errU := a.currentUser(r)
	if errU != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	if own, e := a.store.IsBoardOwner(r.Context(), id, u.ID); e != nil || !own {
		writeError(w, 403, "forbidden")
		return
	}
	var req struct {
		Title *string `json:"title"`
		Color *string `json:"color"`
		iconPatch
	}
	if err := readJSON(w, r, &req); err != nil || req.iconPatch.validate() != nil {
		writeError(w, 400, "invalid payload")
		return
	}
	if req.Title != nil {
		title := strings.TrimSpace(*req.Title)
		if title == "" {
			writeError(w, 400, "title cannot be empty")
			return
		}
		req.Title = &title
	}
	if req.Title != nil || req.Color != nil || !req.iconPatch.empty() {
		res, err := a.store.db.ExecContext(r.Context(), `update boards set title=coalesce($1,title),color=coalesce($2,color),
			icon=coalesce($3,icon),icon_color=coalesce($4,icon_color) where id=$5 and created_by=$6`,
			req.Title, req.Color, req.Icon.value, req.IconColor.value, id, u.ID)
		if err != nil {
			a.log.Error("update board", "err", err)
			writeError(w, 500, "internal error")
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			writeError(w, 403, "forbidden")
			return
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	a.bus.Publish(Event{Type: "board.updated", Entity: "board", BoardID: id, Payload: map[string]any{"id": id}})
}

func (a *api) handleDeleteBoard(w http.ResponseWriter, r *http.Request) {
	id, err := parseID(r.PathValue("id"))
	if err != nil {
		writeError(w, 400, "bad id")
		return
	}
	u, errU := a.currentUser(r)
	if errU != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	if own, e := a.store.IsBoardOwner(r.Context(), id, u.ID); e != nil || !own {
		writeError(w, 403, "forbidden")
		return
	}
	if err := a.store.DeleteBoard(r.Context(), id); err != nil {
		if errors.Is(err, errBoardHasArchive) {
			writeError(w, 409, "restore archived cards before deleting the board")
			return
		}

		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("delete board", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (a *api) handleMoveBoard(w http.ResponseWriter, r *http.Request) {
	id, err := parseID(r.PathValue("id"))
	if err != nil {
		writeError(w, 400, "bad id")
		return
	}
	u, errU := a.currentUser(r)
	if errU != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	if own, e := a.store.IsBoardOwner(r.Context(), id, u.ID); e != nil || !own {
		writeError(w, 403, "forbidden")
		return
	}
	var req struct {
		NewIndex *int   `json:"new_index"`
		AnchorID *int64 `json:"anchor_id"`
		After    bool   `json:"after"`
	}
	if err := readJSON(w, r, &req); err != nil || (req.NewIndex == nil) == (req.AnchorID == nil) ||
		(req.AnchorID == nil && req.After) || (req.AnchorID != nil && (*req.AnchorID <= 0 || *req.AnchorID == id)) {
		writeError(w, 400, "invalid destination")
		return
	}
	var moveErr error
	if req.AnchorID != nil {
		moveErr = a.store.moveBoard(r.Context(), id, 0, u.ID, *req.AnchorID, req.After)
	} else {
		moveErr = a.store.MoveBoard(r.Context(), id, *req.NewIndex)
	}
	if err := moveErr; err != nil {
		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("move board", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	// A subscriber may not have access to the destination's neighbor.
	payload := map[string]any{"id": id}
	if req.NewIndex != nil {
		payload["new_index"] = *req.NewIndex
	}
	a.bus.Publish(Event{Type: "board.moved", Entity: "board", BoardID: id, Payload: payload})
}

// An authenticated sidebar subscription is independent of the selected board.
// Only board metadata changes reach it, and only if the current account can
// still access that board. The wire event deliberately contains no board data.
func (a *api) handleBoardCatalogEvents(w http.ResponseWriter, r *http.Request) {
	u, err := a.currentUser(r)
	if err != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	ch, cancel := a.bus.SubscribeCatalog()
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	rc := http.NewResponseController(w)
	send := func(msg string) bool {
		// The normal HTTP server has a 30s write deadline. Renew a bounded
		// per-write deadline so an otherwise healthy SSE stream can stay open.
		_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
		_, err := w.Write([]byte(msg))
		if err != nil || rc.Flush() != nil {
			return false
		}
		// Idle time is not write time. Clear the deadline until the next
		// heartbeat/event, then bound that write again.
		_ = rc.SetWriteDeadline(time.Time{})
		return true
	}
	if !send(": connected\n\n") {
		return
	}
	sessionValid := func() bool {
		current, err := a.currentUser(r)
		return err == nil && current.ID == u.ID
	}
	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
			if !sessionValid() || !send(": ping\n\n") {
				return
			}
		case bid, ok := <-ch:
			if !ok || !sessionValid() {
				return
			}
			if a.hasBoardAccess(r, u.ID, bid) && !send("data: boards.changed\n\n") {
				return
			}
		}
	}
}

func (a *api) handleBoardEvents(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	a.bus.ServeSSE(w, r, id, func() bool {
		u, err := a.currentUser(r)
		return err == nil && u.ID == s.user.ID && a.hasBoardAccess(r, u.ID, id)
	})
}

func (a *api) handleGetBoardFull(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	board, err := a.store.GetBoard(r.Context(), id)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			writeError(w, 404, "not found")
			return
		}
		a.log.Error("get board", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	lists, err := a.store.ListsByBoard(r.Context(), id)
	if err != nil {
		a.log.Error("lists by board", "err", err)
		writeError(w, 500, "internal error")
		return
	}
	out := map[string]any{"board": board, "lists": lists, "cards": map[int64][]Card{}}
	cardsMap := out["cards"].(map[int64][]Card)
	for _, l := range lists {
		cards, err := a.store.CardsByList(r.Context(), l.ID)
		if err != nil {
			a.log.Error("cards by list", "err", err)
			writeError(w, 500, "internal error")
			return
		}
		cardsMap[l.ID] = cards
	}
	writeJSON(w, 200, out)
}

// GET /api/boards/{id}/members
func (a *api) handleBoardMembers(w http.ResponseWriter, r *http.Request, s boardScope) {
	id := s.id
	users, e2 := a.store.BoardMembers(r.Context(), id)
	if e2 != nil {
		a.log.Error("board members", "err", e2)
		writeError(w, 500, "internal error")
		return
	}
	if len(users) == 0 {
		// ensure at least board requester can assign to self
		users = []User{s.user}
	}
	writeJSON(w, 200, users)
}
