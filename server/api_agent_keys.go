package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// Only hashes of high-entropy credentials and request fingerprints are stored.
// No copies of task contents are retained for retries or human activity history.
const agentSchema = `
create table if not exists agent_keys (
    id bigserial primary key,
    user_id bigint not null references users(id) on delete cascade,
    name text not null check (length(name) between 1 and 80),
    token_hash bytea unique not null,
    can_write boolean not null default false,
    create_boards boolean not null default false check (not create_boards or can_write),
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    last_used_at timestamptz,
    revoked_at timestamptz
);
create index if not exists agent_keys_user_idx on agent_keys(user_id);
create table if not exists agent_boards (
    agent_id bigint not null references agent_keys(id) on delete cascade,
    board_id bigint not null references boards(id) on delete cascade,
    primary key(agent_id, board_id)
);
create index if not exists agent_boards_board_idx on agent_boards(board_id);
create table if not exists agent_actions (
    id bigserial primary key,
    agent_id bigint not null references agent_keys(id) on delete cascade,
    key_hash bytea not null,
    request_hash bytea not null,
    action text not null,
    board_id bigint not null,
    resource_id bigint not null,
    created_at timestamptz not null default now(),
    unique(agent_id,key_hash)
);
create index if not exists agent_actions_agent_idx on agent_actions(agent_id,id desc);
`

const agentGrantSchema = `
-- Existing keys keep both their expiry and their original selected-board scope.
alter table agent_keys add column if not exists all_boards boolean not null default false;
alter table agent_keys alter column expires_at drop not null;
alter table agent_keys add column if not exists grant_revision bigint not null default 1 check (grant_revision > 0);
`

type agentKey struct {
	ID                     int64      `json:"id"`
	Name                   string     `json:"name"`
	Permissions            []string   `json:"permissions"`
	BoardIDs               []int64    `json:"board_ids"`
	CreatedAt              time.Time  `json:"created_at"`
	ExpiresAt              *time.Time `json:"expires_at"`
	NeverExpires           bool       `json:"never_expires"`
	AllBoards              bool       `json:"all_boards"`
	AllowOwnerComments     bool       `json:"allow_owner_comments"`
	AllowCommentEdits      bool       `json:"allow_comment_edits"`
	LastUsedAt             *time.Time `json:"last_used_at,omitempty"`
	ownerID, grantRevision int64
	write, createBoards    bool
}

const agentSelect = `select k.id, k.name, k.user_id, k.can_write, k.create_boards, k.created_at, k.expires_at, k.last_used_at, k.all_boards, k.grant_revision, k.allow_owner_comments,k.allow_comment_edits,
    coalesce((select json_agg(board_id order by board_id) from agent_boards where agent_id=k.id), '[]')
    from agent_keys k`

func scanAgent(row interface{ Scan(...any) error }) (agentKey, error) {
	var k agentKey
	var boards []byte
	if err := row.Scan(&k.ID, &k.Name, &k.ownerID, &k.write, &k.createBoards, &k.CreatedAt, &k.ExpiresAt, &k.LastUsedAt, &k.AllBoards, &k.grantRevision, &k.AllowOwnerComments, &k.AllowCommentEdits, &boards); err != nil {
		return k, err
	}
	k.NeverExpires = k.ExpiresAt == nil
	k.Permissions = []string{"read"}
	if k.write {
		k.Permissions = append(k.Permissions, "write")
	}
	if k.createBoards {
		k.Permissions = append(k.Permissions, "create_boards")
	}
	return k, json.Unmarshal(boards, &k.BoardIDs)
}

type managedAgent struct {
	agentKey
	Revision int64 `json:"grant_revision"`
}

func managementAgent(k agentKey) managedAgent {
	return managedAgent{agentKey: k, Revision: k.grantRevision}
}

