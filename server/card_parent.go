package main

import (
	"context"
	"database/sql"
	"errors"
)

var invalidCardParent = problem(400, "invalid_parent", "Select an active card in the allowed list that is not this card or its descendant.")

// All existing-card parent writers hold the board lock before validating an
// edge. Lock the live destination too so a concurrent move/archive cannot
// change its list between validation and commit. listLimit=0 allows the
// legacy browser to relocate within the same board; agents must pass a list.
func validateCardParent(ctx context.Context, tx *sql.Tx, bid, listLimit, cid, parent int64) (int64, error) {
	if parent <= 0 || cid == parent {
		return 0, invalidCardParent
	}
	var list int64
	err := tx.QueryRowContext(ctx, `select l.id from cards p join lists l on l.id=p.list_id
        where p.id=$1 and l.board_id=$2 and ($3::bigint=0 or l.id=$3) for share of p,l`, parent, bid, listLimit).Scan(&list)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, invalidCardParent
	}
	if err != nil {
		return 0, err
	}
	// UNION, not UNION ALL, terminates even if a historical edge is corrupt.
	// A valid destination chain must reach a root without passing the child.
	var cycle, rooted bool
	err = tx.QueryRowContext(ctx, `with recursive ancestors(id,parent_card_id) as (
        select id,parent_card_id from cards where id=$1 and list_id=$2
        union
        select p.id,p.parent_card_id from ancestors a join cards p on p.id=a.parent_card_id where p.list_id=$2
    ) select coalesce(bool_or(id=$3),false),coalesce(bool_or(parent_card_id is null),false) from ancestors`, parent, list, cid).Scan(&cycle, &rooted)
	if err != nil {
		return 0, err
	}
	if cycle || !rooted {
		return 0, invalidCardParent
	}
	return list, nil
}

func (c *agentCall) reparentCard(body []byte) error {
	var req struct {
		ParentID         *int64 `json:"parent_id"`
		ExpectedParentID *int64 `json:"expected_parent_id"`
	}
	if agentDecode(body, &req) != nil || req.ParentID == nil || req.ExpectedParentID == nil ||
		*req.ParentID < 0 || *req.ExpectedParentID < 0 {
		return badInput
	}
	var current int64
	if err := c.tx.QueryRowContext(c.ctx, `select coalesce(parent_card_id,0) from cards
        where id=$1 and list_id=$2`, c.id, c.listID).Scan(&current); err != nil {
		return err
	}
	if current != *req.ExpectedParentID {
		return conflict
	}
	if *req.ParentID != 0 {
		if _, err := validateCardParent(c.ctx, c.tx, c.boardID, c.listID, c.id, *req.ParentID); err != nil {
			return err
		}
	}
	if current == *req.ParentID {
		return nil
	}
	_, err := c.tx.ExecContext(c.ctx, "update cards set parent_card_id=nullif($1::bigint,0) where id=$2 and list_id=$3", *req.ParentID, c.id, c.listID)
	c.parentChanged = err == nil
	return err
}
