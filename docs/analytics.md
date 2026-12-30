# Board reports and schedule

Browser reports use the same session and board access checks as the card
editor. Android and other bearer clients can read the same historical reports
through the Agent API without a browser session.

## Card completion status

Creating a card in, or moving it to, a column named **Готово**, **Выполнена**,
**Выполнено**, **Done** or **Completed** marks it complete, using an exact
case-insensitive title (surrounding whitespace is ignored). The card shows
the completion date; its tooltip gives the local time. The authenticated web
and agent APIs return a read-only `is_completed` and a timezone-qualified
`completed_at`. Changing a report filter or renaming a column does not write
card status. Completion is independent of the deadline.

Moves between completion columns, reordering, retrying a move and archiving
retain the same timestamp. Moving or restoring to an open column clears it;
finishing again starts a new completion, with previous moves retained in history.
Nested cards moved together receive the same timestamp. At migration, existing
completed cards show a historical date only if the last effective recorded
entry proves it. Otherwise the date stays unknown.

## All accessible boards

**Analytics** in the sidebar (`/web/analytics.html?board=all`) opens a combined
report. The board header still opens a single-board report. Choose a board in
the breakdown to drill down, or **All accessible boards** to return without
losing the applied dates. The combined Gantt shows the board name; editing a
schedule still sends the card's real board ID and uses the normal write checks.

```http
GET /api/analytics?from=2026-12-01&to=2026-12-31&tz=Asia%2FAlmaty&auto_done=1&done_for=12:18&done_for=23:0
```

* The server resolves owned, group-shared and project-accessible boards once,
  in the same read-only transaction as cards, archive and events. Board search,
  sidebar filters and client-supplied board IDs cannot change that scope.
  Overlapping memberships count once. The result includes `boards` with
  per-board `summary` and `archived_count` instead of a single `board`.
  Use each list's `board_id` to associate active cards with their board.
* By default the API uses explicit `done_list_id` values. The workspace UI
  opts into `auto_done=1`, which suggests a unique, case-insensitive completion
  column (Done, Completed, Готово, Выполнена or Выполнено) per board when no explicit selection exists. Pass
  `done_for=boardID:listID` once per override in this mode, or use list ID 0
  to opt that board out. A column on another board is never a valid override.
  Explicit choices are saved per account and per board in that browser.
* All boards contribute active workload, archived totals, creations and moves.
  Completion, reopening, open and overdue counts cover only boards with
  completion columns; the page states this coverage, using a dash for unknown
  values. The workspace CSV contains combined daily rows, then one period row
  per board with its current active, open, overdue and archived totals.

## Reading a report

```http
GET /api/boards/12/analytics?from=2026-12-01&to=2026-12-31&tz=Asia%2FAlmaty&done_list_id=18&done_list_id=19
```

* Both calendar dates are inclusive. Choose 1 to 366 days in an IANA time
  zone (default UTC). Grouping is by local date, not by 24-hour intervals.
* Select completion columns by ID. Up to 200 IDs, one query parameter per
  column. Only IDs on this board are used. The response returns the effective
  `done_list_ids`. Without any, completed and reopened counts are `null`.
* `cards`, `lists`, names, assignments and schedules describe the **current**
  active board, including nested cards, without archived tasks. These are not snapshots at the end of the
  selected reporting period. `entered_at` is the last recorded entry to the
  current list on this board (including imports), not the last edit. It is
  absent if an older card has no such record.
* `assignee_id` identifies a person; `assignee_agent_id` identifies an agent
  profile, not a key. Group by type and ID, never the numeric ID alone.
  `requested_at` records when the task was requested. It does not change
  creation counts, `start_date`, `due_at`, list history or completion counts.
* `summary` counts over the whole window, `daily` over each local day. Each
  covers **active and archived cards still on this board**. Archiving does not
  subtract a completion. The separate `archived_count` describes the archive
  today; it is not part of active workload. Deletion or moving a card away
  removes it from reports. Original `created_at` is used even when a card
  arrived from a different board. Transitions are local to this board.
* `created` counts cards created. `moves` counts transfers between columns,
  not reorders, imports, creation, archiving or restore. Each nested card changing columns
  counts separately. Moving a whole column between boards is an import.
* `completed` counts distinct cards that entered the chosen set (including
  creation there). `reopened` counts distinct cards that left that set.
  A transfer between two completion columns is a move only. A card can
  count in both categories, even if it is now open. A task finished on
  Monday, reopened on Tuesday and finished again on Wednesday contributes
  **one** completion to the week and one to each of Monday and Wednesday.
  Daily unique counts therefore need not sum to the period figure.
* `created_ids`, `completed_ids` and `reopened_ids` identify the current cards
  behind the summary. An empty array is not proof of zero when the matching
  count is `null`.

**Coverage.** Creation dates predate reporting. List changes are recorded
starting at `history_since` (first analytics migration). When `partial_history`
is true the selected start predates that marker. Days and windows entirely
before it have `null` movement/completion counts. A partially covered day or
period counts only recorded changes. Future dates contain no forecast.
Changing the selected completion columns recalculates the report.

## Agent API

Use `GET /api/v1/boards/{id}/analytics` for one board and `GET /api/v1/analytics`
for the accessible workspace. Send `Authorization: Bearer …` as a header.
These endpoints are read-only; a key with read access does not need write
permission to view its reports. The key's current grant **and** the issuer's
current permissions apply to every included board. Board and completion
preferences in the query never grant access. Browser cookies and bearer
authentication are not interchangeable.

