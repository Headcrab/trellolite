package main

import (
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"time"
)

// Only these explicit operations may resolve detached cards. The ordinary
// agent card, comment and editing routes keep requiring an active list.
const lifecycleResourceID boardResource = -2

func (c *agentCall) requireBoard(bid int64) error {
	ok, err := agentCanAccessBoard(c.ctx, c.tx, c.key, bid)
	if err != nil {
		return err
	}
	if !ok {
		return forbidden
	}
	return nil
}
func (c *agentCall) lifecycleScope(write bool) error {
	if write {
		return nil
	} // a mutation locks and checks the expected board(s) before touching a card.
	err := c.tx.QueryRowContext(c.ctx, `select coalesce(l.board_id,c.archived_board_id) from cards c left join lists l on l.id=c.list_id where c.id=$1`, c.id).Scan(&c.boardID)
	if errors.Is(err, sql.ErrNoRows) {
		return forbidden
	}
	if err != nil {
		return err
	}
	return c.requireBoard(c.boardID)
}
func (c *agentCall) lockGrantBoards(bids ...int64) error {
	slices.Sort(bids)
	for _, bid := range bids {
		if err := c.requireBoard(bid); err != nil {
			return err
		}
		var got int64
		err := c.tx.QueryRowContext(c.ctx, "select id from boards where id=$1 for update", bid).Scan(&got)
		if errors.Is(err, sql.ErrNoRows) {
			return forbidden
		}
		if err != nil {
			return err
		}
	}
	for _, bid := range bids {
		if err := c.requireBoard(bid); err != nil {
			return err
		}
	}
	return nil
}

type transferInput struct {
	Source   int64 `json:"source_board_id"`
	Expected int64 `json:"expected_list_id"`
	Target   int64 `json:"target_board_id"`
	List     int64 `json:"target_list_id"`
	Index    int   `json:"new_index"`
}

func (c *agentCall) transfer(body []byte) error {
	var p transferInput
	if agentDecode(body, &p) != nil || p.Source <= 0 || p.Expected <= 0 || p.Target <= 0 || p.List <= 0 || p.Source == p.Target || p.Index < 0 {
		return badInput
	}
	if err := c.lockGrantBoards(p.Source, p.Target); err != nil {
		return err
	}
	// Restrict the actual lookups to the verified boards. Invalid/stale IDs
	// from unrelated boards produce exactly the same generic conflict.
	var src int64
	err := c.tx.QueryRowContext(c.ctx, `select c.list_id from cards c join lists s on s.id=c.list_id join lists t on t.id=$3
      where c.id=$1 and s.board_id=$2 and t.board_id=$4 for update of c for share of s,t`, c.id, p.Source, p.List, p.Target).Scan(&src)
	if errors.Is(err, sql.ErrNoRows) {
		return conflict
	}
	if err != nil {
		return err
	}
	if src != p.Expected {
		return conflict
	}
	if err = moveCardTx(c.ctx, c.tx, c.id, src, p.List, p.Index); err != nil {
		return err
	}
	// The tree and all its committed or live staged files follow their card.
	// Both boards are locked, so a concurrent upload cannot consume the same budget.
	var bytes int64
	err = c.tx.QueryRowContext(c.ctx, `select coalesce(sum(f.size_bytes),0) from card_attachments f join cards c on c.id=f.card_id
      left join lists l on l.id=c.list_id where coalesce(l.board_id,c.archived_board_id)=$1 and (f.draft_expires_at is null or f.draft_expires_at>now())`, p.Target).Scan(&bytes)
	if err != nil {
		return err
	}
	if bytes > attachmentBoardMax {
		return problem(409, "attachment_quota", "The destination board has insufficient attachment space.")
	}
	c.boardID, c.transferDest, c.listID = p.Source, p.Target, p.List
	return nil
}

