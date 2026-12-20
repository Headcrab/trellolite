# Editing an existing agent grant

In **Agent access**, choose **Edit access** next to an active key. Review the
selected boards, write/create permissions, and expiration. **Keep expiry**
preserves the original instant. Only **Save permissions** applies the edit.
Neither the key's text nor a replacement key is displayed. Its assignment
profile linkage stays intact. Every existing copy gains the new grant; if
possession is uncertain, issue a replacement, verify receipt, then revoke the
old key instead.

The browser sends a session-authenticated JSON PATCH to `/api/me/agents/{id}`.
The required fields are `grant_revision`, `all_boards`, `write`,
`create_boards`, and `expiry` (`keep`, `never`, or `days`). Supply
`expires_days` from 1 to 365 only with `days`, and `board_ids` for explicit
board scope. A stale revision returns 409. An unknown, foreign, expired, or
revoked key returns 404 for an otherwise valid request. A successful change is
recorded as `key.grant_updated` in the owner's audit. Agent bearer tokens,
including when mixed with a cookie, cannot use this endpoint.

“All accessible boards” is intersected with the owner's current board
permissions, including changes in group or project membership. The separate
assignment directory remains limited to profiles belonging to the board's
eligible owner; a readable shared board does not make the profile assignable
there.

The [mobile sidebar API](agent-sidebar.md) uses the same bearer grant; it
does not confer an owner session or authority to manage board membership.
