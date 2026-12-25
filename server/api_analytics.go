package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // The production image may not include system zoneinfo.
)

type reportCard struct {
	Code            string     `json:"code"`
	ID              int64      `json:"id"`
	ListID          int64      `json:"list_id"`
	ParentID        *int64     `json:"parent_id,omitempty"`
	Title           string     `json:"title"`
	Color           string     `json:"color,omitempty"`
	Icon            string     `json:"icon,omitempty"`
	IconColor       string     `json:"icon_color,omitempty"`
	Priority        int        `json:"priority"`
	Pos             int64      `json:"pos"`
	CreatedAt       time.Time  `json:"created_at"`
	AssigneeID      *int64     `json:"assignee_id,omitempty"`
	Assignee        string     `json:"assignee,omitempty"`
	AssigneeAgentID *int64     `json:"assignee_agent_id,omitempty"`
	RequestedAt     *time.Time `json:"requested_at,omitempty"`
	StartDate       string     `json:"start_date,omitempty"`
	IsCompleted     bool       `json:"is_completed"`
	CompletedAt     *time.Time `json:"completed_at,omitempty"`
	DueAt           *time.Time `json:"due_at,omitempty"`
	EnteredAt       *time.Time `json:"entered_at,omitempty"`
}

type reportCounts struct {
	Created   int  `json:"created"`
	Completed *int `json:"completed"`
	Reopened  *int `json:"reopened"`
	Moves     *int `json:"moves"`
}

type reportDay struct {
	Date string `json:"date"`
	reportCounts
}

type reportBoard struct {
	Board
	Summary       reportCounts `json:"summary"`
	ArchivedCount int          `json:"archived_count"`
}

type boardReport struct {
	Board          *Board        `json:"board,omitempty"`
	Boards         []reportBoard `json:"boards,omitzero"`
	boardIDs       []int64
	byBoard        map[int64]*reportBoard
	Lists          []List       `json:"lists"`
	Cards          []reportCard `json:"cards"`
	From           string       `json:"from"`
	To             string       `json:"to"`
	TZ             string       `json:"tz"`
	Now            time.Time    `json:"now"`
	HistorySince   time.Time    `json:"history_since"`
	PartialHistory bool         `json:"partial_history"`
	DoneIDs        []int64      `json:"done_list_ids"`
	Summary        reportCounts `json:"summary"`
	Daily          []reportDay  `json:"daily"`
	ArchivedCount  int          `json:"archived_count"`
	CreatedIDs     []int64      `json:"created_ids"`
	CompletedIDs   []int64      `json:"completed_ids"`
	ReopenedIDs    []int64      `json:"reopened_ids"`
}

type reportWindow struct {
	from, to  time.Time // Calendar labels in UTC, not local instants.
	loc       *time.Location
	selected  map[int64]bool
	overrides map[int64]int64 // nil disables all automatic suggestions.
}

func reportZone(name string) (*time.Location, error) {
	if name == "Local" || len(name) > 128 {
		return nil, errors.New("invalid timezone")
	}
	return time.LoadLocation(name) // Empty defaults to UTC, never the server's zone.
}

func parseWindow(q url.Values) (reportWindow, error) {
	var p reportWindow
	var err error
	p.from, err = time.Parse(time.DateOnly, q.Get("from"))
	if err != nil || p.from.Year() < 1 {
		return p, errors.New("invalid from date")
	}
	p.to, err = time.Parse(time.DateOnly, q.Get("to"))
	if err != nil || p.from.After(p.to) || p.to.After(p.from.AddDate(0, 0, 365)) {
		return p, errors.New("choose a period of 1 to 366 days")
	}
	p.loc, err = reportZone(q.Get("tz"))
	if err != nil {
		return p, errors.New("invalid timezone")
	}
	ids := q["done_list_id"]
	if len(ids) > 200 {
		return p, errors.New("too many completion columns")
	}
	p.selected = map[int64]bool{}
	for _, v := range ids {
		id, err := strconv.ParseInt(v, 10, 64)
		if err != nil || id <= 0 {
			return p, errors.New("invalid completion column")
		}
		p.selected[id] = true
	}
	return p, nil
}