func (c *agentCall) archiveView() (any, error) {
	b, err := getBoard(c.ctx, c.tx, c.boardID)
	if err != nil {
		return nil, err
	}
	ls, err := listsByBoard(c.ctx, c.tx, c.boardID)
	if err != nil {
		return nil, err
	}
	if ls == nil {
		ls = []List{}
	}
	cards, err := fetchArchived(c.ctx, c.tx, c.boardID, true)
	if err != nil {
		return nil, err
	}
	return map[string]any{"board": b, "lists": ls, "cards": cards, "can_restore": c.key.write}, nil
}
func (c *agentCall) archiveChange(body []byte) error {
	var p struct {
		Board    int64      `json:"board_id"`
		Expected *int64     `json:"expected_list_id"`
		At       *time.Time `json:"expected_archived_at"`
		Target   *int64     `json:"target_list_id"`
	}
	restore := c.action == "card.restored"
	if agentDecode(body, &p) != nil || p.Board <= 0 {
		return badInput
	}
	if restore {
		if p.At == nil || p.Expected != nil || (p.Target != nil && *p.Target <= 0) {
			return badInput
		}
	} else if p.Expected == nil || *p.Expected <= 0 || p.Target != nil || p.At != nil {
		return badInput
	}
	if err := c.lockGrantBoards(p.Board); err != nil {
		return err
	}
	if _, err := c.tx.ExecContext(c.ctx, "select set_config('trellolite.archiving','yes',true)"); err != nil {
		return err
	}
	c.boardID = p.Board
	var e error
	if restore {
		var actual time.Time
		var root int64
		e = c.tx.QueryRowContext(c.ctx, "select archived_at,archive_root_id from cards where id=$1 and archived_board_id=$2 for update", c.id, p.Board).Scan(&actual, &root)
		if errors.Is(e, sql.ErrNoRows) {
			return conflict
		}
		if e != nil {
			return e
		}
		if !actual.Equal(*p.At) {
			return conflict
		}
		var target int64
		if p.Target != nil {
			target = *p.Target
		}
		c.archiveCount, c.listID, e = restoreTree(c.ctx, c.tx, p.Board, c.id, target)
		if e == nil {
			e = checkMovedAssignments(c.ctx, c.tx, p.Board, c.listID, root)
		}
	} else {
		// Use the fully locked path, as in web single-card archive. Recheck
		// original list against the expectation and roll back on mismatch.
		c.archiveCount, c.listID, e = archiveTree(c.ctx, c.tx, p.Board, c.id, 0, c.key.Name)
		if e == nil && c.listID != *p.Expected {
			return conflict
		}
	}
	if errors.Is(e, errRestoreList) || errors.Is(e, sql.ErrNoRows) {
		return conflict
	}
	return e
}

func (c *agentCall) lifecycleResult() (any, error) {
	bid := c.boardID
	if c.action == "card.transferred" {
		bid = c.transferDest
	}
	var lid int64
	var archived bool
	e := c.tx.QueryRowContext(c.ctx, `select coalesce(c.list_id,c.archived_list_id),c.archived_at is not null from cards c left join lists l on l.id=c.list_id
          where c.id=$1 and coalesce(l.board_id,c.archived_board_id)=$2`, c.id, bid).Scan(&lid, &archived)
	if errors.Is(e, sql.ErrNoRows) {
		return nil, conflict
	}
	if e != nil {
		return nil, e
	}
	if c.action == "card.transferred" && archived {
		return nil, conflict
	}
	return map[string]any{"id": c.id, "board_id": bid, "list_id": lid, "archived": archived}, nil
}
func (c *agentCall) cardHistory(raw string) (any, error) {
	var before int64
	if raw != "" {
		q, e := url.ParseQuery(raw)
		if e != nil || len(q) != 1 || len(q["before"]) != 1 {
			return nil, badInput
		}
		before, e = parseID(q.Get("before"))
		if e != nil || before <= 0 {
			return nil, badInput
		}
	}
	h, e := historyACL(c.ctx, c.tx, c.key.ownerID)
	if e != nil {
		return nil, e
	}
	if !c.key.AllBoards {
		for bid := range h.cache {
			if _, ok := slices.BinarySearch(c.key.BoardIDs, bid); !ok {
				delete(h.cache, bid)
			}
		}
	}
	page, e := readHistoryPage(c.ctx, c.tx, h, c.id, before)
	if e != nil {
		return nil, e
	}
	return struct {
		historyPage
		BoardID int64 `json:"board_id"`
		CardID  int64 `json:"card_id"`
	}{page, c.boardID, c.id}, nil
}

func (c *agentCall) archivedComments() (any, error) {
	var ok bool
	if e := c.tx.QueryRowContext(c.ctx, "select exists(select 1 from cards where id=$1 and archived_board_id=$2)", c.id, c.boardID).Scan(&ok); e != nil {
		return nil, e
	}
	if !ok {
		return nil, conflict
	}
	return readArchivedComments(c.ctx, c.tx, c.id, c.boardID)
}

func (a *api) agentLifecycleRoutes(mux *http.ServeMux) {
	for route, op := range map[string]agentOp{
		"GET /api/v1/boards/{id}/archive":         {"archive.view", boardResourceID, 200},
		"GET /api/v1/cards/{id}/archive/comments": {"card.archived_comments", lifecycleResourceID, 200},
		"GET /api/v1/cards/{id}/history":          {"card.history", lifecycleResourceID, 200},
		"POST /api/v1/cards/{id}/transfer":        {"card.transferred", lifecycleResourceID, 200},
		"POST /api/v1/cards/{id}/archive":         {"card.archived", lifecycleResourceID, 200},
		"POST /api/v1/cards/{id}/restore":         {"card.restored", lifecycleResourceID, 200},
	} {
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			if err := a.serveAgent(w, r, op); err != nil {
				agentFailure(w, err)
			}
		})
	}
}