The report format, planned date fields, coverage, counting and timezone rules
are the same as above. In workspace mode, `auto_done=1` permits at most 200
`done_for` overrides. Malformed query parameters return 400; analytical
requests share a limit of 30 per minute per issuer (429 with Retry-After).
The client can export daily rows and board totals to CSV from this response;
do not turn `null` (unknown) or future dates into measured zeroes. To list each
card's stage changes, use the separate card history rather than treating the
plan or the current-card snapshot as an event log.

## Editing the plan

```http
PUT /api/cards/27/schedule
Content-Type: application/json

{"board_id":12,"start_date":"2026-12-10","due_at":"2026-12-15T17:00:00+05:00","tz":"Asia/Almaty"}
```

Send both schedule fields; an empty string clears that field. `start_date`
is a civil calendar date, not creation time. `due_at` is an RFC 3339 instant
shared with the ordinary card dialog and the agent API. This endpoint
checks that the deadline's local date is not before the planned start.
Pass `board_id` to detect a card that moved to a different board while the
form was open. An inconsistent board returns 409. On success the response
is `{"ok":true}` and the server emits a card update. In the ordinary card
PATCH, omitting `due_at` preserves it, sending `""` clears it.

## Operation

On startup the application adds a nullable planned date, a coverage marker,
and transactional PostgreSQL triggers for card/list changes. Archive upgrades
add archive metadata and actor/column snapshots to those events. There is no
synthetic backfill. The triggers persist on a binary rollback. The migration
role needs permission to create/alter app objects and create or replace
PL/pgSQL functions and triggers. Event rows do not contain task descriptions
or comment bodies. Card or board deletion removes related events; archiving
does not. Reports use a read-only repeatable-read snapshot and indexed
event ranges.

Tests: run `go test ./...` for calendar validation. To include the handler,
migration and rollback checks, use an isolated disposable PostgreSQL server
on loopback and set `TRELLOLITE_TEST_PORT` to its port before
`go test -race -count=1 ./...`. Do not point tests at production.

## Archive and card history

* Open **Архив** on a board. Archive an individual task (including nested
  cards), or preview a bulk archive from the chosen completion column.
  Bulk selects top-level tasks whose last known entrance into the column
  was at least the selected number of 24-hour days ago. Reordering does not
  restart that clock; returning to the column or restoring a task does.
  Unknown legacy dates are excluded. Each selected root includes its
  nested tasks. Confirming recalculates the preview under locks; a changed
  selection, actor or eligibility returns 409 and requires a new preview.
* Archive preserves the task identity, description, assignee, scheduled
  dates, comments and movement history. Archiving a subtree detaches it
  from the live board. Old public share URLs are revoked permanently. If
  needed, create a new link explicitly after restoring.
* Restore returns the archived subtree to its original column. If that
  column was deleted or moved, explicitly choose a column on the same board.
  An external parent is reattached only when still in the target column;
  otherwise the restored root becomes top-level.
* The board archive and its CSV export are member-only. Cards disappear
  from active board, Gantt, workload, and agent actions while archived.
  Reports retain their historical creations, completions and moves. Delete
  board is blocked while archived cards remain to prevent accidental loss.
* Card history records creation, moves, deliberate order changes, column
  imports, archive and restore from transactional DB events. The before
  and after list, order and actor label are preserved, including later
  renames and key revocations. Earlier captured transitions remain, but
  authors or titles previously not captured remain unknown. Archived
  comments have a dedicated read-only route. Old binaries continue to
  hide detached cards but cannot browse or restore archive; their writes
  cannot supply verified actor labels. Roll forward to manage archives.
* Card history follows its ID across boards only for boards the viewer
  currently has permission to read. A cross-board import omits the
  inaccessible side; restricted-board-only events are not returned.
  Export uses the same rules and guards spreadsheet formulas in text.

Routes: `GET /api/boards/{id}/archive`, `GET /api/boards/{id}/archive/export`,
`POST /api/boards/{id}/archive/bulk` (preview and confirmation),
`POST /api/cards/{id}/archive`, `POST /api/cards/{id}/restore`,
`GET /api/cards/{id}/archive/comments`, and
`GET /api/cards/{id}/history?before=<event_id>` (at most 100 events per page).

## Work journal (XLSX)

Open **Work journal** using the spreadsheet icon in a board's header.
Select the specific active or archived cards to include. Search by code,
title, description or assignee, filter by column/status or completion date,
and choose individual matching cards. Changing filters does not clear earlier
selections. The export is limited to 500 cards.

The preview has five editable fields per selected card, matching the journal
format: Дата, Исполнитель, Заявитель, Оборудование, Описание работ. The completion
date is prefilled only when the card has an actual completed timestamp and is
marked complete, using the browser's local calendar date. The assignee is a
suggested executor; the title and description form an editable draft. Unknown
requester, equipment and completion dates remain blank. Editing the preview
does not update any original card or persist report data.

Download produces an ordinary Excel workbook with typed dates, text cells,
borders, wrapping, an autofilter, frozen headings, and the original five-column
layout. Formula-like text is exported as text, not a formula. No original
journal records or document metadata are embedded.

`POST /api/boards/{id}/work-journal` is session-only: each selected card ID must
belong to the authenticated board, including archived cards. The JSON body is
`{"rows":[{"card_id":123,"date":"2026-12-30","executor":"","applicant":"","equipment":"","description":"Work performed"}]}`.
The workbook is returned as a private, no-store attachment; changes are not
persisted. Re-select cards if they have been moved or deleted.