func (a *api) handleAnalytics(w http.ResponseWriter, r *http.Request, s boardScope) {
	a.writeReport(w, r, s, false)
}

func (a *api) handleWorkspaceAnalytics(w http.ResponseWriter, r *http.Request) {
	u, err := a.currentUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	a.writeReport(w, r, boardScope{user: *u}, true)
}

func (a *api) writeReport(w http.ResponseWriter, r *http.Request, s boardScope, all bool) {
	w.Header().Set("Cache-Control", "private, no-store")
	q := r.URL.Query()
	p, err := parseWindow(q)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if all && q.Get("auto_done") == "1" {
		if p.overrides, err = reportDonePreferences(q["done_for"]); err != nil {
			writeError(w, 400, err.Error())
			return
		}
	}
	out, err := a.store.boardReport(ctx, s, p, all)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 403, "forbidden")
		return
	}
	if err != nil {
		a.log.Error("board report", "err", err)
		writeError(w, 500, "could not build report")
		return
	}
	writeJSON(w, 200, out)
}

func reportDonePreferences(raw []string) (map[int64]int64, error) {
	out := make(map[int64]int64, len(raw))
	for _, v := range raw {
		board, list, _ := strings.Cut(v, ":")
		id, err := strconv.ParseInt(board, 10, 64)
		listID, listErr := strconv.ParseInt(list, 10, 64)
		if err != nil || listErr != nil || id <= 0 || listID < 0 {
			return nil, errors.New("invalid completion preference")
		}
		out[id] = listID
	}
	return out, nil
}

func (s *Store) boardReport(ctx context.Context, scope boardScope, p reportWindow, all bool) (*boardReport, error) {
	// Read current cards, selected columns and movements from a single snapshot.
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	// Resolve membership inside the same snapshot as tasks and events. Neither
	// the sidebar's filters nor caller-supplied IDs define report visibility.
	var boards []Board
	if all {
		boards, err = listBoards(ctx, tx, scope.user.ID, "all")
		if err != nil {
			return nil, err
		}
	} else {
		ok, err := canAccessBoard(ctx, tx, scope.user.ID, scope.boardID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, sql.ErrNoRows
		}
		b, err := getBoard(ctx, tx, scope.boardID)
		if err != nil {
			return nil, err
		}
		boards = []Board{b}
	}
	rep, err := buildBoardReport(ctx, tx, boards, p, all)
	if err != nil {
		return nil, err
	}
	return rep, tx.Commit()
}

// Callers resolve their permitted boards in this same read snapshot. Neither
// preference IDs nor other input can add a board to the report.
func buildBoardReport(ctx context.Context, tx *sql.Tx, boards []Board, p reportWindow, all bool) (*boardReport, error) {
	rep := &boardReport{
		From: p.from.Format(time.DateOnly), To: p.to.Format(time.DateOnly), TZ: p.loc.String(),
		Cards: []reportCard{}, Lists: []List{}, DoneIDs: []int64{}, CreatedIDs: []int64{}, CompletedIDs: []int64{}, ReopenedIDs: []int64{},
		byBoard: make(map[int64]*reportBoard),
	}
	if all {
		rep.Boards = make([]reportBoard, len(boards))
	} else {
		rep.Board = &boards[0]
	}
	for i, b := range boards {
		rep.boardIDs = append(rep.boardIDs, b.ID)
		var rb *reportBoard
		if all {
			rb = &rep.Boards[i]
		} else {
			rb = new(reportBoard)
		}
		rb.Board = b
		rep.byBoard[b.ID] = rb
	}
	if err := tx.QueryRowContext(ctx, "select now(),history_since from analytics_epoch where singleton").Scan(&rep.Now, &rep.HistorySince); err != nil {
		return nil, err
	}
	if err := rep.readLists(ctx, tx); err != nil {
		return nil, err
	}
	done, configured := rep.completionColumns(p)
	// Compare local calendar labels, not elapsed hours. A day can span 23 or
	// 25 hours; even a local midnight may not exist during a DST change.
	since := rep.HistorySince.In(p.loc)
	marker := since.Format(time.DateOnly)
	rep.PartialHistory = rep.From < marker || (rep.From == marker && since.Format("15:04:05.999999999") != "00:00:00")
	counts := func(last string, hasDone bool) reportCounts {
		var c reportCounts
		if last >= marker {
			c.Moves = new(int)
			if hasDone {
				c.Completed = new(int)
				c.Reopened = new(int)
			}
		}
		return c
	}
	rep.Summary = counts(rep.To, len(done) > 0)
	for id, b := range rep.byBoard {
		b.Summary = counts(rep.To, configured[id])
	}
	for d := p.from; !d.After(p.to); d = d.AddDate(0, 0, 1) {
		date := d.Format(time.DateOnly)
		rep.Daily = append(rep.Daily, reportDay{Date: date, reportCounts: counts(date, len(done) > 0)})
	}
	if err := rep.readCards(ctx, tx, p); err != nil {
		return nil, err
	}
	if err := rep.readArchivedCounts(ctx, tx, p); err != nil {
		return nil, err
	}
	if rep.Summary.Moves != nil {
		if err := rep.readChanges(ctx, tx, p, done); err != nil {
			return nil, err
		}
	}
	return rep, nil
}