func (a *api) manageAgents(w http.ResponseWriter, r *http.Request) {
	// This surface never uses bearer credentials, even on a mixed request.
	w.Header().Set("Cache-Control", "no-store")
	u, err := a.currentUser(r)
	if err != nil || len(r.Header.Values("Authorization")) != 0 {
		agentFailure(w, problem(401, "session_required", "Sign in to manage agents."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	status := 200
	var out any
	switch r.Method {
	case "POST":
		status = 201
		if !a.allow(agentNumber(u.ID), "issue-agent", 20, time.Minute) {
			err = tooMany
			break
		}
		var body []byte
		body, err = agentBody(w, r)
		if err == nil {
			out, err = a.issueAgent(ctx, u.ID, body)
		}
	case "PATCH":
		id, e := parseID(r.PathValue("id"))
		if e != nil || id <= 0 || r.URL.RawQuery != "" {
			err = badInput
			break
		}
		if !a.allow(agentNumber(u.ID), "edit-agent", 20, time.Minute) {
			err = tooMany
			break
		}
		var body []byte
		body, err = agentBody(w, r)
		if err == nil {
			out, err = a.updateAgentGrant(ctx, u.ID, id, body)
		}
	case "DELETE":
		id, e := parseID(r.PathValue("id"))
		if e != nil || id <= 0 {
			err = badInput
			break
		}
		var res sql.Result
		res, err = a.store.db.ExecContext(ctx, `update agent_keys set revoked_at=now() where id=$1 and user_id=$2 and revoked_at is null`, id, u.ID)
		if err == nil {
			if n, _ := res.RowsAffected(); n != 1 {
				err = missing
			}
		}
		out = map[string]bool{"ok": true}
	default:
		if r.URL.Path == "/api/me/agents/audit" {
			out, err = a.agentAudit(ctx, u.ID)
		} else {
			out, err = a.listAgents(ctx, u.ID)
		}
	}
	if err != nil {
		agentFailure(w, err)
		return
	}
	writeJSON(w, status, out)
}

func (a *api) issueAgent(ctx context.Context, owner int64, body []byte) (any, error) {
	var req struct {
		Name               string  `json:"name"`
		BoardIDs           []int64 `json:"board_ids"`
		Write              bool    `json:"write"`
		CreateBoards       bool    `json:"create_boards"`
		ExpiresDays        *int    `json:"expires_days"`
		NeverExpires       bool    `json:"never_expires"`
		AllBoards          bool    `json:"all_boards"`
		AllowOwnerComments bool    `json:"allow_owner_comments"`
		AllowCommentEdits  bool    `json:"allow_comment_edits"`
	}
	if err := agentDecode(body, &req); err != nil {
		return nil, err
	}
	days := 30
	if req.ExpiresDays != nil {
		if req.NeverExpires {
			return nil, badInput
		}
		days = *req.ExpiresDays
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || utf8.RuneCountInString(req.Name) > 80 || strings.ContainsAny(req.Name, "\r\n") ||
		days < 1 || days > 365 || len(req.BoardIDs) > 100 ||
		(!req.CreateBoards && !req.AllBoards && len(req.BoardIDs) == 0) ||
		(req.AllBoards && len(req.BoardIDs) != 0) || ((req.CreateBoards || req.AllowOwnerComments || req.AllowCommentEdits) && !req.Write) {
		return nil, badInput
	}
	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var verified bool
	if err = tx.QueryRowContext(ctx, "select email_verified from users where id=$1 and is_active for update", owner).Scan(&verified); err != nil {
		return nil, err
	}
	if !verified {
		return nil, forbidden
	}
	var active int
	if err = tx.QueryRowContext(ctx, "select count(*) from agent_keys where user_id=$1 and revoked_at is null and (expires_at is null or expires_at>now())", owner).Scan(&active); err != nil {
		return nil, err
	}
	if active >= 30 {
		return nil, problem(409, "agent_limit", "Revoke an existing key first.")
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return nil, err
	}
	token := "tla_" + base64.RawURLEncoding.EncodeToString(secret)
	digest := sha256.Sum256([]byte(token))
	var id int64
	err = tx.QueryRowContext(ctx, `insert into agent_keys(user_id,name,token_hash,can_write,create_boards,expires_at,all_boards,allow_owner_comments,allow_comment_edits)
        values($1,$2,$3,$4,$5,case when $7::boolean then null else now()+make_interval(days=>$6::int) end,$8,$9,$10)
        returning id`, owner, req.Name, digest[:], req.Write, req.CreateBoards, days, req.NeverExpires, req.AllBoards, req.AllowOwnerComments, req.AllowCommentEdits).Scan(&id)
	if err != nil {
		return nil, err
	}
	seen := make(map[int64]bool)
	for _, bid := range req.BoardIDs {
		if bid <= 0 || seen[bid] {
			return nil, badInput
		}
		seen[bid] = true
		ok, err := canAccessBoard(ctx, tx, owner, bid)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, forbidden
		}
		if _, err = tx.ExecContext(ctx, "insert into agent_boards(agent_id,board_id) values ($1,$2)", id, bid); err != nil {
			return nil, err
		}
	}
	k, err := scanAgent(tx.QueryRowContext(ctx, agentSelect+" where k.id=$1", id))
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return map[string]any{"token": token, "agent": managementAgent(k)}, nil
}

func (a *api) listAgents(ctx context.Context, owner int64) ([]managedAgent, error) {
	rows, err := a.store.db.QueryContext(ctx, agentSelect+" where k.user_id=$1 and k.revoked_at is null and (k.expires_at is null or k.expires_at>now()) order by k.id desc", owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []managedAgent{}
	for rows.Next() {
		k, err := scanAgent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, managementAgent(k))
	}
	return out, rows.Err()
}

func (a *api) agentAudit(ctx context.Context, owner int64) (any, error) {
	type item struct {
		AgentID    int64     `json:"agent_id"`
		Name       string    `json:"name"`
		Action     string    `json:"action"`
		BoardID    int64     `json:"board_id"`
		ResourceID int64     `json:"resource_id"`
		CreatedAt  time.Time `json:"created_at"`
	}
	rows, err := a.store.db.QueryContext(ctx, `select k.id,k.name,x.action,x.board_id,x.resource_id,x.created_at
        from agent_actions x join agent_keys k on k.id=x.agent_id where k.user_id=$1 order by x.id desc limit 50`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []item{}
	for rows.Next() {
		var x item
		if err := rows.Scan(&x.AgentID, &x.Name, &x.Action, &x.BoardID, &x.ResourceID, &x.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// Both explicit and dynamic grants remain limited to the issuer's current
// board rights. Use the same check for ID and reference lookups.
func agentCanAccessBoard(ctx context.Context, db queryer, k agentKey, boardID int64) (bool, error) {
	if !k.AllBoards {
		var granted bool
		err := db.QueryRowContext(ctx, "select exists(select 1 from agent_boards where agent_id=$1 and board_id=$2)", k.ID, boardID).Scan(&granted)
		if err != nil || !granted {
			return false, err
		}
	}
	return canAccessBoard(ctx, db, k.ownerID, boardID)
}
