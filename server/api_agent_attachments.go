package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	fileList     = "attachment.list"
	fileDownload = "attachment.download"
	fileCreate   = "attachment.created"
	draftStage   = "attachment.draft_staged"
	draftDiscard = "attachment.draft_discarded"
	draftCommit  = "attachment.draft_committed"
	cardWithFile = "card.created_with_attachment"
)

func (a *api) agentAttachmentRoutes(m *http.ServeMux) {
	const cards = "/api/v1/cards/{id}"
	for route, op := range map[string]agentOp{
		"GET " + cards + "/attachments":                        {fileList, cardResourceID, 200},
		"GET " + cards + "/attachments/{fileID}":               {fileDownload, cardResourceID, 200},
		"POST " + cards + "/attachments":                       {fileCreate, cardResourceID, 201},
		"POST " + cards + "/attachment-drafts":                 {draftStage, cardResourceID, 201},
		"DELETE " + cards + "/attachment-drafts/{fileID}":      {draftDiscard, cardResourceID, 204},
		"POST " + cards + "/attachment-drafts/{fileID}/commit": {draftCommit, cardResourceID, 201},
		"POST /api/v1/lists/{id}/cards/with-attachment":        {cardWithFile, listResourceID, 201},
	} {
		m.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "private, no-store")
			if err := a.serveAgentAttachment(w, r, op); err != nil {
				agentFailure(w, err)
			}
		})
	}
}

func (a *api) serveAgentAttachment(w http.ResponseWriter, r *http.Request, op agentOp) error {
	digest, err := agentBearer(r)
	if err != nil {
		return err
	}
	preview := op.action == fileDownload && r.URL.RawQuery == "preview=1"
	if r.URL.RawQuery != "" && !preview {
		return badInput
	}
	cardOrList, err := parseID(r.PathValue("id"))
	if err != nil || cardOrList <= 0 {
		return badInput
	}
	var fileID int64
	if op.action == fileDownload || op.action == draftCommit || op.action == draftDiscard {
		fileID, err = parseID(r.PathValue("fileID"))
		if err != nil || fileID <= 0 {
			return badInput
		}
	}
	deadline := 12 * time.Second
	// Multipart uploads can use the server's full body-read window before the
	// database phase. Leave time to write the response before WriteTimeout.
	if op.action == fileCreate || op.action == draftStage || op.action == cardWithFile {
		deadline = 25 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), deadline)
	defer cancel()
	write := op.status != 200
	opts := &sql.TxOptions{}
	if !write {
		opts = &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}
	}
	tx, err := a.store.db.BeginTx(ctx, opts)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	k, err := loadAgentCredential(ctx, tx, digest, write)
	if err != nil {
		return err
	}
	if !a.allow(agentNumber(k.ID), "agent-api", 300, time.Minute) {
		return tooMany
	}
	if write && !k.write {
		return forbidden
	}
	c := agentCall{ctx: ctx, tx: tx, agentOp: op, key: k, id: cardOrList}
	// Resolve and authorize before reading a potentially large upload. Do not
	// hold board/card locks while reading it; check again before any mutation.
	if err := c.scope(false); err != nil {
		return err
	}
	if !write {
		if op.action == fileDownload {
			var name, kind string
			var b []byte
			err := tx.QueryRowContext(ctx, "select f.filename,f.media_type,f.payload"+attachmentScope+" and f.id=$3", c.id, c.boardID, fileID).Scan(&name, &kind, &b)
			if err != nil {
				return err
			}
			if err = tx.Commit(); err != nil {
				return err
			}
			serveAttachmentBytes(w, r, name, kind, b, preview)
		} else {
			items, err := c.attachmentList()
			if err != nil {
				return err
			}
			if err = tx.Commit(); err != nil {
				return err
			}
			writeJSON(w, http.StatusOK, items)
		}
		a.touchAgent(ctx, k)
		return nil
	}
	if op.action == draftDiscard {
		if err := c.scope(true); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `delete from card_attachments where id=$1 and card_id=$2 and draft_agent_key_id=$3 and draft_expires_at is not null`, fileID, c.id, k.ID)
		if err != nil {
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
		a.touchAgent(ctx, k)
		w.WriteHeader(http.StatusNoContent)
		return nil
	}
	key := r.Header.Get("Idempotency-Key")
	if !agentKeyPattern.MatchString(key) || len(r.Header.Values("Idempotency-Key")) != 1 {
		return problem(400, "invalid_idempotency_key", "Provide a unique Idempotency-Key (8-128 letters, digits, dot, colon, hyphen or underscore).")
	}
	var f fileUpload
	if op.action == draftCommit {
		body, e := agentBody(w, r)
		var req struct {
			Body string `json:"body"`
		}
		if e != nil || agentDecode(body, &req) != nil || !validAttachmentCaption(strings.TrimSpace(req.Body)) {
			return badInput
		}
		f.comment = strings.TrimSpace(req.Body)
	} else {
		if !a.allow(agentNumber(k.ownerID), "attachment-user", 30, time.Minute) {
			return tooMany
		}
		var status int
		var msg string
		f, status, msg = readAttachmentForm(w, r, op.action == cardWithFile)
		if status != 0 {
			return problem(status, "invalid_attachment", msg)
		}
		if op.action == draftStage && f.hasComment {
			return badInput
		}
	}
	if err := c.scope(true); err != nil {
		return err
	}
	out, replay, event, err := c.mutateAttachment(key, fileID, f)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	a.touchAgent(ctx, k)
	if replay {
		w.Header().Set("Idempotency-Replayed", "true")
	} else if event != nil {
		a.bus.Publish(*event)
	}
	writeJSON(w, op.status, out)
	return nil
}

