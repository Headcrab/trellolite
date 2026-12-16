# Board reports and schedule

Reports are for signed-in board participants. They use the same session and
board access checks as the card editor. The manager endpoints do not accept
agent tokens. An agent's board operations are included in the same report.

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
  board, including nested cards. These are not snapshots at the end of the
  selected reporting period. `entered_at` is the last recorded entry to the
  current list on this board (including imports), not the last edit. It is
  absent if an older card has no such record.
* `summary` counts over the whole window, `daily` over each local day. Each
  covers only **cards still on this board**. Deletion or moving a card away
  removes it from reports. Original `created_at` is used even when a card
  arrived from a different board. Transitions are local to this board.
* `created` counts cards created. `moves` counts transfers between columns,
  not reorders, imports or creation. Each nested card changing columns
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
and transactional PostgreSQL triggers for card/list changes. There is no
synthetic backfill. The triggers work with the preceding application build;
they persist on a binary rollback. The initial migration needs permission
to create PL/pgSQL functions and triggers. Events hold IDs and timestamps,
not titles or comments. They are removed on card or board deletion. The
report uses a read-only repeatable-read snapshot and indexed event ranges.

Tests: run `go test ./...` for calendar validation. To include the handler,
migration and rollback checks, use an isolated disposable PostgreSQL server
on loopback and set `TRELLOLITE_TEST_PORT` to its port before
`go test -race -count=1 ./...`. Do not point tests at production.
