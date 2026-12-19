package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
)

type reviewState struct {
	Creator     string     `json:"creator,omitempty"`
	CreatorKind string     `json:"creator_kind,omitempty"`
	Reviewer    string     `json:"reviewer,omitempty"`
	RequestedAt *time.Time `json:"review_requested_at,omitempty"`
	CanRequest  bool       `json:"can_request"`
	Reason      string     `json:"reason,omitempty"`
}

type reviewCaller struct {
	uid int64
	key *agentKey
}

func (p reviewCaller) access(ctx context.Context, tx *sql.Tx, board int64) (bool, error) {
	if p.key != nil {
		return agentCanAccessBoard(ctx, tx, *p.key, board)
	}
	return canAccessBoard(ctx, tx, p.uid, board)
}

// No client-chosen board, reviewer or identity. A write resolves and locks
// current source/destination before transitioning; a rejected transfer has no side effects.
func reviewCard(ctx context.Context, tx *sql.Tx, cid, bid int64, p reviewCaller, submit bool) (reviewState, error) {
	var r reviewState
	ok, err := p.access(ctx, tx, bid)
	if err != nil {
		return r, err
	}
	if !ok {
		return r, forbidden
	}
	q := `select l.id,coalesce(c.assignee_user_id,0),coalesce(c.assignee_agent_id,0),coalesce(s.origin_board_id,0),
   coalesce(s.kind,''),coalesce(s.label,''),coalesce(s.user_id,0),coalesce(s.profile_id,0),coalesce(v.reviewer_name,''),v.requested_at
   from cards c join lists l on l.id=c.list_id left join card_creators s on s.card_id=c.id
   left join card_review_requests v on v.card_id=c.id and v.closed_at is null and v.board_id=l.board_id and v.list_id=l.id
   where c.id=$1 and l.board_id=$2`
	if submit {
		q += " for update of c,l"
	}
	var list, au, aa, origin, cu, ca int64
	var kind, label string
	err = tx.QueryRowContext(ctx, q, cid, bid).Scan(&list, &au, &aa, &origin, &kind, &label, &cu, &ca, &r.Reviewer, &r.RequestedAt)
	if err != nil {
		return r, err
	}
	if origin != 0 && origin != bid {
		ok, err = p.access(ctx, tx, origin)
		if err != nil {
			return r, err
		}
		if !ok {
			kind = ""
			label = ""
			cu = 0
			ca = 0
		}
	}
	r.Creator, r.CreatorKind = label, kind
	mine := p.key == nil && au > 0 && au == p.uid
	if p.key != nil && p.key.write && aa > 0 {
		err = tx.QueryRowContext(ctx, `select exists(select from agent_keys k join board_agent_directory d on d.id=k.profile_id and d.board_id=$3
    where k.id=$1 and k.user_id=$2 and k.profile_id=$4)`, p.key.ID, p.key.ownerID, bid, aa).Scan(&mine)
		if err != nil {
			return r, err
		}
	}
	if !mine {
		if submit {
			return r, forbidden
		}
		return r, nil
	}
	if r.RequestedAt != nil {
		if submit {
			return r, conflict
		}
		return r, nil
	}
	reject := func(reason string) (reviewState, error) {
		r.Reason = reason
		if submit {
			return r, problem(409, reason, "Review cannot be requested in the current state.")
		}
		return r, nil
	}
	if cu == 0 && ca == 0 {
		return reject("review_no_recipient")
	}
	// Use the existing board eligibility rule. The address never leaves this check;
	// the executor remains assigned and this separate handoff does not send assignment mail.
	if _, err = assignmentRecipient(ctx, tx, bid, cu, ca); err != nil {
		if errors.Is(err, invalidRecipient) {
			return reject("review_no_recipient")
		}
		return r, err
	}
	sqlLists := "select id,title from lists where board_id=$1 order by id"
	if submit {
		sqlLists += " for share"
	}
	rows, err := tx.QueryContext(ctx, sqlLists, bid)
	if err != nil {
		return r, err
	}
	var targets []int64
	for rows.Next() {
		var id int64
		var title string
		if err = rows.Scan(&id, &title); err != nil {
			rows.Close()
			return r, err
		}
		switch strings.ToLower(strings.TrimSpace(title)) {
		case "review", "in review", "на проверке", "на проверку", "проверка":
			targets = append(targets, id)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return r, err
	}
	if len(targets) != 1 {
		return reject("review_column")
	}
	if !submit {
		r.CanRequest = true
		return r, nil
	}
	if list != targets[0] {
		if err = moveCardTx(ctx, tx, cid, list, targets[0], 1<<31-1); err != nil {
			return r, err
		}
	}
	err = tx.QueryRowContext(ctx, `insert into card_review_requests(card_id,board_id,list_id,executor_user_id,executor_profile_id,reviewer_name,reviewer_user_id,reviewer_profile_id)
 values($1,$2,$3,nullif($4::bigint,0),nullif($5::bigint,0),$6,nullif($7::bigint,0),nullif($8::bigint,0)) returning requested_at`, cid, bid, targets[0], au, aa, label, cu, ca).Scan(&r.RequestedAt)
	r.Reviewer = label
	return r, err
}
func (a *api) handleReview(w http.ResponseWriter, r *http.Request, s boardScope) {
	w.Header().Set("Cache-Control", "private, no-store")
	submit := r.Method == http.MethodPost
	if submit {
		var input struct{}
		if err := readJSON(w, r, &input); err != nil {
			agentFailure(w, badInput)
			return
		}
	}
	ctx := r.Context()
	opts := &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead}
	if submit {
		opts = &sql.TxOptions{Isolation: sql.LevelSerializable}
	}
	tx, err := a.store.db.BeginTx(ctx, opts)
	if err != nil {
		agentFailure(w, err)
		return
	}
	defer tx.Rollback()
	if submit {
		var id int64
		err = tx.QueryRowContext(ctx, "select id from boards where id=$1 for update", s.boardID).Scan(&id)
		if err == nil {
			err = setHistoryActor(ctx, tx, historyActor{"human", actorName(s.user), s.user.ID, 0})
		}
		if err != nil {
			agentFailure(w, err)
			return
		}
	}
	state, err := reviewCard(ctx, tx, s.id, s.boardID, reviewCaller{uid: s.user.ID}, submit)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		agentFailure(w, err)
		return
	}
	if submit {
		a.bus.Publish(Event{Type: "card.updated", Entity: "card", BoardID: s.boardID, Payload: map[string]int64{"id": s.id}})
	}
	writeJSON(w, 200, state)
}
