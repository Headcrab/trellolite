package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"time"
)

type archivedCard struct {
	reportCard
	ListTitle       string    `json:"list_title"`
	ArchivedAt      time.Time `json:"archived_at"`
	ArchivedBy      string    `json:"archived_by,omitempty"`
	Description     string    `json:"description"`
	DescriptionIsMD bool      `json:"description_is_md"`
}

var errRestoreList = errors.New("original column no longer available; select another column")

func (a *api) archiveRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/boards/{id}/archive", a.withBoardAccess(boardResourceID, a.handleArchiveView))
	mux.HandleFunc("GET /api/boards/{id}/archive/export", a.withBoardAccess(boardResourceID, a.handleArchiveExport))
	mux.HandleFunc("POST /api/boards/{id}/archive/bulk", a.withBoardAccess(boardResourceID, a.handleBulkArchive))
	mux.HandleFunc("POST /api/cards/{id}/archive", a.withBoardAccess(cardResourceID, a.handleArchiveCard))
	mux.HandleFunc("POST /api/cards/{id}/restore", a.withArchiveRead(a.handleRestoreCard))
	mux.HandleFunc("GET /api/cards/{id}/archive/comments", a.withArchiveRead(a.handleArchiveComments))
	mux.HandleFunc("GET /api/cards/{id}/history", a.withArchiveRead(a.handleCardHistory))
}

// Only explicitly listed routes opt into detached cards. All original card
// routes, including agent writes and bearer reads, still require an active list.
func (a *api) withArchiveRead(next boardAction) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		u, err := a.currentUser(r)
		if err != nil {
			writeError(w, 401, "unauthorized")
			return
		}
		id, err := parseID(r.PathValue("id"))
		if err != nil || id <= 0 {
			writeError(w, 400, "bad id")
			return
		}
		var bid, lid int64
		err = a.store.db.QueryRowContext(r.Context(), `select coalesce(c.archived_board_id,l.board_id),coalesce(c.list_id,0)
            from cards c left join lists l on l.id=c.list_id where c.id=$1`, id).Scan(&bid, &lid)
		if err != nil || !a.hasBoardAccess(r, u.ID, bid) {
			writeError(w, 403, "forbidden")
			return
		}
		next(w, r, boardScope{id: id, boardID: bid, listID: lid, user: *u})
	}
}

func fetchArchived(ctx context.Context, db queryer, bid int64, full bool) ([]archivedCard, error) {
	rows, err := db.QueryContext(ctx, `select c.code,c.id,c.title,c.archived_list_id,c.archived_list_title,c.archived_parent_id,c.archived_at,
        coalesce(c.archived_by,''),c.description,c.description_is_md,c.assignee_user_id,coalesce(u.name,ap.name,''),c.assignee_agent_id,c.requested_at,
        c.due_at,coalesce(to_char(c.start_date,'YYYY-MM-DD'),''),c.created_at,c.pos,coalesce(c.color,''),c.icon,c.icon_color,c.priority,c.is_completed,c.completed_at
        from cards c left join users u on u.id=c.assignee_user_id
        left join agent_profiles ap on ap.id=c.assignee_agent_id
        where c.archived_board_id=$1 order by c.archived_at desc,c.archive_root_id,c.pos,c.id`, bid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []archivedCard{}
	for rows.Next() {
		var c archivedCard
		if err = rows.Scan(&c.Code, &c.ID, &c.Title, &c.ListID, &c.ListTitle, &c.ParentID, &c.ArchivedAt, &c.ArchivedBy, &c.Description, &c.DescriptionIsMD, &c.AssigneeID, &c.Assignee, &c.AssigneeAgentID, &c.RequestedAt, &c.DueAt, &c.StartDate, &c.CreatedAt, &c.Pos, &c.Color, &c.Icon, &c.IconColor, &c.Priority, &c.IsCompleted, &c.CompletedAt); err != nil {
			return nil, err
		}
		if !full {
			c.Description = ""
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (a *api) archiveTx(ctx context.Context, scope boardScope, write bool) (*sql.Tx, error) {
	opts := &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead}
	if write {
		opts = nil
	}
	tx, err := a.store.db.BeginTx(ctx, opts)
	if err != nil {
		return nil, err
	}
	if write {
		var id int64
		err = tx.QueryRowContext(ctx, "select id from boards where id=$1 for update", scope.boardID).Scan(&id)
	}
	if err == nil {
		var ok bool
		ok, err = canAccessBoard(ctx, tx, scope.user.ID, scope.boardID)
		if err == nil && !ok {
			err = forbidden
		}
	}
	if err == nil && write {
		err = setHistoryActor(ctx, tx, historyActor{"human", scope.user.Name, scope.user.ID, 0})
	}
	if err == nil && write {
		_, err = tx.ExecContext(ctx, "select set_config('trellolite.archiving','yes',true)")
	}
	if err != nil {
		tx.Rollback()
		return nil, err
	}
	return tx, nil
}

func (a *api) archiveError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errRestoreList):
		writeError(w, 409, err.Error())
	case errors.Is(err, sql.ErrNoRows):
		writeError(w, 409, "board or card changed; refresh")
	default:
		agentFailure(w, err)
	}
}