func (rep *boardReport) readLists(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `select id, board_id, title, coalesce(color,''),icon,icon_color, pos, created_at
        from lists where board_id=any($1::bigint[]) order by board_id,pos,id`, rep.boardIDs)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var l List
		if err := rows.Scan(&l.ID, &l.BoardID, &l.Title, &l.Color, &l.Icon, &l.IconColor, &l.Pos, &l.CreatedAt); err != nil {
			return err
		}
		rep.Lists = append(rep.Lists, l)
	}
	return rows.Err()
}

// Map a completion column to its *own* board. A column imported from
// another visible board must not reclassify events on its old board.
func (rep *boardReport) completionColumns(p reportWindow) (map[int64]int64, map[int64]bool) {
	done := make(map[int64]int64)
	configured := make(map[int64]bool)
	suggested := make(map[int64][]int64)
	for _, l := range rep.Lists {
		pref, saved := p.overrides[l.BoardID]
		if p.selected[l.ID] || pref == l.ID {
			done[l.ID] = l.BoardID
			configured[l.BoardID] = true
		}
		if p.overrides != nil && !(saved && pref == 0) {
			switch strings.ToLower(strings.TrimSpace(l.Title)) {
			case "done", "completed", "готово", "выполнена", "выполнено":
				suggested[l.BoardID] = append(suggested[l.BoardID], l.ID)
			}
		}
	}
	for id, ids := range suggested {
		if len(ids) == 1 && !configured[id] {
			done[ids[0]] = id
			configured[id] = true
		}
	}
	for _, l := range rep.Lists {
		if done[l.ID] != 0 {
			rep.DoneIDs = append(rep.DoneIDs, l.ID)
		}
	}
	return done, configured
}

// Day indexes use the local date of each instant. The arithmetic is on
// midnight UTC *labels*, including across offset transitions.
func (p reportWindow) day(t time.Time) int {
	y, m, d := t.In(p.loc).Date()
	return int(time.Date(y, m, d, 0, 0, 0, 0, time.UTC).Sub(p.from) / (24 * time.Hour))
}

func (rep *boardReport) readCards(ctx context.Context, tx *sql.Tx, p reportWindow) error {
	rows, err := tx.QueryContext(ctx, `
        select l.board_id,c.code,c.id,c.list_id,c.parent_card_id,c.title,coalesce(c.color,''),c.icon,c.icon_color,c.priority,c.pos,c.created_at,
               c.assignee_user_id,coalesce(u.name,ap.name,''),c.assignee_agent_id,c.requested_at,coalesce(to_char(c.start_date,'YYYY-MM-DD'),''),c.due_at,
               (select e.occurred_at from card_list_events e
                where e.card_id=c.id and e.board_id=l.board_id and e.to_list_id=l.id and e.kind<>'reorder' order by e.id desc limit 1), c.is_completed,c.completed_at
        from lists l join cards c on l.id=c.list_id left join users u on c.assignee_user_id=u.id
        left join agent_profiles ap on ap.id=c.assignee_agent_id
        where l.board_id=any($1::bigint[]) order by l.board_id,l.pos,l.id,c.pos,c.id`, rep.boardIDs)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var c reportCard
		var boardID int64
		if err = rows.Scan(&boardID, &c.Code, &c.ID, &c.ListID, &c.ParentID, &c.Title, &c.Color, &c.Icon, &c.IconColor, &c.Priority, &c.Pos, &c.CreatedAt, &c.AssigneeID, &c.Assignee, &c.AssigneeAgentID, &c.RequestedAt, &c.StartDate, &c.DueAt, &c.EnteredAt, &c.IsCompleted, &c.CompletedAt); err != nil {
			return err
		}
		rep.Cards = append(rep.Cards, c)
		if i := p.day(c.CreatedAt); i >= 0 && i < len(rep.Daily) {
			rep.Summary.Created++
			rep.byBoard[boardID].Summary.Created++
			rep.Daily[i].Created++
			rep.CreatedIDs = append(rep.CreatedIDs, c.ID)
		}
	}
	return rows.Err()
}