func (c *agentCall) attachmentList() ([]attachment, error) {
	rows, err := c.tx.QueryContext(c.ctx, "select "+attachmentColumns+attachmentScope+" order by f.id", c.id, c.boardID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []attachment{}
	for rows.Next() {
		item, err := readAttachmentMetadata(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

var quotaAttachment = problem(409, "attachment_quota", "Attachment quota reached.")

func (c *agentCall) mutateAttachment(key string, fileID int64, f fileUpload) (any, bool, *Event, error) {
	keyHash := sha256.Sum256([]byte(key))
	fileHash := sha256.Sum256(f.data)
	hash := sha256.New()
	fmt.Fprintf(hash, "%s:%d:%d:%s%c", c.action, c.id, fileID, f.name, 0)
	hash.Write(fileHash[:])
	hash.Write([]byte(f.comment))
	hash.Write(f.cardJSON)
	digest := hash.Sum(nil)
	var prior []byte
	var boardID, resultID int64
	err := c.tx.QueryRowContext(c.ctx, `select request_hash,board_id,resource_id from agent_actions where agent_id=$1 and key_hash=$2`, c.key.ID, keyHash[:]).Scan(&prior, &boardID, &resultID)
	if err == nil {
		if !bytes.Equal(prior, digest) {
			return nil, false, nil, problem(409, "idempotency_conflict", "This key belongs to a different request.")
		}
		if boardID != c.boardID {
			return nil, false, nil, missing
		}
		out, e := c.attachmentResult(resultID)
		return out, true, nil, e
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil, err
	}

	var event *Event
	if c.action == draftCommit {
		resultID, event, err = c.commitAttachmentDraft(fileID, f.comment)
	} else {
		resultID, event, err = c.insertAttachment(f)
	}
	if err != nil {
		return nil, false, nil, err
	}
	out, err := c.attachmentResult(resultID)
	if err != nil {
		return nil, false, nil, err
	}
	_, err = c.tx.ExecContext(c.ctx, `insert into agent_actions(agent_id,key_hash,request_hash,action,board_id,resource_id)
		values ($1,$2,$3,$4,$5,$6)`, c.key.ID, keyHash[:], digest, c.action, c.boardID, resultID)
	return out, false, event, err
}

// Receipts store IDs, not cached payloads. Every retry checks today's card/list
// membership, board grant and draft key; old responses cannot leak moved files.
func (c *agentCall) attachmentResult(resultID int64) (any, error) {
	switch c.action {
	case cardWithFile:
		cards, err := c.cards(" and x.id=$2 and x.list_id=$3", resultID, c.listID)
		if err != nil {
			return nil, err
		}
		if len(cards) != 1 {
			return nil, missing
		}
		return cards[0], nil
	case draftCommit:
		var commentID int64
		err := c.tx.QueryRowContext(c.ctx, `select m.id from card_attachments f join comments m on m.id=f.comment_id and m.card_id=f.card_id
			where f.id=$1 and f.card_id=$2 and f.draft_agent_key_id=$3 and f.draft_expires_at is null`, resultID, c.id, c.key.ID).Scan(&commentID)
		return map[string]int64{"comment_id": commentID}, err
	case draftStage:
		return readAttachmentMetadata(c.tx.QueryRowContext(c.ctx, "select "+attachmentColumns+
			" from card_attachments f where f.id=$1 and f.card_id=$2 and f.draft_agent_key_id=$3 and f.draft_expires_at>now()",
			resultID, c.id, c.key.ID))
	default:
		return readAttachmentMetadata(c.tx.QueryRowContext(c.ctx, "select "+attachmentColumns+attachmentScope+" and f.id=$3", c.id, c.boardID, resultID))
	}
}

func (c *agentCall) insertAttachment(f fileUpload) (int64, *Event, error) {
	cardID := c.id
	if c.action == cardWithFile {
		cardID = 0
	}
	fits, err := attachmentFits(c.ctx, c.tx, cardID, c.boardID, len(f.data))
	if err != nil {
		return 0, nil, err
	}
	if !fits {
		return 0, nil, quotaAttachment
	}
	var event *Event
	if c.action == cardWithFile {
		card, err := c.createFileCard(f.cardJSON)
		if err != nil {
			return 0, nil, err
		}
		cardID = card.ID
		event = &Event{Type: "card.created", Entity: "card", BoardID: c.boardID, ListID: &c.listID, Payload: card}
	}
	if c.action == draftStage {
		var id int64
		err := c.tx.QueryRowContext(c.ctx, `insert into card_attachments(card_id,filename,media_type,size_bytes,payload,draft_agent_key_id,draft_expires_at)
			values($1,$2,$3,$4,$5,$6,now()+($7::int*interval '1 second')) returning id`,
			cardID, f.name, f.kind, len(f.data), f.data, c.key.ID, int(attachmentDraftTTL/time.Second)).Scan(&id)
		return id, nil, err
	}
	var commentID *int64
	if f.hasComment {
		e, err := c.newAttachmentComment(f.comment)
		if err != nil {
			return 0, nil, err
		}
		id := e.Payload.(Comment).ID
		commentID, event = &id, e
	}
	var id int64
	err = c.tx.QueryRowContext(c.ctx, `insert into card_attachments(card_id,comment_id,filename,media_type,size_bytes,payload)
		values($1,$2,$3,$4,$5,$6) returning id`, cardID, commentID, f.name, f.kind, len(f.data), f.data).Scan(&id)
	if event == nil {
		event = &Event{Type: fileCreate, Entity: "attachment", BoardID: c.boardID, ListID: &c.listID, Payload: map[string]int64{"card_id": cardID}}
	}
	if c.action == cardWithFile {
		return cardID, event, err
	}
	return id, event, err
}

func (c *agentCall) createFileCard(body []byte) (Card, error) {
	var req createCardInput
	d := json.NewDecoder(bytes.NewReader(body))
	d.DisallowUnknownFields()
	if !utf8.Valid(body) || d.Decode(&req) != nil || d.Decode(new(any)) != io.EOF || !agentText(req.Title, 200) ||
		strings.ContainsRune(req.Description, 0) || utf8.RuneCountInString(req.Description) > 16384 {
		return Card{}, badInput
	}
	due, ok := req.dueDate()
	if !ok {
		return Card{}, problem(400, "invalid_due_at", "Use an RFC3339 timestamp with timezone.")
	}
	if req.ParentID != nil && *req.ParentID <= 0 {
		return Card{}, problem(400, "invalid_parent", "Select a parent in this list.")
	}
	if err := setHistoryActor(c.ctx, c.tx, historyActor{"agent", c.key.Name, c.key.ownerID, c.key.ID}); err != nil {
		return Card{}, err
	}
	card, err := createCardTx(c.ctx, c.tx, c.listID, strings.TrimSpace(req.Title), req.Description, req.DescriptionIsMD, req.ParentID, c.boardID, req.assignmentInput, due, req.Priority.value)
	if errors.Is(err, sql.ErrNoRows) && req.ParentID != nil {
		return Card{}, problem(400, "invalid_parent", "Select a parent in this list.")
	}
	return card, err
}

func (c *agentCall) newAttachmentComment(body string) (*Event, error) {
	// Reuse immutable agent authorship, including sanitization and provenance.
	// Attachment routes do not impersonate a human owner.
	author := *c
	author.action = "comment.created"
	raw, err := json.Marshal(agentCommentInput{Body: body})
	if err != nil {
		return nil, err
	}
	if err = author.writeAgentComment(raw); err != nil {
		return nil, err
	}
	out, err := author.result()
	if err != nil {
		return nil, err
	}
	return &Event{Type: "comment.created", Entity: "comment", BoardID: c.boardID, ListID: &c.listID, Payload: out}, nil
}

func (c *agentCall) commitAttachmentDraft(fileID int64, body string) (int64, *Event, error) {
	var commentID *int64
	var active bool
	err := c.tx.QueryRowContext(c.ctx, `select comment_id,coalesce(draft_expires_at>now(),false) from card_attachments
		where id=$1 and card_id=$2 and draft_agent_key_id=$3 for update`, fileID, c.id, c.key.ID).Scan(&commentID, &active)
	if err != nil {
		return 0, nil, err
	}
	// A retry with the original receipt key is handled before reaching here.
	if commentID != nil || !active {
		return 0, nil, missing
	}
	event, err := c.newAttachmentComment(body)
	if err != nil {
		return 0, nil, err
	}
	id := event.Payload.(Comment).ID
	_, err = c.tx.ExecContext(c.ctx, `update card_attachments set comment_id=$2,draft_expires_at=null where id=$1`, fileID, id)
	return fileID, event, err
}