func (a *api) handleArchiveView(w http.ResponseWriter, r *http.Request, s boardScope) {
	w.Header().Set("Cache-Control", "no-store")
	ctx := r.Context()
	tx, err := a.archiveTx(ctx, s, false)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer tx.Rollback()
	b, err := getBoard(ctx, tx, s.boardID)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	lists, err := listsByBoard(ctx, tx, s.boardID)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	if lists == nil {
		lists = []List{}
	}
	cards, err := fetchArchived(ctx, tx, s.boardID, true)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		a.archiveError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"board": b, "lists": lists, "cards": cards})
}

func (a *api) handleArchiveCard(w http.ResponseWriter, r *http.Request, s boardScope) {
	var req struct {
		BoardID int64 `json:"board_id"`
	}
	if err := readJSON(w, r, &req); err != nil || req.BoardID <= 0 {
		writeError(w, 400, "board_id required")
		return
	}
	if req.BoardID != s.boardID {
		writeError(w, 409, "card changed board")
		return
	}
	ctx := r.Context()
	tx, err := a.archiveTx(ctx, s, true)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer tx.Rollback()
	count, lid, err := archiveTree(ctx, tx, s.boardID, s.id, 0, actorName(s.user))
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		a.archiveError(w, err)
		return
	}
	a.archiveEvent(s, "card.archived", count, lid)
	writeJSON(w, 200, map[string]any{"ok": true, "count": count, "board_id": s.boardID, "list_id": lid})
}

func archiveTree(ctx context.Context, tx *sql.Tx, bid, root, expectedList int64, name string) (int64, int64, error) {
	var lid int64
	var title string
	err := tx.QueryRowContext(ctx, `select l.id,l.title from cards c join lists l on l.id=c.list_id
        where c.id=$1 and l.board_id=$2 and ($3::bigint=0 or l.id=$3) for update of c for share of l`, root, bid, expectedList).Scan(&lid, &title)
	if err != nil {
		return 0, 0, err
	}
	if expectedList == 0 {
		// Serialize concurrent child creation below descendants, not only
		// immediate children of the requested root.
		if _, err = tx.ExecContext(ctx, "select id from cards where list_id=$1 order by id for update", lid); err != nil {
			return 0, 0, err
		}
	}
	// Detach the entire tree from the active list and break FK cascades to
	// any remaining active parent. Keep group identities for reconstruction.
	res, err := tx.ExecContext(ctx, `with recursive sub(id) as (
           select $1::bigint union select c.id from cards c join sub s on c.parent_card_id=s.id where c.list_id=$2
        ), revoke as (delete from card_shares cs using sub where cs.card_id=sub.id),
           cancel_mail as (update assignment_outbox set status='cancelled',finished_at=now()
               where card_id in (select id from sub) and status='pending')
        update cards set archived_at=statement_timestamp(),archived_board_id=$3,archived_list_id=$2,
          archived_list_title=$4,archived_parent_id=parent_card_id,archive_root_id=$1,archived_by=$5,
          list_id=null,parent_card_id=null
        where id in (select id from sub) and list_id=$2`, root, lid, bid, title, name)
	if err != nil {
		return 0, 0, err
	}
	n, err := res.RowsAffected()
	return n, lid, err
}

