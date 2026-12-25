package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const smartFolderSchema = `
create table if not exists smart_folders (
 id bigserial primary key,
 user_id bigint not null references users(id) on delete cascade,
 name text not null check(char_length(name) between 1 and 80),
 filters jsonb not null check(jsonb_typeof(filters)='object'),
 updated_at timestamptz not null default statement_timestamp()
);
create index if not exists smart_folders_user_idx on smart_folders(user_id,id);
`

const (
	smartPresetsAction = "smart.presets"
	smartOptionsAction = "smart.options"
	smartCardsAction   = "smart.cards"
)

type smartFilter struct {
	BoardIDs   []int64 `json:"board_ids,omitempty"`
	ListIDs    []int64 `json:"list_ids,omitempty"`
	UserIDs    []int64 `json:"user_ids,omitempty"`
	AgentIDs   []int64 `json:"agent_ids,omitempty"`
	Assignee   string  `json:"assignee"`
	Status     string  `json:"status"`
	Due        string  `json:"due"`
	Completion string  `json:"completion"`
	Color      string  `json:"color"`
	Text       string  `json:"text"`
	MinDays    int     `json:"min_days"`
	Sort       string  `json:"sort"`
}

func (f *smartFilter) normalize() error {
	for _, a := range []*[]int64{&f.BoardIDs, &f.ListIDs, &f.UserIDs, &f.AgentIDs} {
		if len(*a) > 100 {
			return badInput
		}
		seen := map[int64]bool{}
		ids := []int64{}
		for _, v := range *a {
			if v <= 0 {
				return badInput
			}
			if !seen[v] {
				ids = append(ids, v)
				seen[v] = true
			}
		}
		*a = ids
	}
	enum := func(p *string, values ...string) bool {
		if *p == "" {
			*p = values[0]
		}
		for _, v := range values {
			if *p == v {
				return true
			}
		}
		return false
	}
	if !enum(&f.Assignee, "any", "me", "unassigned", "selected", "reviewer_me") ||
		!enum(&f.Status, "any", "backlog", "work", "review", "done") ||
		!enum(&f.Due, "any", "overdue", "week", "none") ||
		!enum(&f.Completion, "any", "open", "done") ||
		!enum(&f.Sort, "due", "oldest", "newest", "title", "longest") ||
		f.MinDays < 0 || f.MinDays > 3650 {
		return badInput
	}
	if f.Assignee == "selected" && len(f.UserIDs)+len(f.AgentIDs) == 0 {
		return badInput
	}
	if f.Assignee != "selected" {
		f.UserIDs = []int64{}
		f.AgentIDs = []int64{}
	}
	if f.Color != "none" && agentColor(&f.Color) != nil {
		return badInput
	}
	f.Text = strings.TrimSpace(f.Text)
	if f.Text != "" && !agentText(f.Text, 200) {
		return badInput
	}
	return nil
}

type smartPreset struct {
	ID      string      `json:"id"`
	Filters smartFilter `json:"filters"`
}

func smartPresets() []smartPreset {
	ps := []smartPreset{
		{"mine", smartFilter{Assignee: "me", Completion: "open"}},
		{"my_work", smartFilter{Assignee: "me", Status: "work", Completion: "open"}},
		{"my_review", smartFilter{Assignee: "reviewer_me", Status: "review", Completion: "open"}},
		{"overdue", smartFilter{Due: "overdue", Completion: "open"}},
		{"next_week", smartFilter{Due: "week", Completion: "open"}},
		{"unassigned", smartFilter{Assignee: "unassigned", Completion: "open"}},
		{"no_due", smartFilter{Due: "none", Completion: "open"}},
		{"old_backlog", smartFilter{Status: "backlog", Completion: "open", MinDays: 14, Sort: "longest"}},
		{"old_work", smartFilter{Status: "work", Completion: "open", MinDays: 7, Sort: "longest"}},
	}
	for i := range ps {
		_ = ps[i].Filters.normalize()
	}
	return ps
}

type smartFolder struct {
	ID        int64       `json:"id"`
	Name      string      `json:"name"`
	Filters   smartFilter `json:"filters"`
	UpdatedAt time.Time   `json:"updated_at"`
}
type smartFolderInput struct {
	Name    string      `json:"name"`
	Filters smartFilter `json:"filters"`
}

