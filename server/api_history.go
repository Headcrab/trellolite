package main

import (
	"context"
	"database/sql"
	"encoding/csv"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type historyEntry struct {
	ID         int64     `json:"id"`
	Kind       string    `json:"kind"`
	OccurredAt time.Time `json:"occurred_at"`
	FromBoard  *int64    `json:"from_board_id,omitempty"`
	ToBoard    *int64    `json:"to_board_id,omitempty"`
	FromList   *int64    `json:"from_list_id,omitempty"`
	ToList     *int64    `json:"to_list_id,omitempty"`
	FromTitle  string    `json:"from_list_title,omitempty"`
	ToTitle    string    `json:"to_list_title,omitempty"`
	FromPos    *int64    `json:"from_pos,omitempty"`
	ToPos      *int64    `json:"to_pos,omitempty"`
	ActorKind  string    `json:"actor_kind"`
	ActorName  string    `json:"actor_name,omitempty"`
}

type historyAccess struct {
	cache map[int64]bool
}

type rawHistory struct {
	historyEntry
	CardID, BoardID int64
}

func scanHistory(rows *sql.Rows) (rawHistory, error) {
	var h rawHistory
	err := rows.Scan(&h.ID, &h.CardID, &h.BoardID, &h.Kind, &h.OccurredAt, &h.FromBoard, &h.ToBoard, &h.FromList, &h.ToList,
		&h.FromTitle, &h.ToTitle, &h.FromPos, &h.ToPos, &h.ActorKind, &h.ActorName)
	return h, err
}

const historySQL = `select e.id,e.card_id,e.board_id,e.kind,e.occurred_at,
    coalesce(e.from_board_id,case when e.kind='move' then e.board_id end),coalesce(e.to_board_id,e.board_id),
    e.from_list_id,e.to_list_id,coalesce(e.from_list_title,''),coalesce(e.to_list_title,''),
    e.from_pos,e.to_pos,e.actor_kind,coalesce(e.actor_name,'') from card_list_events e`

func (h *historyAccess) redact(e *rawHistory) bool {
	if !h.cache[e.BoardID] {
		return false
	}
	if e.FromBoard != nil {
		if !h.cache[*e.FromBoard] {
			e.FromBoard = nil
			e.FromList = nil
			e.FromTitle = ""
			e.FromPos = nil
		}
	}
	if e.ToBoard != nil {
		if !h.cache[*e.ToBoard] {
			e.ToBoard = nil
			e.ToList = nil
			e.ToTitle = ""
			e.ToPos = nil
		}
	}
	return true
}

// Construct ACL map before opening the event cursor; PostgreSQL's transaction
// connection cannot run another query while a row set is still in flight.
func historyACL(ctx context.Context, tx *sql.Tx, uid int64) (*historyAccess, error) {
	boards, err := listBoards(ctx, tx, uid, "all")
	if err != nil {
		return nil, err
	}
	out := &historyAccess{map[int64]bool{}}
	for _, b := range boards {
		out.cache[b.ID] = true
	}
	return out, nil
}

func (a *api) handleCardHistory(w http.ResponseWriter, r *http.Request, s boardScope) {
	var before int64
	if raw := r.URL.Query().Get("before"); raw != "" {
		n, err := parseID(raw)
		if err != nil || n <= 0 {
			writeError(w, 400, "invalid history cursor")
			return
		}
		before = n
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tx, err := a.archiveTx(ctx, s, false)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer tx.Rollback()
	var id int64
	err = tx.QueryRowContext(ctx, `select c.id from cards c left join lists l on l.id=c.list_id
        where c.id=$1 and coalesce(c.archived_board_id,l.board_id)=$2`, s.id, s.boardID).Scan(&id)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	h, err := historyACL(ctx, tx, s.user.ID)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	page, err := readHistoryPage(ctx, tx, h, s.id, before)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		a.archiveError(w, err)
		return
	}
	writeJSON(w, 200, page)
}

type historyPage struct {
	Events           []historyEntry `json:"events"`
	HistorySince     time.Time      `json:"history_since"`
	AttributionSince time.Time      `json:"attribution_since"`
	HasMore          bool           `json:"has_more"`
	Next             *int64         `json:"next_before,omitempty"`
}

func readHistoryPage(ctx context.Context, tx *sql.Tx, h *historyAccess, id, before int64) (historyPage, error) {
	var historySince, attributionSince time.Time
	err := tx.QueryRowContext(ctx, "select history_since,attribution_since from analytics_epoch where singleton").Scan(&historySince, &attributionSince)
	if err != nil {
		return historyPage{}, err
	}
	bids := make([]int64, 0, len(h.cache))
	for b := range h.cache {
		bids = append(bids, b)
	}
	rows, err := tx.QueryContext(ctx, historySQL+" where e.card_id=$1 and ($2::bigint=0 or e.id<$2) and e.board_id=any($3::bigint[]) order by e.id desc limit 101", id, before, bids)
	if err != nil {
		return historyPage{}, err
	}
	entries := []historyEntry{}
	for rows.Next() {
		x, e := scanHistory(rows)
		if e != nil {
			err = e
			break
		}
		if h.redact(&x) {
			entries = append(entries, x.historyEntry)
		}
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	if err != nil {
		return historyPage{}, err
	}
	hasMore := len(entries) > 100
	var next *int64
	if hasMore {
		entries = entries[:100]
		next = &entries[len(entries)-1].ID
	}
	return historyPage{Events: entries, HistorySince: historySince, AttributionSince: attributionSince, HasMore: hasMore, Next: next}, nil
}

func csvCell(s string) string {
	t := strings.TrimLeftFunc(s, func(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' })
	head, _ := utf8.DecodeRuneInString(t)
	if strings.ContainsRune("=+-@＝＋－＠", head) || strings.HasPrefix(s, "\t") || strings.HasPrefix(s, "\r") || strings.HasPrefix(s, "\n") {
		return "'" + s
	}
	return s
}

func optID(n *int64) string {
	if n == nil {
		return ""
	}
	return strconv.FormatInt(*n, 10)
}
func optTime(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339Nano)
}

func (a *api) handleArchiveExport(w http.ResponseWriter, r *http.Request, s boardScope) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	tx, err := a.archiveTx(ctx, s, false)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer tx.Rollback()
	h, err := historyACL(ctx, tx, s.user.ID)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	cards, err := fetchArchived(ctx, tx, s.boardID, false)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	bids := make([]int64, 0, len(h.cache))
	for b := range h.cache {
		bids = append(bids, b)
	}
	rows, err := tx.QueryContext(ctx, historySQL+`
        join cards c on c.id=e.card_id where c.archived_board_id=$1 and e.board_id=any($2::bigint[])
        order by e.card_id,e.id`, s.boardID, bids)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer rows.Close()
	lookup := map[int64]archivedCard{}
	seen := map[int64]bool{}
	for _, c := range cards {
		lookup[c.ID] = c
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename=trellolite-archive-"+agentNumber(s.boardID)+".csv")
	_, _ = w.Write([]byte("\uFEFF"))
	out := csv.NewWriter(w)
	_ = out.Write([]string{"card_id", "title", "previous_column", "archived_at_utc", "archived_by", "parent_card_id", "assignee", "planned_start", "due_at_utc",
		"event_id", "event_kind", "event_at_utc", "actor_kind", "actor", "from_board_id", "from_column_id", "from_column", "from_position", "to_board_id", "to_column_id", "to_column", "to_position", "code", "requested_at_utc", "assignee_id", "assignee_agent_id"})
	row := func(c archivedCard, ev *historyEntry) {
		r := []string{agentNumber(c.ID), csvCell(c.Title), csvCell(c.ListTitle), optTime(&c.ArchivedAt), csvCell(c.ArchivedBy), optID(c.ParentID), csvCell(c.Assignee), c.StartDate, optTime(c.DueAt)}
		if ev == nil {
			r = append(r, make([]string, 13)...)
		} else {
			r = append(r, agentNumber(ev.ID), ev.Kind, optTime(&ev.OccurredAt), ev.ActorKind, csvCell(ev.ActorName),
				optID(ev.FromBoard), optID(ev.FromList), csvCell(ev.FromTitle), optID(ev.FromPos),
				optID(ev.ToBoard), optID(ev.ToList), csvCell(ev.ToTitle), optID(ev.ToPos))
		}
		_ = out.Write(append(r, c.Code, optTime(c.RequestedAt), optID(c.AssigneeID), optID(c.AssigneeAgentID)))
	}
	for rows.Next() {
		e, err := scanHistory(rows)
		if err != nil {
			return
		}
		if h.redact(&e) {
			c := lookup[e.CardID]
			row(c, &e.historyEntry)
			seen[e.CardID] = true
		}
	}
	if rows.Err() != nil {
		return
	}
	rows.Close()
	for _, c := range cards {
		if !seen[c.ID] {
			row(c, nil)
		}
	}
	out.Flush()
}
