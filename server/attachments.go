package main

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const attachmentMax = 8 << 20
const attachmentCardMax = 64 << 20
const attachmentCountMax = 32
const attachmentBoardMax = 256 << 20
const attachmentSchema = `
create table if not exists card_attachments (
    id bigserial primary key,
    card_id bigint not null references cards(id) on delete cascade,
    comment_id bigint references comments(id) on delete cascade,
    filename text not null,
    media_type text not null,
    size_bytes integer not null check (size_bytes between 1 and 8388608),
    payload bytea not null check (octet_length(payload)=size_bytes),
    created_at timestamptz not null default now()
);
create index if not exists card_attachments_card_idx on card_attachments(card_id,id);
alter table card_attachments add column if not exists draft_user_id bigint references users(id) on delete set null;
alter table card_attachments add column if not exists draft_agent_key_id bigint;
alter table card_attachments add column if not exists draft_expires_at timestamptz;
create index if not exists card_attachments_draft_expiry_idx on card_attachments(draft_expires_at)
    where draft_expires_at is not null;
create table if not exists attached_card_requests (
    user_id bigint not null references users(id) on delete cascade,
    list_id bigint not null references lists(id) on delete cascade,
    request_key text not null,
    request_digest bytea not null,
    primary key(user_id,list_id,request_key)
);
`

type attachment struct {
	ID        int64  `json:"id"`
	CardID    int64  `json:"card_id"`
	CommentID *int64 `json:"comment_id,omitempty"`
	Name      string `json:"name"`
	Type      string `json:"type"`
	Size      int    `json:"size"`
}

var attachmentMedia = map[string]string{
	".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
	".mp3": "audio/mpeg", ".ogg": "application/ogg", ".oga": "application/ogg", ".wav": "audio/wave",
	".mp4": "video/mp4", ".webm": "video/webm",
}
var attachmentDocs = map[string]bool{
	".pdf": true, ".txt": true, ".csv": true, ".md": true, ".json": true, ".log": true, ".zip": true,
	".doc": true, ".docx": true, ".xls": true, ".xlsx": true, ".ppt": true, ".pptx": true, ".odt": true, ".ods": true, ".odp": true,
}

const opaqueAttachment = "application/octet-stream"

func attachmentType(name string, b []byte) (string, bool) {
	if len(b) == 0 || len(name) == 0 || len(name) > 200 || !utf8.ValidString(name) || name != strings.TrimSpace(name) || strings.HasPrefix(name, ".") || strings.ContainsAny(name, "/\\") || strings.IndexFunc(name, func(c rune) bool { return unicode.IsControl(c) || unicode.Is(unicode.Cf, c) }) >= 0 {
		return "", false
	}
	ext := strings.ToLower(path.Ext(name))
	if attachmentDocs[ext] {
		return opaqueAttachment, true
	}
	want, ok := attachmentMedia[ext]
	if !ok {
		return "", false
	}
	actual := http.DetectContentType(b)
	if actual != want {
		return "", false
	}
	if want == "application/ogg" {
		return "audio/ogg", true
	}
	if want == "audio/wave" {
		return "audio/wav", true
	}
	return want, true
}

func (a *api) attachmentRoutes(m *http.ServeMux) {
	a.agentAttachmentRoutes(m)
	const base = "/api/cards/{id}/attachments"
	m.HandleFunc("GET "+base, a.withBoardAccess(cardResourceID, a.attachmentsList))
	m.HandleFunc("GET "+base+"/{fileID}", a.withBoardAccess(cardResourceID, a.attachmentDownload))
	m.HandleFunc("POST "+base, a.withBoardAccess(cardResourceID, a.attachmentUpload))
	const drafts = "/api/cards/{id}/attachment-drafts"
	m.HandleFunc("POST "+drafts, a.withBoardAccess(cardResourceID, a.attachmentStage))
	m.HandleFunc("DELETE "+drafts+"/{fileID}", a.withBoardAccess(cardResourceID, a.attachmentDiscard))
	m.HandleFunc("POST "+drafts+"/{fileID}/commit", a.withBoardAccess(cardResourceID, a.attachmentCommit))
}

const attachmentColumns = "f.id,f.card_id,f.comment_id,f.filename,f.media_type,f.size_bytes"
const attachmentScope = ` from card_attachments f join cards c on c.id=f.card_id join lists l on l.id=c.list_id where f.card_id=$1 and l.board_id=$2 and f.draft_expires_at is null`

func readAttachmentMetadata(row interface{ Scan(...any) error }) (attachment, error) {
	var f attachment
	err := row.Scan(&f.ID, &f.CardID, &f.CommentID, &f.Name, &f.Type, &f.Size)
	return f, err
}

