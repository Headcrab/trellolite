package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"
)

// The two IDs occupy distinct namespaces. Omitting both preserves the
// assignee; zero clears it. Setting either positive ID replaces both fields.
type assignmentInput struct {
	AssigneeID  *int64  `json:"assignee_id"`
	AgentID     *int64  `json:"assignee_agent_id"`
	RequestedAt *string `json:"requested_at"`
}

func (in assignmentInput) empty() bool {
	return in.AssigneeID == nil && in.AgentID == nil && in.RequestedAt == nil
}

func idValue(v *int64) int64 {
	if v == nil {
		return 0
	}
	return *v
}

func (in assignmentInput) parse() (sql.NullTime, error) {
	var date sql.NullTime
	uid, aid := idValue(in.AssigneeID), idValue(in.AgentID)
	if uid < 0 || aid < 0 || (uid > 0 && aid > 0) {
		return date, problem(400, "invalid_assignee", "Select one person or one agent.")
	}
	if in.RequestedAt != nil && *in.RequestedAt != "" {
		t, err := time.Parse(time.RFC3339, *in.RequestedAt)
		if err != nil || t.UTC().Year() < 1 || t.UTC().Year() > 9999 {
			return date, problem(400, "invalid_requested_at", "Use an RFC3339 timestamp with timezone.")
		}
		date = sql.NullTime{Time: t.UTC().Truncate(time.Microsecond), Valid: true}
	}
	return date, nil
}

var invalidRecipient = problem(400, "invalid_assignee", "Select an active, verified member or a designated agent with current board access.")

// Agents receive mail at the account owner's explicitly configured contact,
// not at a key name, a card field, a request header or a submitted recipient.
// Every lookup checks current board eligibility and the agent's linked grant.
func assignmentRecipient(ctx context.Context, db queryer, bid, uid, aid int64) (string, error) {
	var email string
	var err error
	switch {
	case aid > 0 && uid == 0:
		err = db.QueryRowContext(ctx, `select p.email from board_agent_directory d
            join agent_profiles p on p.id=d.id where d.board_id=$1 and d.id=$2`, bid, aid).Scan(&email)
	case uid > 0 && aid == 0:
		allowed, e := canAccessBoard(ctx, db, uid, bid)
		if e != nil {
			return "", e
		}
		if !allowed {
			return "", invalidRecipient
		}
		err = db.QueryRowContext(ctx, "select email from users where id=$1 and is_active and email_verified", uid).Scan(&email)
	default:
		return "", invalidRecipient
	}
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !safeMailbox(email)) {
		return "", invalidRecipient
	}
	return email, err
}

// Serialize on the card and compare its persisted identity, not the incoming
// JSON. The change and outbox row commit together for browser and agent API.
// Only the owner import can fill empty historical fields without a new alert.
func (in assignmentInput) apply(ctx context.Context, tx *sql.Tx, bid, cid int64, historical bool) (bool, error) {
	if in.empty() {
		return false, nil
	}
	date, err := in.parse()
	if err != nil {
		return false, err
	}
	var oldUser, oldAgent int64
	var oldDate sql.NullTime
	err = tx.QueryRowContext(ctx, `select coalesce(c.assignee_user_id,0),coalesce(c.assignee_agent_id,0),c.requested_at
        from cards c join lists l on l.id=c.list_id where c.id=$1 and l.board_id=$2 for update of c for share of l`, cid, bid).Scan(&oldUser, &oldAgent, &oldDate)
	if err != nil {
		return false, err
	}
	uid, aid := idValue(in.AssigneeID), idValue(in.AgentID)
	if in.AssigneeID == nil && in.AgentID == nil {
		uid, aid = oldUser, oldAgent
	}
	if in.RequestedAt == nil {
		date = oldDate
	}
	change := oldUser != uid || oldAgent != aid
	dateChange := oldDate.Valid != date.Valid || !oldDate.Time.Equal(date.Time)
	if !change && !dateChange {
		return false, nil
	}
	if historical && ((change && (oldUser != 0 || oldAgent != 0)) || (dateChange && oldDate.Valid)) {
		return false, problem(409, "import_conflict", "An existing assignee or request date would be overwritten.")
	}
	var email string
	if change && (uid > 0 || aid > 0) {
		email, err = assignmentRecipient(ctx, tx, bid, uid, aid)
		if err != nil {
			return false, err
		}
	}
	_, err = tx.ExecContext(ctx, `update cards set assignee_user_id=nullif($1::bigint,0),
        assignee_agent_id=nullif($2::bigint,0),requested_at=$3 where id=$4`, uid, aid, date, cid)
	if err != nil {
		return false, err
	}
	if !change || historical {
		return true, nil
	}
	_, err = tx.ExecContext(ctx, `update assignment_outbox set status='cancelled',finished_at=now()
        where card_id=$1 and status='pending'`, cid)
	if err != nil {
		return false, err
	}
	if email != "" {
		digest := sha256.Sum256([]byte(email))
		_, err = tx.ExecContext(ctx, `insert into assignment_outbox(card_id,board_id,user_id,profile_id,recipient_hash)
            values($1,$2,nullif($3::bigint,0),nullif($4::bigint,0),$5)`, cid, bid, uid, aid, digest[:])
	}
	return true, err
}

