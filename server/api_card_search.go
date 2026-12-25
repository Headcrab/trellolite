package main

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// Same board visibility predicate as the workspace board list. Caller binds
// the authenticated user's ID at $1. No board IDs come from the browser.
const workspaceBoardACL = `(b.created_by=$1
	or exists (select 1 from board_groups bg join user_groups ug on ug.group_id=bg.group_id
		where bg.board_id=b.id and ug.user_id=$1)
	or exists (select 1 from projects p left join project_members pm on pm.project_id=p.id and pm.user_id=$1
		where p.id=b.project_id and (p.owner_user_id=$1 or pm.user_id is not null)))`

type cardSuggestion struct {
	id, boardID, listID int64
	Code                string `json:"code"`
	Title               string `json:"title"`
	Icon                string `json:"icon,omitempty"`
	IconColor           string `json:"icon_color,omitempty"`
	Priority            int    `json:"priority"`
	Board               string `json:"board"`
	Archived            bool   `json:"archived,omitempty"`
	Match               string `json:"match"`
	Excerpt             string `json:"excerpt,omitempty"`
}

func searchCards(ctx context.Context, db queryer, uid int64, term string) ([]cardSuggestion, error) {
	return searchCardsInGrant(ctx, db, uid, term, 0, true)
}

// Reuses the human search ranking, but never ranks or excerpts a row outside
// the current location and the caller's effective board set.
func searchCardsInGrant(ctx context.Context, db queryer, uid int64, term string, agentID int64, all bool) ([]cardSuggestion, error) {
	out := []cardSuggestion{}
	if term == "" {
		return out, nil
	}
	// Constrain the current location (including archived cards), not a past
	// board from history. All matches and excerpts share a single MVCC snapshot.
	rows, err := db.QueryContext(ctx, `with visible as materialized (
		select b.id,b.title from boards b where `+workspaceBoardACL+`
		and ($5::boolean or exists (select 1 from agent_boards g where g.agent_id=$4 and g.board_id=b.id))
	), hits as (
		select c.code,c.title,c.icon,c.icon_color,c.priority,b.title as board,c.archived_at is not null as archived,c.id,
			b.id as bid,coalesce(l.id,0) as lid,
			case when card_search_fold(c.code)=card_search_fold($3) then 0
			when $3<>'' and strpos(card_search_fold(c.code),card_search_fold($3))>0 then 1
			when strpos(card_search_fold(c.title),card_search_fold($2))>0 then 2
			when strpos(card_search_fold(c.description),card_search_fold($2))>0 then 3
			when m.body is not null then 4 else 5 end as rank,
			c.description,m.body
		from cards c left join lists l on l.id=c.list_id
		join visible b on b.id=coalesce(c.archived_board_id,l.board_id)
		left join lateral (select cm.body from comments cm
			where cm.card_id=c.id and strpos(card_search_fold(cm.body),card_search_fold($2))>0
			order by cm.id limit 1) m on true
	)
	select id,bid,lid,code,title,icon,icon_color,priority,board,archived,case rank when 4 then 'comment' when 3 then 'description'
		when 2 then 'title' else 'code' end,coalesce(substr(case rank when 4 then body when 3 then description end,
		greatest(1,strpos(card_search_fold(case rank when 4 then body when 3 then description end),card_search_fold($2))-28),120),'')
	from hits where rank<5 order by rank,id desc limit 10`, uid, term, strings.TrimPrefix(term, "#"), agentID, all)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var v cardSuggestion
		if err := rows.Scan(&v.id, &v.boardID, &v.listID, &v.Code, &v.Title, &v.Icon, &v.IconColor, &v.Priority, &v.Board, &v.Archived, &v.Match, &v.Excerpt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (a *api) handleCardSearch(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	u, err := a.currentUser(r)
	if err != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	if !a.allow(agentNumber(u.ID), "workspace-card-search", 240, time.Minute) {
		w.Header().Set("Retry-After", "60")
		writeError(w, 429, "too many searches")
		return
	}
	q := r.URL.Query()
	term := strings.TrimSpace(q.Get("q"))
	if len(q) != 1 || len(q["q"]) != 1 || !utf8.ValidString(term) || utf8.RuneCountInString(term) > 200 || strings.ContainsRune(term, 0) {
		writeError(w, 400, "invalid search")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	results, err := searchCards(ctx, a.store.db, u.ID, term)
	if err != nil {
		writeError(w, 500, "could not search")
		return
	}
	writeJSON(w, 200, results)
}