func smartDecode(r io.Reader, out any) error {
	d := json.NewDecoder(r)
	d.DisallowUnknownFields()
	if d.Decode(out) != nil || d.Decode(new(any)) != io.EOF {
		return badInput
	}
	return nil
}
func scanSmartFolder(row interface{ Scan(...any) error }) (smartFolder, error) {
	var f smartFolder
	var raw []byte
	if err := row.Scan(&f.ID, &f.Name, &raw, &f.UpdatedAt); err != nil {
		return f, err
	}
	return f, json.Unmarshal(raw, &f.Filters)
}

// Saved personal views are metadata only; no card, assignment, or history writes.
func (a *api) smartFolders(w http.ResponseWriter, r *http.Request) {
	u, err := a.currentUser(r)
	if err != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	ctx := r.Context()
	fail := func(err error) { a.log.Error("smart folders", "err", err); writeError(w, 500, "internal error") }
	if r.Method == "GET" {
		rows, err := a.store.db.QueryContext(ctx, `select id,name,filters,updated_at from smart_folders where user_id=$1 order by id`, u.ID)
		if err != nil {
			fail(err)
			return
		}
		defer rows.Close()
		folders := []smartFolder{}
		for rows.Next() {
			f, e := scanSmartFolder(rows)
			if e != nil {
				fail(e)
				return
			}
			folders = append(folders, f)
		}
		if err = rows.Err(); err != nil {
			fail(err)
			return
		}
		writeJSON(w, 200, map[string]any{"folders": folders, "presets": smartPresets()})
		return
	}
	var id int64
	if r.Method != "POST" {
		id, err = parseID(r.PathValue("id"))
		if err != nil || id <= 0 {
			writeError(w, 400, "invalid folder")
			return
		}
	}
	if r.Method == "DELETE" {
		res, err := a.store.db.ExecContext(ctx, `delete from smart_folders where user_id=$1 and id=$2`, u.ID, id)
		if err != nil {
			fail(err)
			return
		}
		n, err := res.RowsAffected()
		if err != nil {
			fail(err)
			return
		}
		if n == 0 {
			writeError(w, 404, "folder not found")
			return
		}
		w.WriteHeader(204)
		return
	}
	var p smartFolderInput
	if smartDecode(http.MaxBytesReader(w, r.Body, 64<<10), &p) != nil {
		writeError(w, 400, "invalid folder")
		return
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || !validFolderName(p.Name) || p.Filters.normalize() != nil {
		writeError(w, 400, "invalid folder")
		return
	}
	payload, err := json.Marshal(p.Filters)
	if err != nil {
		fail(err)
		return
	}
	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		fail(err)
		return
	}
	defer tx.Rollback()
	// Serialize this user's config changes to enforce the bounded folder count.
	if _, err = tx.ExecContext(ctx, "select id from users where id=$1 for no key update", u.ID); err != nil {
		fail(err)
		return
	}
	var row *sql.Row
	status := 200
	if r.Method == "POST" {
		var count int
		if err = tx.QueryRowContext(ctx, "select count(*) from smart_folders where user_id=$1", u.ID).Scan(&count); err != nil {
			fail(err)
			return
		}
		if count >= 100 {
			writeError(w, 409, "folder limit reached")
			return
		}
		row = tx.QueryRowContext(ctx, "insert into smart_folders(user_id,name,filters) values($1,$2,$3) returning id,name,filters,updated_at", u.ID, p.Name, payload)
		status = 201
	} else {
		row = tx.QueryRowContext(ctx, "update smart_folders set name=$3,filters=$4,updated_at=statement_timestamp() where user_id=$1 and id=$2 returning id,name,filters,updated_at", u.ID, id, p.Name, payload)
	}
	out, err := scanSmartFolder(row)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 404, "folder not found")
		return
	}
	if err != nil {
		fail(err)
		return
	}
	if err = tx.Commit(); err != nil {
		fail(err)
		return
	}
	writeJSON(w, status, out)
}

type smartActor struct {
	uid, agentID, profileID int64
	all                     bool
}