type historicalCard struct {
	Code string `json:"code"`
	assignmentInput
}

func (a *api) importAssignments(ctx context.Context, owner int64, body []byte) (any, error) {
	var in struct {
		Cards []historicalCard `json:"cards"`
	}
	if agentDecode(body, &in) != nil || len(in.Cards) == 0 || len(in.Cards) > 100 {
		return nil, badInput
	}
	for i, c := range in.Cards {
		if !cardCodeFormat.MatchString(c.Code) || (idValue(c.AgentID) <= 0 && idValue(c.AssigneeID) <= 0) ||
			(c.RequestedAt != nil && *c.RequestedAt == "") {
			return nil, badInput
		}
		in.Cards[i].Code = strings.ToUpper(c.Code)
	}
	slices.SortFunc(in.Cards, func(a, b historicalCard) int { return strings.Compare(a.Code, b.Code) })
	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	updated := map[int64]int64{}
	for i, c := range in.Cards {
		if i > 0 && in.Cards[i-1].Code == c.Code {
			return nil, badInput
		}
		var cid, bid int64
		err = tx.QueryRowContext(ctx, `select c.id,b.id from cards c join lists l on l.id=c.list_id
            join boards b on b.id=l.board_id where c.code=$1 and b.created_by=$2
            for share of b,l for update of c`, c.Code, owner).Scan(&cid, &bid)
		if err != nil {
			return nil, err
		}
		changed, e := c.apply(ctx, tx, bid, cid, true)
		if e != nil {
			return nil, e
		}
		if changed {
			updated[cid] = bid
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	for cid, bid := range updated {
		a.bus.Publish(Event{Type: "card.updated", Entity: "card", BoardID: bid, Payload: map[string]any{"id": cid}})
	}
	return map[string]int{"updated": len(updated)}, nil
}

// A board change must not carry an out-of-scope assignment to its new
// audience. Check the entire moved tree (or list) within the move transaction.
var ineligibleAssignee = problem(409, "ineligible_assignee", "Clear assignees without access to the destination first.")

func checkMovedAssignments(ctx context.Context, tx *sql.Tx, bid, list, root int64) error {
	const moved = `with recursive moved(id) as (
        select id from cards where list_id=$1 and ($2::bigint=0 or id=$2)
        union select c.id from cards c join moved m on c.parent_card_id=m.id where c.list_id=$1 and $2<>0
    ) `
	rows, err := tx.QueryContext(ctx, moved+`select distinct coalesce(c.assignee_user_id,0),coalesce(c.assignee_agent_id,0)
        from moved m join cards c on c.id=m.id where c.assignee_user_id is not null or c.assignee_agent_id is not null`, list, root)
	if err != nil {
		return err
	}
	defer rows.Close()
	var recipients [][2]int64
	for rows.Next() {
		var ids [2]int64
		if err = rows.Scan(&ids[0], &ids[1]); err != nil {
			return err
		}
		recipients = append(recipients, ids)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, ids := range recipients {
		if _, e := assignmentRecipient(ctx, tx, bid, ids[0], ids[1]); e != nil {
			if errors.Is(e, invalidRecipient) {
				return ineligibleAssignee
			}
			return e
		}
	}
	if len(recipients) > 0 {
		_, err = tx.ExecContext(ctx, moved+`update assignment_outbox set board_id=$3 where status='pending' and card_id in(select id from moved)`, list, root, bid)
	}
	return err
}
