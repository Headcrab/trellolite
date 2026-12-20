# Mobile sidebar (agent API)

Use the existing bearer token, not a web session cookie. No new scopes or
database migration are needed. Read-only grants can view the sidebar.

`GET /api/v1/me/sidebar` returns the list of currently accessible boards, in
server order, with the token issuer's personal folder assignment. Join the
IDs with `GET /api/v1/boards` for titles and other board metadata.

```json
{"version":"<opaque value>","can_write":true,"boards":[
  {"id":12,"folder":"Work","can_move":true},
  {"id":24,"folder":"","can_move":false}
]}
```

An empty name means unfiled. `can_write` allows assigning or renaming personal
folders within this grant only. A board's `can_move` allows moving that board
in the persisted server order (board owner with a writable key); sharing a
board does not grant authority to globally reposition it. Folder names are
private to the issuer, not access groups. The version never incorporates
inaccessible boards, other people's folder names, or numeric sort positions.

`POST /api/v1/me/sidebar` requires `Content-Type: application/json`, the last
`expected_version` and a unique `Idempotency-Key` as on other agent writes.
Choose **one** operation per request:

```json
{"op":"assign","expected_version":"<version>","board_ids":[12,24],"name":"Work"}
{"op":"rename","expected_version":"<version>","from":"Work","name":"Office"}
{"op":"move","expected_version":"<version>","board_id":12,"anchor_id":24,"after":false}
```

* An assignment takes one or two distinct board IDs; both must be accessible.
  Use an empty name to unfile. A rename affects only boards currently in the
  grant. Names are limited to 80 characters, without control characters.
* A move updates only the owned source board and never renumbers hidden or
  shared boards. Either side of an accessible anchor is allowed. If a legacy
  or very dense order has no representable insertion point, it returns 409
  instead of moving or renumbering unrelated boards.
* Successful writes return the updated snapshot. A retry of the same write
  with the same key returns the current authorized snapshot, not cached data.
  On 409 refresh and reconcile before issuing a new edit (a visible name
  collision requires a different name). On 403 do not change the local state;
  reload current permissions. On 401 reauthenticate. Only 404/405 on the
  initial GET signifies a server without this optional endpoint.
* No field selects a user. No directories, shared groups, ACLs, access
  grants, account-management APIs or privileged browser sessions are exposed.
  Private snapshots are not broadcast in board events. UI-only preferences
  such as folder collapse are not part of this contract.