func (a *api) attachmentsList(w http.ResponseWriter, r *http.Request, s boardScope) {
	rows, e := a.store.db.QueryContext(r.Context(), "select "+attachmentColumns+attachmentScope+" order by f.id", s.id, s.boardID)
	if e != nil {
		writeError(w, 500, "read failed")
		return
	}
	defer rows.Close()
	out := []attachment{}
	for rows.Next() {
		f, e := readAttachmentMetadata(rows)
		if e != nil {
			writeError(w, 500, "read failed")
			return
		}
		out = append(out, f)
	}
	if rows.Err() != nil {
		writeError(w, 500, "read failed")
		return
	}
	writeJSON(w, 200, out)
}
func (a *api) attachmentDownload(w http.ResponseWriter, r *http.Request, s boardScope) {
	id, e := parseID(r.PathValue("fileID"))
	if e != nil || id <= 0 {
		writeError(w, 400, "invalid attachment")
		return
	}
	var name, kind string
	var b []byte
	e = a.store.db.QueryRowContext(r.Context(), "select f.filename,f.media_type,f.payload"+attachmentScope+" and f.id=$3", s.id, s.boardID, id).Scan(&name, &kind, &b)
	if errors.Is(e, sql.ErrNoRows) {
		writeError(w, 404, "not found")
		return
	}
	if e != nil {
		writeError(w, 500, "read failed")
		return
	}
	serveAttachmentBytes(w, r, name, kind, b, r.URL.Query().Get("preview") == "1")
}

func serveAttachmentBytes(w http.ResponseWriter, r *http.Request, name, kind string, b []byte, preview bool) {
	disp, responseType := "attachment", opaqueAttachment
	if verified, ok := attachmentType(name, b); preview && ok && verified == kind && kind != opaqueAttachment {
		disp, responseType = "inline", kind
	}
	w.Header().Set("Content-Type", responseType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": name}))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; frame-ancestors 'none'")
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(b))
}

// Call with the board locked. Active drafts and archived cards consume quota.
// For a not-yet-created card use cardID=0.
func attachmentFits(ctx context.Context, tx *sql.Tx, cardID, boardID int64, size int) (bool, error) {
	var count int
	var sum, boardSum int64
	err := tx.QueryRowContext(ctx, `select count(*) filter(where f.card_id=$1),coalesce(sum(f.size_bytes) filter(where f.card_id=$1),0),coalesce(sum(f.size_bytes),0)
    from card_attachments f join cards c on c.id=f.card_id left join lists l on l.id=c.list_id where coalesce(l.board_id,c.archived_board_id)=$2 and (f.draft_expires_at is null or f.draft_expires_at>now())`, cardID, boardID).Scan(&count, &sum, &boardSum)
	return count < attachmentCountMax && sum+int64(size) <= attachmentCardMax && boardSum+int64(size) <= attachmentBoardMax, err
}

type fileUpload struct {
	name, kind, comment string
	data, cardJSON      []byte
	hasComment          bool
}

// Streaming multipart: never spill untrusted payloads to server files. A comment
// and its one file commit together; no client-supplied existing comment ID.
func readFileUpload(w http.ResponseWriter, r *http.Request) (fileUpload, int, string) {
	return readAttachmentForm(w, r, false)
}

const attachmentCardJSONMax = 1 << 20

func readAttachmentForm(w http.ResponseWriter, r *http.Request, cardCreate bool) (fileUpload, int, string) {
	var f fileUpload
	max := int64(attachmentMax + (32 << 10))
	if cardCreate {
		max += attachmentCardJSONMax
	}
	r.Body = http.MaxBytesReader(w, r.Body, max)
	mr, e := r.MultipartReader()
	if e != nil {
		return f, 415, "multipart/form-data required"
	}
	for {
		p, e := mr.NextPart()
		if errors.Is(e, io.EOF) {
			break
		}
		if e != nil {
			var large *http.MaxBytesError
			if errors.As(e, &large) {
				return f, 413, "file too large"
			}
			return f, 400, "invalid upload"
		}
		switch p.FormName() {
		case "file":
			if f.data != nil {
				return f, 400, "one file per upload"
			}
			_, params, e := mime.ParseMediaType(p.Header.Get("Content-Disposition"))
			if e != nil {
				return f, 400, "invalid file"
			}
			f.name = params["filename"]
			f.data, e = io.ReadAll(io.LimitReader(p, attachmentMax+1))
			if e != nil {
				return f, 400, "incomplete file"
			}
			if len(f.data) > attachmentMax {
				return f, 413, "file exceeds 8 MiB"
			}
			var ok bool
			f.kind, ok = attachmentType(f.name, f.data)
			if !ok {
				return f, 415, "empty file, unsafe name or unsupported file type"
			}
		case "card":
			if !cardCreate || f.cardJSON != nil {
				return f, 400, "unexpected form field"
			}
			f.cardJSON, e = io.ReadAll(io.LimitReader(p, attachmentCardJSONMax+1))
			if e != nil || len(f.cardJSON) == 0 {
				return f, 400, "invalid card"
			}
			if len(f.cardJSON) > attachmentCardJSONMax {
				return f, 413, "card is too large"
			}
		case "comment":
			if cardCreate {
				return f, 400, "unexpected form field"
			}
			if f.hasComment {
				return f, 400, "one comment per upload"
			}
			f.hasComment = true
			// The browser's maxlength is UTF-16 units, not UTF-8 bytes.
			// Three bytes per code unit is enough for every valid caption.
			const maxCaptionBytes = 4096 * 3
			b, e := io.ReadAll(io.LimitReader(p, maxCaptionBytes+1))
			if e != nil || len(b) > maxCaptionBytes || !utf8.Valid(b) {
				return f, 400, "invalid comment"
			}
			f.comment = strings.TrimSpace(string(b))
			if f.comment == "" {
				return f, 400, "comment text required"
			}
			if !validAttachmentCaption(f.comment) {
				return f, 400, "invalid comment"
			}
		default:
			return f, 400, "unexpected form field"
		}
	}
	if len(f.data) == 0 {
		return f, 400, "file required"
	}
	return f, 0, ""
}