func (rep *boardReport) readChanges(ctx context.Context, tx *sql.Tx, p reportWindow, done map[int64]int64) error {
	// Restrict by the indexed UTC window, padded by one day for zone offsets.
	// Keep only cards still on the board. Imports and intra-column reorders
	// are not workflow transitions. Never return events from another board.
	rows, err := tx.QueryContext(ctx, `
        select e.board_id,e.card_id,coalesce(e.from_list_id,0),e.to_list_id,e.occurred_at
        from card_list_events e join cards c on c.id=e.card_id
        left join lists l on l.id=c.list_id
        where e.board_id=any($1::bigint[]) and e.occurred_at>=$2 and e.occurred_at<$3 and e.kind in ('create','move') and coalesce(c.archived_board_id,l.board_id)=e.board_id
        order by e.card_id,e.occurred_at,e.id`, rep.boardIDs, p.from.AddDate(0, 0, -1), p.to.AddDate(0, 0, 2))
	if err != nil {
		return err
	}
	defer rows.Close()
	// Sorted by card, so deduplication only needs a single card's day flags.
	var lastID int64
	var completed, reopened map[int]bool
	for rows.Next() {
		var boardID, id, from, to int64
		var at time.Time
		if err = rows.Scan(&boardID, &id, &from, &to, &at); err != nil {
			return err
		}
		i := p.day(at)
		if i < 0 || i >= len(rep.Daily) || at.Before(rep.HistorySince) {
			continue
		}
		day := &rep.Daily[i]
		if id != lastID {
			lastID = id
			completed, reopened = map[int]bool{}, map[int]bool{}
		}
		if from != 0 {
			(*rep.Summary.Moves)++
			(*rep.byBoard[boardID].Summary.Moves)++
			(*day.Moves)++
		}
		if done[from] != boardID && done[to] == boardID && !completed[i] {
			if len(completed) == 0 {
				(*rep.Summary.Completed)++
				(*rep.byBoard[boardID].Summary.Completed)++
				rep.CompletedIDs = append(rep.CompletedIDs, id)
			}
			(*day.Completed)++
			completed[i] = true
		}
		if done[from] == boardID && done[to] != boardID && !reopened[i] {
			if len(reopened) == 0 {
				(*rep.Summary.Reopened)++
				(*rep.byBoard[boardID].Summary.Reopened)++
				rep.ReopenedIDs = append(rep.ReopenedIDs, id)
			}
			(*day.Reopened)++
			reopened[i] = true
		}
	}
	return rows.Err()
}

func (rep *boardReport) readArchivedCounts(ctx context.Context, tx *sql.Tx, p reportWindow) error {
	rows, err := tx.QueryContext(ctx, "select archived_board_id,id,created_at from cards where archived_board_id=any($1::bigint[]) order by id", rep.boardIDs)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var boardID, id int64
		var at time.Time
		if err = rows.Scan(&boardID, &id, &at); err != nil {
			return err
		}
		rep.ArchivedCount++
		rep.byBoard[boardID].ArchivedCount++
		if i := p.day(at); i >= 0 && i < len(rep.Daily) {
			rep.Summary.Created++
			rep.byBoard[boardID].Summary.Created++
			rep.Daily[i].Created++
			rep.CreatedIDs = append(rep.CreatedIDs, id)
		}
	}
	return rows.Err()
}
