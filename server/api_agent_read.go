package main

import (
	"net/http"
	"net/url"
	"slices"
	"strings"
	"unicode/utf8"
)

func (c *agentCall) read(r *http.Request) (any, error) {
	switch c.action {
	case smartPresetsAction, smartOptionsAction, smartCardsAction:
		return c.smart(r)
	case "card.archived_comments":
		return c.archivedComments()
	case "card.history":
		return c.cardHistory(r.URL.RawQuery)
	case "archive.view":
		return c.archiveView()
	case "card.ref":
		return resolveCardRef(c.ctx, c.tx, r.PathValue("code"), c.key.ownerID, &c.key)
	case "me", "boards":
		boards, err := listBoards(c.ctx, c.tx, c.key.ownerID, "all")
		if err != nil {
			return nil, err
		}
		allowed := []Board{}
		ids := []int64{}
		for _, b := range boards {
			if _, ok := slices.BinarySearch(c.key.BoardIDs, b.ID); ok || c.key.AllBoards {
				allowed = append(allowed, b)
				ids = append(ids, b.ID)
			}
		}
		if c.action == "boards" {
			return allowed, nil
		}
		c.key.BoardIDs = ids
		return c.key, nil
	case "agents":
		return boardAgents(c.ctx, c.tx, c.boardID)
	case "members":
		users, err := boardMembers(c.ctx, c.tx, c.boardID)
		if err != nil {
			return nil, err
		}
		members := []map[string]any{}
		for _, u := range users {
			if u.IsActive && u.EmailVerified {
				members = append(members, map[string]any{"id": u.ID, "name": u.Name})
			}
		}
		return members, nil
	case agentWorkspaceCardSearch:
		return c.workspaceCardSearch(r.URL.RawQuery)
	case "search":
		return c.search(r.URL.RawQuery)
	case agentBoardAnalytics, agentWorkspaceAnalytics:
		return c.analytics(r.URL.RawQuery)
	case "comments":
		return c.comments(c.id, 0)
	default:
		return c.result()
	}
}

func (c *agentCall) result() (any, error) {
	switch c.action {
	case "sidebar", "sidebar.updated":
		return c.sidebar()
	case "review", "card.review_requested":
		return reviewCard(c.ctx, c.tx, c.id, c.boardID, reviewCaller{key: &c.key}, false)
	case "board.updated":
		return getBoard(c.ctx, c.tx, c.boardID)
	case "board", "board.created":
		board, err := getBoard(c.ctx, c.tx, c.boardID)
		if err != nil {
			return nil, err
		}
		lists, err := listsByBoard(c.ctx, c.tx, c.boardID)
		if err != nil {
			return nil, err
		}
		if lists == nil {
			lists = []List{}
		}
		groups := map[int64][]Card{}
		for _, l := range lists {
			groups[l.ID] = []Card{}
		}
		cards, err := c.cards(" order by x.list_id,x.pos,x.id")
		if err != nil {
			return nil, err
		}
		for _, card := range cards {
			groups[card.ListID] = append(groups[card.ListID], card)
		}
		return map[string]any{"board": board, "lists": lists, "cards": groups}, nil
	case "card.transferred", "card.archived", "card.restored":
		return c.lifecycleResult()
	case "list.created", "list.updated", "list.moved":
		var l List
		err := c.tx.QueryRowContext(c.ctx, `select id,board_id,title,coalesce(color,''),icon,icon_color,pos,created_at
            from lists where board_id=$1 and id=$2`, c.boardID, c.id).Scan(&l.ID, &l.BoardID, &l.Title, &l.Color, &l.Icon, &l.IconColor, &l.Pos, &l.CreatedAt)
		return l, err
	case "comment.created", "comment.updated":
		items, err := c.comments(0, c.id)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			return nil, missing
		}
		return items[0], nil
	case "card", "card.created", "card.updated", "card.moved", "card.parent_changed":
		cards, err := c.cards(" and x.id=$2", c.id)
		if err != nil {
			return nil, err
		}
		if len(cards) == 0 {
			return nil, missing
		}
		return cards[0], nil
	}
	return nil, missing
}

func (c *agentCall) comments(cardID, commentID int64) ([]Comment, error) {
	var editor int64
	if c.key.write && c.key.AllowCommentEdits && c.action == "comments" {
		editor = c.key.ownerID
	}
	rows, err := c.tx.QueryContext(c.ctx, `select `+commentBaseSQL+`coalesce(m.author_label,u.name,'')`+commentAuthorshipSQL+`,`+canEditCommentSQL+`
        from comments m join cards x on x.id=m.card_id join lists l on l.id=x.list_id
        left join users u on u.id=m.user_id
        where l.board_id=$1 and ($3::bigint=0 or m.card_id=$3) and ($4::bigint=0 or m.id=$4)
        order by m.id`, c.boardID, editor, cardID, commentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Comment{}
	for rows.Next() {
		m, err := scanComment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (c *agentCall) search(raw string) (any, error) {
	q, err := url.ParseQuery(raw)
	if err != nil {
		return nil, badInput
	}
	for name, values := range q {
		if len(values) != 1 || (name != "q" && name != "limit" && name != "after") {
			return nil, badInput
		}
	}
	term := strings.TrimSpace(q.Get("q"))
	if !utf8.ValidString(term) || strings.ContainsRune(term, 0) || utf8.RuneCountInString(term) > 200 {
		return nil, badInput
	}
	after, limit := int64(0), int64(50)
	if q.Has("after") {
		if after, err = parseID(q.Get("after")); err != nil || after < 0 {
			return nil, badInput
		}
	}
	if q.Has("limit") {
		if limit, err = parseID(q.Get("limit")); err != nil || limit < 1 || limit > 100 {
			return nil, badInput
		}
	}
	cards, err := c.cards(` and x.id>$2 and ($3::text='' or strpos(lower(x.title),lower($3))>0
        or strpos(lower(x.description),lower($3))>0 or x.code=upper($3 collate "C")) order by x.id limit $4`, after, term, limit+1)
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	if int64(len(cards)) > limit {
		cards = cards[:limit]
		out["next_after"] = cards[limit-1].ID
	}
	out["cards"] = cards
	return out, nil
}

// Suffixes are private SQL constants. All caller input is passed as parameters.
func (c *agentCall) cards(suffix string, args ...any) ([]Card, error) {
	rows, err := c.tx.QueryContext(c.ctx, `select x.code,x.id,x.list_id,x.parent_card_id,x.title,x.description,
        coalesce(x.color,''),x.icon,x.icon_color,x.priority,x.pos,x.due_at,x.assignee_user_id,x.created_at,coalesce(x.description_is_md,false),
        x.assignee_agent_id,x.requested_at,coalesce(u.name,p.name,''),x.is_completed,x.completed_at,coalesce((select v.reviewer_name from card_review_requests v where v.card_id=x.id and v.closed_at is null),'')
        from cards x join lists l on l.id=x.list_id left join users u on u.id=x.assignee_user_id
        left join agent_profiles p on p.id=x.assignee_agent_id where l.board_id=$1`+suffix, append([]any{c.boardID}, args...)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Card{}
	for rows.Next() {
		var x Card
		if err := rows.Scan(&x.Code, &x.ID, &x.ListID, &x.ParentID, &x.Title, &x.Description, &x.Color, &x.Icon, &x.IconColor, &x.Priority, &x.Pos, &x.DueAt, &x.AssigneeUserID, &x.CreatedAt, &x.DescriptionIsMD, &x.AssigneeAgentID, &x.RequestedAt, &x.Assignee, &x.IsCompleted, &x.CompletedAt, &x.Reviewer); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}