func (a *api) handleRestoreCard(w http.ResponseWriter, r *http.Request, s boardScope) {
	var req struct {
		BoardID      int64 `json:"board_id"`
		TargetListID int64 `json:"target_list_id"`
	}
	if err := readJSON(w, r, &req); err != nil || req.BoardID <= 0 || req.TargetListID < 0 {
		writeError(w, 400, "invalid restore request")
		return
	}
	if req.BoardID != s.boardID {
		writeError(w, 409, "card changed board")
		return
	}
	ctx := r.Context()
	tx, err := a.archiveTx(ctx, s, true)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer tx.Rollback()
	count, lid, err := restoreTree(ctx, tx, s.boardID, s.id, req.TargetListID)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		a.archiveError(w, err)
		return
	}
	a.archiveEvent(s, "card.restored", count, lid)
	writeJSON(w, 200, map[string]any{"ok": true, "count": count, "board_id": s.boardID, "list_id": lid})
}

func restoreTree(ctx context.Context, tx *sql.Tx, bid, id, target int64) (int64, int64, error) {
	var root, previous int64
	err := tx.QueryRowContext(ctx, "select archive_root_id,archived_list_id from cards where id=$1 and archived_board_id=$2 for update", id, bid).Scan(&root, &previous)
	if err != nil {
		return 0, 0, err
	}
	lid := target
	if lid == 0 {
		lid = previous
	}
	var checked int64
	err = tx.QueryRowContext(ctx, "select id from lists where id=$1 and board_id=$2 for share", lid, bid).Scan(&checked)
	if errors.Is(err, sql.ErrNoRows) {
		err = errRestoreList
	}
	if err != nil {
		return 0, 0, err
	}
	res, err := tx.ExecContext(ctx, `with grp as (
        select id,archived_parent_id from cards where archived_board_id=$1 and archive_root_id=$2
      ) update cards c set list_id=$3,
        parent_card_id=case when exists(select 1 from grp p where p.id=g.archived_parent_id)
            or exists(select 1 from cards p where p.id=g.archived_parent_id and p.list_id=$3) then g.archived_parent_id else null end,
        archived_at=null,archived_board_id=null,archived_list_id=null,archived_list_title=null,
        archived_parent_id=null,archive_root_id=null,archived_by=null
      from grp g where c.id=g.id`, bid, root, lid)
	var count int64
	if err == nil {
		count, err = res.RowsAffected()
	}
	return count, lid, err
}

func (a *api) archiveEvent(s boardScope, kind string, n, lid int64) {
	a.bus.Publish(Event{Type: kind, Entity: "card", BoardID: s.boardID, ListID: &lid, Payload: map[string]int64{"id": s.id, "count": n}})
	// Existing board clients also understand card.updated and refetch.
	a.bus.Publish(Event{Type: "card.updated", Entity: "card", BoardID: s.boardID, Payload: map[string]int64{"id": s.id}})
}

func bulkCandidates(ctx context.Context, tx *sql.Tx, bid, lid, actor int64, days int) ([]int64, int64, string, error) {
	var id int64
	if err := tx.QueryRowContext(ctx, "select id from lists where id=$1 and board_id=$2", lid, bid).Scan(&id); err != nil {
		return nil, 0, "", err
	}
	rows, err := tx.QueryContext(ctx, `with recursive roots as (

        select c.id,entered.id as entry from cards c
        cross join lateral (
           select e.id,e.occurred_at from card_list_events e where e.card_id=c.id and e.board_id=$2 and e.to_list_id=$1
             and e.kind in ('create','move','import','restore') order by e.id desc limit 1
        ) entered
        where c.list_id=$1 and c.parent_card_id is null and entered.occurred_at<=now()-make_interval(hours=>24*$3::int)
    ), family(root,id,entry) as (
        select id,id,entry from roots union
        select f.root,c.id,f.entry from family f join cards c on c.parent_card_id=f.id and c.list_id=$1
    )
    select root,id,entry from family order by root,id`, lid, bid, days)
	if err != nil {
		return nil, 0, "", err
	}
	defer rows.Close()
	digest := sha256.New()
	fmt.Fprintf(digest, "%d/%d/%d/%d:", bid, lid, actor, days)
	roots := []int64{}
	var count, last int64
	for rows.Next() {
		var root, card, entry int64
		if err = rows.Scan(&root, &card, &entry); err != nil {
			return nil, 0, "", err
		}
		if root != last {
			roots = append(roots, root)
			last = root
		}
		count++
		fmt.Fprintf(digest, "%d=%d@%d;", root, card, entry)
	}
	return roots, count, hex.EncodeToString(digest.Sum(nil)), rows.Err()
}