func (c *agentCall) smart(r *http.Request) (any, error) {
	if c.action == smartPresetsAction {
		if r.URL.RawQuery != "" {
			return nil, badInput
		}
		return map[string]any{"presets": smartPresets()}, nil
	}
	p := smartActor{uid: c.key.ownerID, agentID: c.key.ID, all: c.key.AllBoards}
	if err := c.tx.QueryRowContext(c.ctx, "select coalesce(profile_id,0) from agent_keys where id=$1 and user_id=$2", p.agentID, p.uid).Scan(&p.profileID); err != nil {
		return nil, err
	}
	if c.action == smartOptionsAction {
		if r.URL.RawQuery != "" {
			return nil, badInput
		}
		return smartOptions(c.ctx, c.tx, p)
	}
	return smartQuery(c.ctx, c.tx, p, r.URL.RawQuery)
}
func (a *api) smartFolderRead(w http.ResponseWriter, r *http.Request) {
	u, err := a.currentUser(r)
	if err != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	if !a.allow(agentNumber(u.ID), "human-smart-folders", 120, time.Minute) {
		agentFailure(w, tooMany)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	tx, err := a.store.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		agentFailure(w, err)
		return
	}
	defer tx.Rollback()
	p := smartActor{uid: u.ID, all: true}
	var out any
	if strings.HasSuffix(r.URL.Path, "/options") {
		if r.URL.RawQuery != "" {
			agentFailure(w, badInput)
			return
		}
		out, err = smartOptions(ctx, tx, p)
	} else {
		out, err = smartQuery(ctx, tx, p, r.URL.RawQuery)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		agentFailure(w, err)
		return
	}
	writeJSON(w, 200, out)
}

// Current board visibility AND (for an agent) that exact key's board grant.
// All queries return metadata only and never include archived cards.
const smartVisible = `with visible as materialized (
 select b.id,b.title,b.created_by,b.project_id from boards b where ` + workspaceBoardACL + `
 and ($3::boolean or exists(select 1 from agent_boards g where g.agent_id=$2 and g.board_id=b.id))
)`
const smartStatus = `case
 when card_search_fold(btrim(l.title)) in ('backlog','бэклог','очередь','to do','todo','к выполнению') then 'backlog'
 when card_search_fold(btrim(l.title)) in ('in progress','work','working','в работе','в процессе') then 'work'
 when card_search_fold(btrim(l.title)) in ('review','in review','на проверке','на проверку','проверка') then 'review'
 when is_completion_title(l.title) then 'done'
 else 'other' end`

func smartOptions(ctx context.Context, db queryer, p smartActor) (any, error) {
	var raw []byte
	err := db.QueryRowContext(ctx, smartVisible+`
 ,people as (
 select created_by id from visible
 union select ug.user_id from visible v join board_groups bg on bg.board_id=v.id join user_groups ug on ug.group_id=bg.group_id
 union select pr.owner_user_id from visible v join projects pr on pr.id=v.project_id
 union select pm.user_id from visible v join project_members pm on pm.project_id=v.project_id
 union select c.assignee_user_id from visible v join lists l on l.board_id=v.id join cards c on c.list_id=l.id where c.archived_at is null
 ), agent_ids as (
 select d.id from visible v join board_agent_directory d on d.board_id=v.id
 union select c.assignee_agent_id from visible v join lists l on l.board_id=v.id join cards c on c.list_id=l.id where c.archived_at is null
 )
 select jsonb_build_object(
 'boards',coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title) order by title,id) from visible),'[]'),
 'lists',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'board_id',l.board_id,'title',l.title,'status',`+smartStatus+`) order by v.title,l.pos,l.id) from visible v join lists l on l.board_id=v.id),'[]'),
 'users',coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'name',u.name) order by u.name,u.id) from people p join users u on u.id=p.id),'[]'),
 'agents',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) order by a.name,a.id) from agent_ids p join agent_profiles a on a.id=p.id),'[]')
 )`, p.uid, p.agentID, p.all).Scan(&raw)
	return json.RawMessage(raw), err
}

func smartParse(raw string) (smartFilter, int, int, error) {
	var f smartFilter
	q, err := url.ParseQuery(raw)
	if err != nil || len(raw) > 32768 {
		return f, 0, 0, badInput
	}
	for k, vs := range q {
		if len(vs) != 1 || (k != "filters" && k != "preset" && k != "limit" && k != "offset") {
			return f, 0, 0, badInput
		}
	}
	if q.Has("filters") && q.Has("preset") {
		return f, 0, 0, badInput
	}
	if q.Has("preset") {
		found := false
		for _, pre := range smartPresets() {
			if pre.ID == q.Get("preset") {
				f = pre.Filters
				found = true
				break
			}
		}
		if !found {
			return f, 0, 0, badInput
		}
	} else if q.Has("filters") {
		data := []byte(q.Get("filters"))
		trimmed := bytes.TrimSpace(data)
		if len(trimmed) == 0 || trimmed[0] != '{' || smartDecode(bytes.NewReader(data), &f) != nil {
			return f, 0, 0, badInput
		}
	}
	if err = f.normalize(); err != nil {
		return f, 0, 0, err
	}
	limit, offset := 50, 0
	if q.Has("limit") {
		limit, err = strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			return f, 0, 0, badInput
		}
	}
	if q.Has("offset") {
		offset, err = strconv.Atoi(q.Get("offset"))
		if err != nil || offset < 0 || offset > 100000 {
			return f, 0, 0, badInput
		}
	}
	return f, limit, offset, nil
}

