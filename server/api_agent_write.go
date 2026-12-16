package main

import (
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

func agentText(s string, maxChars int) bool {
	return strings.TrimSpace(s) != "" && !strings.ContainsRune(s, 0) && utf8.RuneCountInString(s) <= maxChars
}

// After a successful mutation id identifies the resource returned by result().
func (c *agentCall) apply(body []byte) error {
	switch c.action {
	case "board.created":
		var req struct {
			Title string   `json:"title"`
			Lists []string `json:"lists"`
		}
		if agentDecode(body, &req) != nil || !agentText(req.Title, 200) || len(req.Lists) > 25 {
			return badInput
		}
		b, err := createBoard(c.ctx, c.tx, c.key.ownerID, strings.TrimSpace(req.Title))
		if err != nil {
			return err
		}
		c.boardID, c.id = b.ID, b.ID
		if _, err = c.tx.ExecContext(c.ctx, "insert into agent_boards(agent_id,board_id) values($1,$2)", c.key.ID, b.ID); err != nil {
			return err
		}
		for _, title := range req.Lists {
			if !agentText(title, 200) {
				return badInput
			}
			if _, err = createList(c.ctx, c.tx, b.ID, strings.TrimSpace(title)); err != nil {
				return err
			}
		}
		return nil
	case "list.created", "list.updated":
		var req struct {
			Title string `json:"title"`
		}
		if agentDecode(body, &req) != nil || !agentText(req.Title, 200) {
			return badInput
		}
		title := strings.TrimSpace(req.Title)
		if c.action == "list.created" {
			l, err := createList(c.ctx, c.tx, c.boardID, title)
			c.id = l.ID
			return err
		}
		_, err := c.tx.ExecContext(c.ctx, "update lists set title=$1 where id=$2 and board_id=$3", title, c.id, c.boardID)
		return err
	case "card.created", "card.updated":
		return c.writeCard(body)
	case "card.moved":
		return c.move(body)
	case "comment.created":
		var req struct {
			Body string `json:"body"`
		}
		if agentDecode(body, &req) != nil || !agentText(req.Body, 4096) {
			return badInput
		}
		comment, err := addComment(c.ctx, c.tx, c.id, strings.TrimSpace(req.Body), &c.key.ownerID)
		c.id = comment.ID
		return err
	}
	return forbidden
}

func (c *agentCall) writeCard(body []byte) error {
	var req struct {
		Title       *string `json:"title"`
		Description *string `json:"description"`
		ParentID    *int64  `json:"parent_id"`
		AssigneeID  *int64  `json:"assignee_id"`
		DueAt       *string `json:"due_at"`
	}
	if err := agentDecode(body, &req); err != nil {
		return err
	}
	create := c.action == "card.created"
	if create && req.Title == nil || !create && req.ParentID != nil {
		return badInput
	}
	if req.Title == nil && req.Description == nil && req.AssigneeID == nil && req.DueAt == nil {
		return badInput
	}
	if req.Title != nil {
		if !agentText(*req.Title, 200) {
			return badInput
		}
		*req.Title = strings.TrimSpace(*req.Title)
	}
	if req.Description != nil && utf8.RuneCountInString(*req.Description) > 16384 {
		return badInput
	}
	var due *time.Time
	if req.DueAt != nil && *req.DueAt != "" {
		v, err := time.Parse(time.RFC3339, *req.DueAt)
		if err != nil || v.Year() <= 0 {
			return problem(400, "invalid_due_at", "Use an RFC3339 timestamp with timezone.")
		}
		due = &v
	}
	if req.AssigneeID != nil && *req.AssigneeID != 0 {
		users, err := boardMembers(c.ctx, c.tx, c.boardID)
		if err != nil {
			return err
		}
		found := false
		for _, u := range users {
			if u.IsActive && u.ID == *req.AssigneeID {
				found = true
				break
			}
		}
		if !found {
			return problem(400, "invalid_assignee", "Select an active board member.")
		}
	}
	if create {
		if req.ParentID != nil {
			var id int64
			err := c.tx.QueryRowContext(c.ctx, "select id from cards where id=$1 and list_id=$2 for update", *req.ParentID, c.listID).Scan(&id)
			if errors.Is(err, sql.ErrNoRows) {
				return problem(400, "invalid_parent", "Select a parent in this list.")
			}
			if err != nil {
				return err
			}
		}
		desc := ""
		if req.Description != nil {
			desc = *req.Description
		}
		card, err := createCard(c.ctx, c.tx, c.listID, *req.Title, desc, false, req.ParentID)
		if err != nil {
			return err
		}
		c.id = card.ID
		if req.DueAt == nil && req.AssigneeID == nil {
			return nil
		}
	}
	// Omission preserves the value; an empty deadline or assignee 0 clears it.
	_, err := c.tx.ExecContext(c.ctx, `
        update cards set title=coalesce($1,title),description=coalesce($2,description),
            due_at=case when $3 then $4 else due_at end,
            assignee_user_id=case when $5::bigint is null then assignee_user_id else nullif($5::bigint,0) end
        where id=$6 and list_id=$7`, req.Title, req.Description, req.DueAt != nil, due, req.AssigneeID, c.id, c.listID)
	return err
}

func (c *agentCall) move(body []byte) error {
	var req struct {
		Target   int64  `json:"target_list_id"`
		Index    *int   `json:"new_index"`
		Expected *int64 `json:"expected_list_id"`
	}
	if agentDecode(body, &req) != nil || req.Target <= 0 || (req.Index != nil && *req.Index < 0) || (req.Expected != nil && *req.Expected <= 0) {
		return badInput
	}
	if req.Expected != nil && *req.Expected != c.listID {
		return conflict
	}
	var id int64
	err := c.tx.QueryRowContext(c.ctx, "select id from lists where id=$1 and board_id=$2 for update", req.Target, c.boardID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return forbidden
	}
	if err != nil {
		return err
	}
	index := 1<<31 - 1
	if req.Index != nil {
		index = *req.Index
	}
	return moveCardTx(c.ctx, c.tx, c.id, c.listID, req.Target, index)
}