func (a *api) handleBulkArchive(w http.ResponseWriter, r *http.Request, s boardScope) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		DoneID  int64  `json:"done_list_id"`
		Days    int    `json:"days"`
		Preview bool   `json:"preview"`
		Token   string `json:"confirm_token"`
	}
	if err := readJSON(w, r, &req); err != nil || req.DoneID <= 0 || req.Days < 1 || req.Days > 3650 {
		writeError(w, 400, "valid completion column and age from 1 to 3650 days required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	tx, err := a.archiveTx(ctx, s, !req.Preview)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer tx.Rollback()
	if !req.Preview {
		var locked int64
		err = tx.QueryRowContext(ctx, "select id from lists where id=$1 and board_id=$2 for share", req.DoneID, s.boardID).Scan(&locked)
		if err != nil {
			a.archiveError(w, err)
			return
		}
		// Freeze existing rows and parent relationships before re-evaluating
		// the age-filtered selection. New top-level cards cannot be old enough.
		if _, err = tx.ExecContext(ctx, "select id from cards where list_id=$1 order by id for update", req.DoneID); err != nil {
			a.archiveError(w, err)
			return
		}
	}
	roots, count, token, err := bulkCandidates(ctx, tx, s.boardID, req.DoneID, s.user.ID, req.Days)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	if req.Preview {
		writeJSON(w, 200, map[string]any{"preview": true, "count": count, "confirm_token": token})
		return
	}
	if req.Token != token {
		writeError(w, 409, "selection changed; preview again")
		return
	}
	var applied int64
	for _, root := range roots {
		n, _, e := archiveTree(ctx, tx, s.boardID, root, req.DoneID, actorName(s.user))
		if e != nil {
			a.archiveError(w, e)
			return
		}
		applied += n
	}
	if applied != count {
		writeError(w, 409, "selection changed; preview again")
		return
	}
	if err = tx.Commit(); err != nil {
		a.archiveError(w, err)
		return
	}
	if applied > 0 {
		s.id = 0
		a.archiveEvent(s, "card.archived", applied, req.DoneID)
	}
	writeJSON(w, 200, map[string]any{"ok": true, "count": applied})
}

func (a *api) handleArchiveComments(w http.ResponseWriter, r *http.Request, s boardScope) {
	ctx := r.Context()
	tx, err := a.archiveTx(ctx, s, false)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer tx.Rollback()
	out, err := readArchivedComments(ctx, tx, s.id, s.boardID)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		a.archiveError(w, err)
		return
	}
	writeJSON(w, 200, out)
}

func readArchivedComments(ctx context.Context, tx *sql.Tx, id, bid int64) ([]Comment, error) {
	rows, err := tx.QueryContext(ctx, `select `+commentBaseSQL+`coalesce(m.author_label,u.name,'')`+commentAuthorshipSQL+`,false as can_edit
      from cards c join comments m on m.card_id=c.id left join users u on u.id=m.user_id
      where c.id=$1 and c.archived_board_id=$2 order by m.id`, id, bid)
	if err != nil {
		return nil, err
	}
	out := []Comment{}
	for rows.Next() {
		var c Comment
		if c, err = scanComment(rows); err != nil {
			break
		}
		out = append(out, c)
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	return out, err
}
