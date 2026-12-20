# Agent/mobile card lifecycle

All routes are under `/api/v1` and use an agent bearer token. A cookie alone
does not work. Read access is the intersection of the current token scope and
the issuer's current workspace permissions. Writes additionally require the
write grant and an `Idempotency-Key`. Never downgrade to a browser session
or treat an unavailable endpoint as a successful action.

| Method and route | Purpose |
| --- | --- |
| GET /boards/{id}/archive | Returns `board`, `lists`, `cards`, `can_restore`. Same board archive ordering as the web UI; archived records retain code, original list, archived_at, archived_by and parent metadata. |
| GET /cards/{id}/archive/comments | Read-only, chronological comment array for an archived card. Existing author attribution is preserved and can_edit is false. |
| GET /cards/{id}/history?before=ID | Works for an active or archived card. Returns card_id, its current board_id, events, history_since, attribution_since, has_more, and optional next_before. Up to 100 events per page; both historical endpoints are independently redacted to the current grant. |
| POST /cards/{id}/archive | Body: `{"board_id":1,"expected_list_id":2}`. Archive the card and its descendants as one transaction; keep their IDs, comments, attachments and history. Revoke existing card shares and cancel pending assignment mail, as in the web workflow. |
| POST /cards/{id}/restore | Body: `{"board_id":1,"expected_archived_at":"<exact archived_at>","target_list_id":3}`. Restores the archived tree. Omit target_list_id to use its original list; select another list on the same board if the original is gone. An expired assignment must be resolved through an authorized owner workflow. |
| POST /cards/{id}/transfer | Body: `{"source_board_id":1,"expected_list_id":2,"target_board_id":4,"target_list_id":5,"new_index":0}`. Both different boards must be allowed. Index is optional, zero by default. For moves within one board continue to use the existing `/move` route. |

For a successful write the response contains `id`, `board_id`, `list_id`
and `archived` (the original list ID is returned while archived). An identical
retry returns current authorized state, not cached contents. A transfer retry
requires continued access to **both** original boards, and cannot report a card
that subsequently left the destination. Never infer new state from the HTTP
status alone.

A transfer moves the entire subtree, preserving IDs/codes, nesting, comments
and attachments. It rolls back on stale expectation, insufficient destination
attachment space, or an assignee who cannot access the new board. Source board
events contain no destination IDs or titles. History records agent identity.

* 400: invalid input, cursor, or missing idempotency key.
* 401: expired, revoked, invalid token/inactive issuer.
* 403: missing write permission or inaccessible board.
* 409: stale/conflict, ineligible_assignee, insufficient attachment space, or
  original restore list unavailable. Reload current data before retrying.

No bulk archive, public share creation, group/ACL changes, admin, archive
export or owner session is exposed by these routes.