func smartQuery(ctx context.Context, db queryer, p smartActor, rawQuery string) (any, error) {
	f, limit, offset, err := smartParse(rawQuery)
	if err != nil {
		return nil, err
	}
	// Fixed sort expressions, never interpolate user-controlled SQL.
	order := map[string]string{"due": "due_at asc nulls last,id", "oldest": "created_at asc,id", "newest": "created_at desc,id", "title": "card_search_fold(title),id", "longest": "days_in_list desc nulls last,id"}[f.Sort]
	var raw []byte
	err = db.QueryRowContext(ctx, smartVisible+`
 , located as materialized (
 select c.id,c.code,c.title,v.id board_id,v.title board,l.id list_id,l.title list,
 coalesce(u.name,ap.name,'') assignee,c.assignee_user_id assignee_id,c.assignee_agent_id,
 coalesce(rv.reviewer_name,'') reviewer,c.due_at,c.created_at,coalesce(c.color,'') color,c.icon,c.icon_color,c.priority,c.is_completed,
 `+smartStatus+` status,
 case when e.to_list_id=l.id and not(e.kind='import' and (e.from_list_id is null or e.from_list_id=e.to_list_id))
       and e.occurred_at<=statement_timestamp() then e.occurred_at end entered_at
 from visible v join lists l on l.board_id=v.id join cards c on c.list_id=l.id
 left join users u on u.id=c.assignee_user_id left join agent_profiles ap on ap.id=c.assignee_agent_id
 left join card_review_requests rv on rv.card_id=c.id and rv.closed_at is null and rv.board_id=v.id and rv.list_id=l.id
 left join lateral (
 select e.to_list_id,e.from_list_id,e.kind,e.occurred_at from card_list_events e
 where e.card_id=c.id and e.board_id=v.id and e.kind<>'reorder' order by e.id desc limit 1
 ) e on true
 where c.archived_at is null
 and (cardinality($5::bigint[])=0 or v.id=any($5))
 and (cardinality($6::bigint[])=0 or l.id=any($6))
 and ($7='any'
 or $7='me' and (case when $2=0 then c.assignee_user_id=$1 else $4<>0 and c.assignee_agent_id=$4 end)
 or $7='reviewer_me' and (case when $2=0 then rv.reviewer_user_id=$1 else $4<>0 and rv.reviewer_profile_id=$4 end)
 or $7='unassigned' and c.assignee_user_id is null and c.assignee_agent_id is null
 or $7='selected' and (c.assignee_user_id=any($8::bigint[]) or c.assignee_agent_id=any($9::bigint[])))
 and ($10='any' or $10='overdue' and c.due_at<statement_timestamp() or $10='week' and c.due_at>=statement_timestamp() and c.due_at<=statement_timestamp()+interval '7 days' or $10='none' and c.due_at is null)
 and ($11='any' or $11='open' and not c.is_completed or $11='done' and c.is_completed)
 and ($12='' or $12='none' and coalesce(c.color,'')='' or lower(c.color)=$12)
 and ($13='' or strpos(card_search_fold(c.title),card_search_fold($13))>0 or strpos(card_search_fold(c.code),card_search_fold($13))>0 or strpos(card_search_fold(c.description),card_search_fold($13))>0)
 ), candidates as materialized (
 select *,floor(extract(epoch from statement_timestamp()-entered_at)/86400)::int days_in_list from located
 where $14='any' or status=$14
 ), matched as materialized (select * from candidates where $15=0 or days_in_list >= $15),
 page as (select * from matched order by `+order+` limit $16 offset $17)
 select jsonb_build_object(
 'cards',coalesce((select jsonb_agg(to_jsonb(page) order by `+order+`) from page),'[]'),
 'total',(select count(*) from matched),
 'unknown_age',(select count(*) from candidates where $15>0 and days_in_list is null),
 'limit',$16::int,'offset',$17::int
 )`, p.uid, p.agentID, p.all, p.profileID, f.BoardIDs, f.ListIDs, f.Assignee, f.UserIDs, f.AgentIDs, f.Due, f.Completion, f.Color, f.Text, f.Status, f.MinDays, limit, offset).Scan(&raw)
	return json.RawMessage(raw), err
}