func (a *api) attachmentUpload(w http.ResponseWriter, r *http.Request, s boardScope) {
	a.receiveAttachment(w, r, s, false)
}

func (a *api) attachmentStage(w http.ResponseWriter, r *http.Request, s boardScope) {
	a.receiveAttachment(w, r, s, true)
}

// Recheck board access in the transaction and serialize attachment quota changes.
func (a *api) lockAttachmentCard(ctx context.Context, tx *sql.Tx, s boardScope) (int64, error) {
	var listID int64
	err := tx.QueryRowContext(ctx, `select l.id from cards c join lists l on l.id=c.list_id join boards b on b.id=l.board_id
		where c.id=$1 and b.id=$2 for update of b,c for share of l`, s.id, s.boardID).Scan(&listID)
	if err != nil {
		return 0, err
	}
	ok, err := canAccessBoard(ctx, tx, s.user.ID, s.boardID)
	if err == nil && !ok {
		return 0, sql.ErrNoRows
	}
	return listID, err
}

func (a *api) receiveAttachment(w http.ResponseWriter, r *http.Request, s boardScope, staged bool) {
	if !a.allow(fmt.Sprint(s.user.ID), "attachment-user", 30, time.Minute) {
		writeError(w, 429, "too many uploads")
		return
	}
	f, status, msg := readFileUpload(w, r)
	if status != 0 {
		writeError(w, status, msg)
		return
	}
	if staged && f.hasComment {
		writeError(w, 400, "unexpected form field")
		return
	}
	ctx := r.Context()
	tx, e := a.store.db.BeginTx(ctx, nil)
	if e != nil {
		writeError(w, 500, "upload failed")
		return
	}
	defer tx.Rollback()
	listID, e := a.lockAttachmentCard(ctx, tx, s)
	if errors.Is(e, sql.ErrNoRows) {
		writeError(w, 403, "forbidden")
		return
	}
	if e != nil {
		writeError(w, 500, "upload failed")
		return
	}
	boardID := s.boardID
	fits, e := attachmentFits(ctx, tx, s.id, boardID, len(f.data))
	if e != nil {
		writeError(w, 500, "upload failed")
		return
	}
	if !fits {
		writeError(w, 409, "attachment quota reached")
		return
	}
	out := attachment{CardID: s.id, Name: f.name, Size: len(f.data), Type: f.kind}
	var cm Comment
	if f.hasComment {
		cm, e = addComment(ctx, tx, s.id, f.comment, &s.user.ID)
		if e != nil {
			writeError(w, 500, "upload failed")
			return
		}
		out.CommentID = &cm.ID
	}
	if staged {
		e = tx.QueryRowContext(ctx, `insert into card_attachments(card_id,filename,media_type,size_bytes,payload,draft_user_id,draft_expires_at)
			values($1,$2,$3,$4,$5,$6,now()+($7::int*interval '1 second')) returning id`,
			s.id, f.name, f.kind, out.Size, f.data, s.user.ID, int(attachmentDraftTTL/time.Second)).Scan(&out.ID)
	} else {
		e = tx.QueryRowContext(ctx, `insert into card_attachments(card_id,comment_id,filename,media_type,size_bytes,payload)
			values($1,$2,$3,$4,$5,$6) returning id`, s.id, out.CommentID, f.name, f.kind, out.Size, f.data).Scan(&out.ID)
	}
	if e != nil {
		writeError(w, 500, "upload failed")
		return
	}
	if e = tx.Commit(); e != nil {
		writeError(w, 500, "upload failed")
		return
	}
	writeJSON(w, 201, out)
	if staged {
		return
	}
	event := Event{Type: "attachment.created", Entity: "attachment", BoardID: boardID, ListID: &listID, Payload: map[string]int64{"card_id": s.id}}
	if f.hasComment {
		event.Type = "comment.created"
		event.Entity = "comment"
		event.Payload = cm
	}
	a.bus.Publish(event)
}
