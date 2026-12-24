package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgconn"
)

type agentError struct {
	status  int
	Code    string `json:"code"`
	Message string `json:"error"`
}

func (e *agentError) Error() string                        { return e.Message }
func problem(status int, code, message string) *agentError { return &agentError{status, code, message} }

var (
	badInput        = problem(400, "invalid_input", "Check the request fields and IDs.")
	noBearer        = problem(401, "invalid_token", "A valid agent bearer token is required.")
	forbidden       = problem(403, "forbidden", "This operation is outside the current grant.")
	missing         = problem(404, "not_found", "The resource is no longer available.")
	tooMany         = problem(429, "rate_limit", "Too many requests. Retry later.")
	conflict        = problem(409, "conflict", "The board changed. Refresh its state and retry.")
	agentKeyPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]{8,128}$`)
)

func agentFailure(w http.ResponseWriter, err error) {
	var p *agentError
	var dbErr *pgconn.PgError
	switch {
	case errors.As(err, &p):
	case errors.Is(err, sql.ErrNoRows), errors.Is(err, ErrNotFound):
		p = missing
	case errors.As(err, &dbErr) && (dbErr.Code == "40001" || dbErr.Code == "40P01" || dbErr.Code == "23503"):
		p = conflict
	default:
		p = problem(500, "internal_error", "Request could not be completed.")
	}
	if p == tooMany {
		w.Header().Set("Retry-After", "60")
	}
	if p == noBearer {
		w.Header().Set("WWW-Authenticate", `Bearer realm="TrelloLite"`)
	}
	writeJSON(w, p.status, p)
}

func agentNumber(n int64) string { return strconv.FormatInt(n, 10) }

// Decode a single bounded JSON object. Canonicalize field order for retries;
// UseNumber avoids rounding 64-bit IDs while calculating the fingerprint.
func agentBody(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return nil, badInput
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 128<<10))
	if err != nil || !utf8.Valid(raw) {
		return nil, badInput
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var obj map[string]any
	if d.Decode(&obj) != nil || obj == nil || d.Decode(new(any)) != io.EOF {
		return nil, badInput
	}
	for _, v := range obj {
		if v == nil {
			return nil, badInput
		}
		if s, ok := v.(string); ok && strings.ContainsRune(s, 0) {
			return nil, badInput
		}
	}
	return json.Marshal(obj)
}

func agentDecode(body []byte, out any) error {
	d := json.NewDecoder(bytes.NewReader(body))
	d.DisallowUnknownFields()
	if d.Decode(out) != nil {
		return badInput
	}
	return nil
}

type agentOp struct {
	action string
	kind   boardResource
	status int
}

type agentCall struct {
	ctx context.Context
	tx  *sql.Tx
	agentOp
	key                        agentKey
	id, boardID, listID        int64
	movedIndex                 int
	parentChanged              bool
	transferDest, archiveCount int64
}

func (a *api) agentRoutes(mux *http.ServeMux) {
	for _, route := range []string{"GET /api/me/agents", "POST /api/me/agents", "PATCH /api/me/agents/{id}", "DELETE /api/me/agents/{id}", "GET /api/me/agents/audit"} {
		mux.HandleFunc(route, a.manageAgents)
	}
	// Deliberate allowlist: no session, admin, destructive or public-share
	// handlers can ever be reached through bearer authentication.
	for route, op := range map[string]agentOp{
		"GET /api/v1/smart-folders":         {smartPresetsAction, -1, 200},
		"GET /api/v1/smart-folders/options": {smartOptionsAction, -1, 200},
		"GET /api/v1/smart-folders/cards":   {smartCardsAction, -1, 200},
		"GET /api/v1/card-search":           {agentWorkspaceCardSearch, -1, 200},
		"GET /api/v1/card-refs/{code}":      {"card.ref", -1, 200},
		"GET /api/v1/me/sidebar":            {"sidebar", -1, 200},
		"POST /api/v1/me/sidebar":           {"sidebar.updated", -1, 200},
		"GET /api/v1/me":                    {"me", -1, 200},
		"GET /api/v1/boards":                {"boards", -1, 200},
		"GET /api/v1/boards/{id}":           {"board", boardResourceID, 200},
		"PATCH /api/v1/boards/{id}":         {"board.updated", boardResourceID, 200},
		"GET /api/v1/boards/{id}/agents":    {"agents", boardResourceID, 200},
		"GET /api/v1/boards/{id}/members":   {"members", boardResourceID, 200},
		"GET /api/v1/boards/{id}/cards":     {"search", boardResourceID, 200},
		"GET /api/v1/cards/{id}/review":     {"review", cardResourceID, 200},
		"POST /api/v1/cards/{id}/review":    {"card.review_requested", cardResourceID, 200},
		"GET /api/v1/cards/{id}":            {"card", cardResourceID, 200},
		"GET /api/v1/cards/{id}/comments":   {"comments", cardResourceID, 200},
		"POST /api/v1/boards":               {"board.created", -1, 201},
		"POST /api/v1/boards/{id}/lists":    {"list.created", boardResourceID, 201},
		"PATCH /api/v1/lists/{id}":          {"list.updated", listResourceID, 200},
		"POST /api/v1/lists/{id}/move":      {"list.moved", listResourceID, 200},
		"POST /api/v1/lists/{id}/cards":     {"card.created", listResourceID, 201},
		"PATCH /api/v1/cards/{id}":          {"card.updated", cardResourceID, 200},
		"POST /api/v1/cards/{id}/move":      {"card.moved", cardResourceID, 200},
		"POST /api/v1/cards/{id}/parent":    {"card.parent_changed", cardResourceID, 200},
		"PATCH /api/v1/comments/{id}":       {"comment.updated", commentResourceID, 200},
		"POST /api/v1/cards/{id}/comments":  {"comment.created", cardResourceID, 201},
	} {
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			if op.action == agentWorkspaceCardSearch {
				w.Header().Set("Cache-Control", "private, no-store")
			}
			if err := a.serveAgent(w, r, op); err != nil {
				agentFailure(w, err)
			}
		})
	}
}

func agentBearer(r *http.Request) ([32]byte, error) {
	auth := strings.Fields(r.Header.Get("Authorization"))
	if len(auth) != 2 || len(r.Header.Values("Authorization")) != 1 || !strings.EqualFold(auth[0], "Bearer") || !strings.HasPrefix(auth[1], "tla_") || len(auth[1]) != 47 {
		return [32]byte{}, noBearer
	}
	return sha256.Sum256([]byte(auth[1])), nil
}

// Writers lock the key before looking up a receipt. A concurrent retry waits
// for the first commit; key updates and revocation acquire the same lock.
func loadAgentCredential(ctx context.Context, tx *sql.Tx, digest [32]byte, write bool) (agentKey, error) {
	query := agentSelect + ` join users u on u.id=k.user_id
        where k.token_hash=$1 and k.revoked_at is null and (k.expires_at is null or k.expires_at>now()) and u.is_active and u.email_verified`
	if write {
		query += " for update of k"
	}
	k, err := scanAgent(tx.QueryRowContext(ctx, query, digest[:]))
	if errors.Is(err, sql.ErrNoRows) {
		return k, noBearer
	}
	return k, err
}

func (a *api) touchAgent(ctx context.Context, k agentKey) {
	if k.LastUsedAt == nil || time.Since(*k.LastUsedAt) > time.Minute {
		_, _ = a.store.db.ExecContext(ctx, "update agent_keys set last_used_at=now() where id=$1 and (last_used_at is null or last_used_at<now()-interval '1 minute')", k.ID)
	}
}

func (a *api) serveAgent(w http.ResponseWriter, r *http.Request, op agentOp) error {
	digest, err := agentBearer(r)
	if err != nil {
		return err
	}
	if op.action != "search" && op.action != "card.history" && op.action != agentWorkspaceCardSearch && op.action != smartCardsAction && !isAgentAnalytics(op.action) && r.URL.RawQuery != "" {
		return badInput
	}
	write := r.Method == "POST" || r.Method == "PATCH"
	timeout := 12 * time.Second
	if op.action == agentWorkspaceCardSearch {
		timeout = 3 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	options := &sql.TxOptions{}
	if op.action == "card.review_requested" || op.action == "sidebar.updated" {
		options.Isolation = sql.LevelSerializable
	}
	if !write {
		options = &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}
	} else if op.kind == lifecycleResourceID {
		options.Isolation = sql.LevelSerializable
	}
	tx, err := a.store.db.BeginTx(ctx, options)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	k, err := loadAgentCredential(ctx, tx, digest, write)
	if err != nil {
		return err
	}
	if !a.allow(agentNumber(k.ID), "agent-api", 300, time.Minute) ||
		(op.action == agentWorkspaceCardSearch && !a.allow(agentNumber(k.ownerID), "agent-workspace-search", 120, time.Minute)) {
		return tooMany
	}
	if (op.action == smartCardsAction || op.action == smartOptionsAction) && !a.allow(agentNumber(k.ownerID), "agent-smart-folders", 120, time.Minute) {
		return tooMany
	}
	if isAgentAnalytics(op.action) && !a.allow(agentNumber(k.ownerID), "agent-analytics", 30, time.Minute) {
		return tooMany
	}
	c := agentCall{ctx: ctx, tx: tx, key: k, agentOp: op}
	if op.kind != -1 {
		if c.id, err = parseID(r.PathValue("id")); err != nil || c.id <= 0 {
			return badInput
		}
	}
	var out any
	var replay bool
	if write {
		if !k.write || (op.action == "comment.updated" && !k.AllowCommentEdits) || (op.action == "board.created" && !k.createBoards) {
			return forbidden
		}
		key := r.Header.Get("Idempotency-Key")
		if !agentKeyPattern.MatchString(key) || len(r.Header.Values("Idempotency-Key")) != 1 {
			return problem(400, "invalid_idempotency_key", "Provide a unique Idempotency-Key (8-128 letters, digits, dot, colon, hyphen or underscore).")
		}
		body, e := agentBody(w, r)
		if e != nil {
			return e
		}
		out, replay, err = c.mutate(key, body)
	} else {
		if err = c.scope(false); err != nil {
			return err
		}
		out, err = c.read(r)
	}
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if replay {
		w.Header().Set("Idempotency-Replayed", "true")
	} else if write {
		c.publish(a.bus, out)
	}
	a.touchAgent(ctx, k)
	writeJSON(w, op.status, out)
	return nil
}

func (c *agentCall) authorize() error {
	ok, err := agentCanAccessBoard(c.ctx, c.tx, c.key, c.boardID)
	if err != nil {
		return err
	}
	if !ok {
		return forbidden
	}
	// The browser only permits the owner to change a board's appearance.
	// Check on both the normal mutation path and replays of a past write.
	if c.action == "board.updated" {
		owns, err := isBoardOwner(c.ctx, c.tx, c.boardID, c.key.ownerID)
		if err != nil {
			return err
		}
		if !owns {
			return forbidden
		}
	}
	return nil
}

// Resolve server-side relationships and intersect the key grant with today's
// owner/group/project ACL. A board lock serializes writers using different keys.
func (c *agentCall) scope(write bool) error {
	if c.kind == lifecycleResourceID {
		return c.lifecycleScope(write)
	}
	if c.kind == -1 {
		return nil
	}
	q := "select b.id, 0::bigint from boards b where b.id=$1"
	switch c.kind {
	case listResourceID:
		q = "select b.id,l.id from boards b join lists l on l.board_id=b.id where l.id=$1"
	case commentResourceID:
		q = "select l.board_id,l.id from comments m join cards x on x.id=m.card_id join lists l on l.id=x.list_id where m.id=$1"
	case cardResourceID:
		q = "select b.id,l.id from boards b join lists l on l.board_id=b.id join cards x on x.list_id=l.id where x.id=$1"
	}
	if err := c.tx.QueryRowContext(c.ctx, q, c.id).Scan(&c.boardID, &c.listID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return forbidden
		}
		return err
	}
	if err := c.authorize(); err != nil || !write {
		return err
	}
	// Acquire the board before its lists and cards, regardless of move
	// direction. A waiting writer must resolve the current list in a fresh
	// READ COMMITTED statement, not from the pre-lock join snapshot.
	var boardID int64
	if err := c.tx.QueryRowContext(c.ctx, "select id from boards where id=$1 for update", c.boardID).Scan(&boardID); err != nil {
		return err
	}
	if c.kind != boardResourceID {
		err := c.tx.QueryRowContext(c.ctx, q+" for update", c.id).Scan(&boardID, &c.listID)
		if errors.Is(err, sql.ErrNoRows) {
			return conflict
		}
		if err != nil {
			return err
		}
		if boardID != c.boardID {
			return conflict
		}
	}
	return c.authorize()
}

func (c *agentCall) mutate(key string, body []byte) (any, bool, error) {
	keyHash := sha256.Sum256([]byte(key))
	fingerprint := sha256.Sum256([]byte(c.action + ":" + agentNumber(c.id) + ":" + string(body)))
	var prior []byte
	var bid, rid int64
	err := c.tx.QueryRowContext(c.ctx, `select request_hash,board_id,resource_id from agent_actions
        where agent_id=$1 and key_hash=$2`, c.key.ID, keyHash[:]).Scan(&prior, &bid, &rid)
	if err == nil {
		if !bytes.Equal(prior, fingerprint[:]) {
			return nil, false, problem(409, "idempotency_conflict", "This key belongs to a different request.")
		}
		c.boardID, c.id = bid, rid
		if err = c.authorize(); err != nil {
			return nil, false, err
		}
		if c.action == "card.transferred" {
			var p transferInput
			if agentDecode(body, &p) != nil {
				return nil, false, badInput
			}
			if p.Source != bid {
				return nil, false, forbidden
			}
			if err := c.requireBoard(p.Target); err != nil {
				return nil, false, err
			}
			c.transferDest = p.Target
		}
		if c.action == "comment.created" {
			// Editing or revoking an owner-comment grant is effective
			// even when its caller retries a previously accepted write.
			if _, _, err = c.validateComment(body); err != nil {
				return nil, false, err
			}
		}
		// Never replay cached content. Return the current resource constrained
		// to the original board, even if a human has moved it elsewhere.
		out, e := c.result()
		return out, true, e
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}
	if err = c.scope(true); err != nil {
		return nil, false, err
	}
	if err = setHistoryActor(c.ctx, c.tx, historyActor{"agent", c.key.Name, c.key.ownerID, c.key.ID}); err != nil {
		return nil, false, err
	}
	if err = c.apply(body); err != nil {
		return nil, false, err
	}
	out, err := c.result()
	if err != nil {
		return nil, false, err
	}
	_, err = c.tx.ExecContext(c.ctx, `insert into agent_actions(agent_id,key_hash,request_hash,action,board_id,resource_id)
        values ($1,$2,$3,$4,$5,$6)`, c.key.ID, keyHash[:], fingerprint[:], c.action, c.boardID, c.id)
	return out, false, err
}

func (c *agentCall) publish(bus *EventBus, out any) {
	entity, _, _ := strings.Cut(c.action, ".")
	event := Event{Type: c.action, Entity: entity, BoardID: c.boardID, Payload: out}
	switch c.action {
	case "sidebar.updated":
		return // Private sidebar state must never be broadcast to board subscribers.
	case "board.created":
		return // new boards have no subscribers
	case "list.moved":
		event.ListID = &c.id
		event.Payload = map[string]any{"id": c.id, "new_index": c.movedIndex}
	case "card.review_requested":
		event.Type = "card.updated"
		event.Payload = map[string]int64{"id": c.id}
	case "card.parent_changed":
		if !c.parentChanged {
			return
		}
		// Existing web clients refetch and render the card tree on this event.
		event.Type = "card.updated"
		event.Payload = map[string]int64{"id": c.id}
	case "card.transferred":
		bus.Publish(Event{Type: "card.moved", Entity: "card", BoardID: c.boardID})
		event = Event{Type: "card.moved", Entity: "card", BoardID: c.transferDest, Payload: map[string]int64{"id": c.id, "target_list_id": c.listID}}
	case "card.archived", "card.restored":
		bus.Publish(Event{Type: c.action, Entity: "card", BoardID: c.boardID, ListID: &c.listID, Payload: map[string]int64{"id": c.id, "count": c.archiveCount}})
		event = Event{Type: "card.updated", Entity: "card", BoardID: c.boardID, Payload: map[string]int64{"id": c.id}}
	case "comment.updated":
		// can_edit is scoped to the calling key, never to other subscribers.
		cm := out.(Comment)
		event.Payload = map[string]int64{"id": cm.ID, "card_id": cm.CardID}
	case "board.updated", "card.moved", "card.updated", "list.updated":
		event.Payload = map[string]int64{"id": c.id}
	}
	bus.Publish(event)
}
