package main

import (
	"database/sql"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Leave all preexisting comments as written, including their old display
// behavior. New agent comments keep both the immutable label and the actual
// key ID (private provenance, not a credential or public API field).
const commentAuthorshipSchema = `
alter table agent_keys add column if not exists allow_owner_comments boolean not null default false
    check(not allow_owner_comments or can_write);
alter table agent_keys add column if not exists allow_comment_edits boolean not null default false
    check(not allow_comment_edits or can_write);
alter table comments add column if not exists edited_at timestamptz;
alter table comments add column if not exists author_mode text;
alter table comments add column if not exists author_label text;
alter table comments add column if not exists author_agent_label text;
alter table comments add column if not exists author_agent_key_id bigint;
do $$
begin
    if not exists (select 1 from pg_constraint where conname='comments_authorship_check' and conrelid='comments'::regclass) then
        alter table comments add constraint comments_authorship_check check (
            (author_mode is null and author_label is null and author_agent_label is null and author_agent_key_id is null)
            or
            (author_mode is not null and author_mode in ('agent','owner')
              and author_label is not null and length(author_label) between 1 and 80
              and author_agent_label is not null and length(author_agent_label) between 1 and 80
              and author_agent_key_id is not null and author_agent_key_id > 0)
        );
    end if;
end $$;
`

const commentBaseSQL = `m.id,m.card_id,m.body,m.created_at,m.edited_at,m.user_id,`
const commentAuthorshipSQL = `,coalesce(m.author_mode,''),
    case when m.author_mode='owner' then m.author_agent_label else '' end`

func scanComment(row interface{ Scan(...any) error }) (Comment, error) {
	var c Comment
	err := row.Scan(&c.ID, &c.CardID, &c.Body, &c.CreatedAt, &c.EditedAt, &c.UserID, &c.Author, &c.AuthorMode, &c.AuthorAgent, &c.CanEdit)
	return c, err
}

type agentCommentInput struct {
	Body       string  `json:"body"`
	AuthorMode *string `json:"author_mode"`
}

func (c *agentCall) validateComment(body []byte) (text, mode string, err error) {
	var req agentCommentInput
	if agentDecode(body, &req) != nil || !agentText(req.Body, 4096) {
		return "", "", badInput
	}
	mode = "agent"
	if req.AuthorMode != nil {
		mode = *req.AuthorMode
	}
	switch mode {
	case "agent":
	case "owner":
		if !c.key.AllowOwnerComments {
			return "", "", problem(403, "owner_comments_disabled", "This key is not allowed to post on behalf of its owner.")
		}
	default:
		return "", "", badInput
	}
	return strings.TrimSpace(req.Body), mode, nil
}

// Agent labels may be visible to everyone with the card's private board access
// or an explicitly shared card link. Avoid using mailbox, token-like or
// formatting-control strings as names, even if entered as key/user names.
func commentLabel(raw, fallback string) string {
	label := strings.TrimSpace(raw)
	if label == "" || utf8.RuneCountInString(label) > 80 || strings.Contains(label, "@") ||
		strings.Contains(strings.ToLower(label), "tla_") ||
		strings.IndexFunc(label, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) >= 0 {
		return fallback
	}
	return label
}

func (c *agentCall) writeAgentComment(body []byte) error {
	text, mode, err := c.validateComment(body)
	if err != nil {
		return err
	}
	var owner, profile sql.NullString
	err = c.tx.QueryRowContext(c.ctx, `select u.name,(
        select d.name from agent_keys k join board_agent_directory d on d.id=k.profile_id and d.board_id=$3
        where k.id=$1 and k.user_id=$2
    ) from users u where u.id=$2`, c.key.ID, c.key.ownerID, c.boardID).Scan(&owner, &profile)
	if err != nil {
		return err
	}
	agentLabel := commentLabel(profile.String, commentLabel(c.key.Name, "Agent"))
	label := agentLabel
	var userID *int64 // agents are not human members
	if mode == "owner" {
		label = commentLabel(owner.String, "Owner")
		userID = &c.key.ownerID
	}
	return c.tx.QueryRowContext(c.ctx, `insert into comments(card_id,body,user_id,author_mode,author_label,author_agent_label,author_agent_key_id)
        select id,$2,$3,$4,$5,$6,$7 from cards where id=$1 and list_id is not null
        returning id`, c.id, text, userID, mode, label, agentLabel, c.key.ID).Scan(&c.id)
}
