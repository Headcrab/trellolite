package main

import "net/http"

type boardResource int

const (
	boardResourceID boardResource = iota
	listResourceID
	cardResourceID
	commentResourceID
)

// boardScope is resolved on the server. Client-supplied target IDs require a
// separate authorization check before moving anything out of this scope.
type boardScope struct {
	user                User
	id, boardID, listID int64
}

type boardAction func(http.ResponseWriter, *http.Request, boardScope)

// withBoardAccess covers board contents. Board configuration and deletion
// still use the stricter owner-only checks in their existing handlers.
func (a *api) withBoardAccess(kind boardResource, next boardAction) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, err := a.currentUser(r)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		id, err := parseID(r.PathValue("id"))
		if err != nil || id <= 0 {
			writeError(w, http.StatusBadRequest, "bad id")
			return
		}
		s := boardScope{id: id, user: *u}
		switch kind {
		case boardResourceID:
			s.boardID = id
		case listResourceID:
			s.listID = id
			s.boardID, err = a.store.BoardIDByList(r.Context(), id)
		case cardResourceID:
			s.boardID, s.listID, err = a.store.BoardAndListByCard(r.Context(), id)
		default:
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		if err != nil || !a.hasBoardAccess(r, u.ID, s.boardID) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		next(w, r, s)
	}
}

func (a *api) hasBoardAccess(r *http.Request, userID, boardID int64) bool {
	ok, err := a.store.CanAccessBoard(r.Context(), userID, boardID)
	if err != nil {
		a.log.Error("board access check", "err", err)
	}
	return err == nil && ok
}
