# TrelloLite

**English** · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

A lightweight, self-hostable Kanban workspace for people and AI agents. People plan work and review results in the browser. Agents use a scoped API instead of clicking through the interface.

[Open on Railway](https://trellolite-production.up.railway.app/) · [Agent setup guide](integrations/agent/README.md) · [OpenAPI](web/openapi.json) · [Reporting and archive reference](docs/analytics.md)

## Boards for people

- **Professional icons**: choose one of 132 fixed outline glyphs (including industrial automation, CAD/surveying, development, media, maps, photography and AI) for a board, column or card, with an independent tint. Search in English or Russian, or browse categories. Use the board/card header icon action or the context menu. Remove the icon to restore the existing color marker; all legacy colors remain intact.
- Organize boards by project and grant groups access. Use **Mine** and **Groups** to filter boards.
- **Smart folders**: personal saved, combined filters across accessible boards; results are links to original cards, never copies. Nine presets, known column-entry age, and refresh on focus or every 15 seconds while visible. Agents have grant-scoped read-only presets and custom queries; human personal folders stay private.
- In **Personal board folders**, click a heading to fold or expand. Drag the heading to reorder any folder, including **No folder** (keyboard: Alt+↑/↓). Double-click or press F2 to edit the title in place; Enter saves and Escape cancels. Renaming **No folder** changes only its local caption, never board membership. Folder order, folded state and the dismissed hint are saved for this account in this browser. Drag any board’s title or color dot without opening it. Drop at a row edge in the same folder to reorder, or on a folder heading to move into it. Drop in the middle of another unfiled board to create a folder. Alt+↑/↓ also reorders within the current section. Folder board order and personal ordering of shared boards are per account in this browser; group permissions are unchanged.
- Add lists, nested cards, assignees, deadlines, colors, and comments. Drag cards between columns, lists between boards, and boards within the sidebar. Changes reach other open clients through Server-Sent Events (SSE). Board names and colors refresh in the sidebar even if another board is open; reconnecting clients read the current catalog. The in-memory event bus connects clients of the same server process; multi-replica installations require shared event distribution.
- Card grouping is off by default. Turn it on under **Settings → Interface → Card grouping** to see and drag nested cards. When off, all cards appear separately in their current columns; existing relationships and permissions stay intact. This preference is per account in this browser.
- To move a card to another board, drop it on the board name in the sidebar and choose a destination column. On touch screens or with a keyboard, use the card menu **⋯ → Move…**. The card and its subtasks keep their IDs. Existing private links work for people who can access the destination.
- On an active card, select **Edit** next to your comment or one posted by your agent. Only the author or, for agent comments, the owner of the original key can edit the text while they have board access. The original author stays visible alongside an **edited** label.
- Comments support Markdown on the web and Android. To edit on Android, enable **Edit my comments and those of my agents** under **Agent access** for a private phone key with write access.
- Drag a board or column by its colored dot or heading. In a scrollable sidebar, hold the title briefly before dragging, or use the dot immediately. Double-click or double-tap the dot for color, or the title to rename. Keyboard: focus a title and press **F2** to rename, **Alt + ↑/↓** to move a board or **Alt + ←/→** to move a column. Only board owners can rename, recolor or reorder their own boards.
- Double-click or double-tap a card to open it and edit its title. **Enter** on its focused title works too. On touch screens, drag a card by the dot. Double-tap the dot to change its color.
- The ellipsis next to **Groups** opens group management. Profile, agent access, appearance and language are under **Settings**.
- **Card codes** like `TL-98` combine a short project prefix (board when there’s no project) with the global numeric card ID. The server assigns codes to existing and new cards, including subtasks. Moving, renaming, archiving or restoring a card keeps its code. A copy has a new code.
- Click the code to copy it. To open a card across boards, enter the code in the top search box and press **Enter**. **Copy private link** inside the card copies `/?card=TL-98`. It opens the current board or archive after sign-in, subject to access. It never enables public sharing.
- Set **Task priority** when creating or editing a card: low, normal, high or critical. Leave it unset for no badge. In a column menu choose manual order, title, newest first, or **Priority** (most important first; ties keep manual order). Your choice is remembered separately for each column in this browser. You can drag between columns in any order. Restore manual order to reorder siblings.
- Use the responsive interface on phone or desktop. The browser UI supports English and Russian, light/dark/system themes, and keyboard navigation. This README is also available in Chinese.
- Sign in with a password or configured GitHub/Google OAuth. Verification and password reset use email. Public card links are optional; board and archive APIs require access.

## Connect an agent

1. Sign in to a verified account and open **Settings → Agent access** from the profile menu. Create a separate, expiring key for each agent. Select its boards. Access is read-only unless you explicitly allow changes. **Create boards** is a separate opt-in; boards created by the agent are added to that key’s scope.
2. Copy the key once into your client’s secret store. Set `TRELLOLITE_URL` to the trusted HTTPS origin without a path and `TRELLOLITE_TOKEN` to the key. Never put a key in a prompt, URL, command argument, or repository. The issuer can revoke a key and see recent actions.
3. Use **stdio MCP or CLI** with Node.js 22+ and [the standalone adapter](integrations/agent/trellolite.mjs), or use **REST `/api/v1`** with bearer authentication. The app URL is not a remote MCP endpoint; cloud clients that support HTTP tools can use REST directly.

Resolve an exact code using `resolve_card_code` with `{"code":"TL-98"}` or `GET /api/v1/card-refs/TL-98`. Use the returned numeric `id` and current `list_id` for subsequent operations. The `code` field is read-only.

Nest an existing card with `POST /api/v1/cards/{id}/parent` and `{"parent_id":57,"expected_parent_id":0}`. Both fields are required; use `0` for the list root. The parent must be in the same list, and the operation keeps the card's status, position and descendants. The request needs write access and an `Idempotency-Key`; refresh the card if the expected parent is stale (409).

The 18 tools cover identity, boards and members, snapshots, card search, creation and editing of lists/cards, assignments, moves, and comments. Archived cards are unavailable to agent tools. Example requests:

- “On the Release board, find cards about migration and return their IDs and deadlines. Read only.”
- “Create a Launch board with Queue, In Progress and Done. Add ‘Check sign-in’ to Queue. Return the IDs.”
- “Move this card to In Progress, comment that verification started, then check the board snapshot. On conflict, show the current state.”

Use IDs returned by TrelloLite. Retrying a write uses the **same** request ID and payload (`Idempotency-Key` in REST). A move checks the observed source column; on a conflict, reload rather than force the operation. See the [setup guide](integrations/agent/README.md) for MCP configuration, CLI examples and a staging demo.

To change colors on existing items, use `set_board_color`, `update_list` or `update_card` with `color: "#3b82f6"` (RGB hex) or `color: ""` to reset. The key needs write access to the board; changing the board color also requires the key issuer to own it. See [color examples](integrations/agent/README.md#5-изменить-цвет).

Rename an existing board using `update_board` with `board_id`, `title` and `request_id`. Only a write-enabled key whose issuer owns the board can rename it; omitted fields and existing card codes are preserved.

## People and agent assignments

In **Agent access → Agent profiles**, add a name and a notification email, then link one or more active keys. On the owner's own boards, an agent is selectable when a linked key covers the board. When rotating a key, link its replacement to the same profile. The profile ID and assignments survive rotation; removing all keys stops new assignments. The board directory exposes names and IDs, not agent mailboxes or key details.

Group managers can add or remove agent profiles under **Groups → Agents**. Only a profile owner who manages the group can add it, and any manager can remove it. Group profiles can be selected on shared boards only while a linked active key already grants that board. Group membership never expands a key's access.

- In a new or existing card, pick a **board member** or an **agent**. Assignment grants no access. Before moving cards or a whole list between boards, check assignees on subtasks too: each needs access to the destination.
- **Requested** records the original task request in the browser’s local time. It is separate from creation, the Gantt start date and the deadline. Leave it empty if unknown. Analytics separates human and agent workloads even when their numeric IDs match.
- A new assignment queues a private `/?card=TL-98` link for the verified member or the agent’s configured address. The recipient still needs board access. Editing other fields, selecting the same assignee again or unassigning queues no email. A saved card is not a delivery receipt.
- **Import past assignments** lets a board owner fill missing assignments and request dates silently, up to 100 cards per batch. Each row needs `code` and exactly one of `assignee_id` (person) or `assignee_agent_id` (profile), with optional `requested_at` in RFC 3339. Existing conflicting values reject the batch. The normal API uses `list_members` and `list_agents` to discover IDs.

## Plan and report

For a combined report, use the analytics icon beside **Boards** in the sidebar. It includes all boards available to the signed-in user, even when sidebar filters hide them. Select a completion column for each board in the breakdown, or open a board's individual report.

Open **Analytics** on a board. The Gantt chart distinguishes planned start-to-deadline bars, deadline-only or start-only markers, and tasks without dates. Set dates from the chart, filter by assignee or status, and open a card from its title.

- Pick a week, month, quarter, or a custom inclusive range of up to 366 days. The browser time zone is shown. Choose the completion column to calculate completed, reopened, open, and overdue counts.
- **Period report** counts creations, distinct tasks entering/leaving the completion column, and moves between columns. It includes active and archived cards still on this board. It is not a snapshot as of the period end: deleted cards and cards moved away are no longer counted.
- **Current workload** and overdue counts describe the board now and exclude archived cards. Gantt filters do not change report totals. Days without recorded history are shown separately from actual zeros. Older moves and actor names that were never recorded cannot be reconstructed.
- Download daily values and coverage metadata as CSV for the selected period, or print/save a PDF through the browser.

See [report definitions and API](docs/analytics.md).

## Archive and movement history

- On a card select **Archive** to hide it and its nested cards without deleting them. Open the board’s **Archive** to search by title, description, or ID, filter by old column, inspect notes, dates, comments, and history, or restore the group. The original column is suggested if it still exists; otherwise choose another column on the same board.
- For older completed work choose a column and minimum age, preview the matching cards, then confirm. This is manual batch cleanup, not a scheduled rule. Unknown legacy dates are excluded.
- The card journal shows recorded time, actor (human or agent), and source/destination when captured and accessible. Archive CSV includes cards and available events; analytics CSV covers the selected reporting period.
- Archiving revokes old public links. Restoring does not reactivate them. Archived cards are hidden from the live board, agent tools, Gantt, and current workload; their recorded events still count in period reports.

See [archive rules and routes](docs/analytics.md#archive-and-card-history).

## Run locally

With Docker and Compose installed:

```sh
docker compose up -d --build
docker compose logs -f app
```

Open [http://localhost:8080](http://localhost:8080). `docker compose down` stops the stack without removing its database volume. [Taskfile](taskfile.yml) alternatives: `task up`, `task logs`, `task down`.

For local Go development, start only PostgreSQL with `docker compose up -d db`, then run from the repository root:

```sh
export DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5433/trellolite?sslmode=disable'
go run ./server
```

Those credentials and disabled TLS are for the disposable local Compose service only. For PowerShell use `$env:DATABASE_URL = '…'`. Go 1.25+, PostgreSQL 16 in Compose; Node.js 22+ is only needed for the optional agent adapter.

## Deploy and configure

Build with the [Dockerfile](Dockerfile) and attach a PostgreSQL database. On Railway use the app’s actual internal HTTP port (default `8080`, configured by `ADDR`); HTTPS terminates at the platform. Set `DATABASE_URL` from the database service in the platform’s secret settings, not in Git.

| Purpose | Variables and notes |
| --- | --- |
| Server | `ADDR` (default `:8080`), `DATABASE_URL`. Use the database provider’s TLS settings. |
| Public URL | `PUBLIC_BASE_URL`: trusted HTTPS origin without a path. Defaults to Railway’s public domain when configured. Use the Railway service URL until a custom domain passes TLS verification. |
| Browser sessions | `COOKIE_SECURE=true` for HTTPS. `COOKIE_SAMESITE` defaults to `lax`; `SESSION_COOKIE_NAME` and `SESSION_TTL` are optional. |
| Email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, optionally `SMTP_USERNAME` and `SMTP_PASSWORD`. Configure a working transport for verification and reset. One-time links are held in the server process; multi-instance operation needs a shared token service. |
| Assignment mail | Use TLS SMTP (465 or STARTTLS) by default. For [Resend via HTTPS](https://resend.com/docs/add-a-domain) instead, set both `ASSIGNMENT_RESEND_API_KEY` (secret, sending only, scoped to the verified domain) and `ASSIGNMENT_RESEND_FROM` (plain address on that domain). Partial setup pauses assignment mail. The provider receives the recipient address, card code and private link. Use a trusted HTTPS origin: `ASSIGNMENT_ORIGIN` overrides `PUBLIC_BASE_URL` only for these links. Check actual inbox delivery separately from queue acceptance. |
| GitHub / Google | Optional `OAUTH_GITHUB_*` and `OAUTH_GOOGLE_*` variables (`CLIENT_ID`, `CLIENT_SECRET`, `REDIRECT_URL`). Register the exact callback `/api/auth/oauth/github/callback` or `/api/auth/oauth/google/callback` on the deployed origin. |

For local Compose see [`.env.example`](.env.example). The service variables passed through Compose are in [docker-compose.yml](docker-compose.yml). No agent keys are needed in server configuration.

**Database upgrades.** Back up before deploying. The app migrates the schema at startup, including agent credentials, schedule columns, archive metadata, and history triggers. The database role must be able to create and alter application objects, own or have appropriate privileges on the existing schema, and create/replace PL/pgSQL functions and triggers. A failed migration prevents startup; check logs and permissions rather than deleting data. An older binary cannot manage archived cards or record actor names reliably; keep the migrated database and roll forward to manage archives.

**After deployment.** Check `GET /api/health` for HTTP 200 and `"ok": true`. This checks the running app, not end-to-end login, mail or database transactions. Confirm browser sign-in, then use a test board to verify the analytics, archive/restore and agent setup; do not run integration tests against production.

## Develop and test

Go uses `net/http`, `database/sql`, pgx v5, and structured `slog` logs. The frontend uses plain HTML/CSS/JavaScript, Fetch and SSE. See [routes](server/api.go), [storage](server/store.go), [web entry](web/index.html) and [development tasks](taskfile.yml).

| API | Entry points |
| --- | --- |
| Authentication | `POST /api/auth/register`, `/api/auth/login`, `/api/auth/logout`; `GET /api/auth/me`, `/api/auth/providers`; password reset at `/api/auth/reset` and `/api/auth/reset/confirm`. |
| Boards and sharing | `/api/boards`, `/api/boards/{id}/full`, `/api/boards/{id}/events` (board SSE), `/api/boards/events` (authenticated catalog SSE), `/api/boards/{id}/groups`, `/api/my/groups`. |
| Lists and cards | `/api/boards/{id}/lists`, `/api/lists/{id}/cards`, `/api/cards/{id}`, `/api/cards/{id}/move`, `/api/cards/{id}/comments`, `PATCH /api/cards/{id}/comments/{commentID}`. |
| Planning and archive | [Reporting, scheduling, archive and history API](docs/analytics.md). |
| Agent tokens | [OpenAPI `/api/v1`](web/openapi.json); key management uses the signed-in browser. |
| Assignees | Session: `/api/me/agent-profiles`, `/api/me/assignment-import`, `/api/boards/{id}/agents`. Bearer: `GET /api/v1/boards/{id}/agents` returns eligible profile IDs and names. |

```sh
go vet ./...
go test ./...
node --test integrations/agent/test.mjs
```

For database integration tests, set `TRELLOLITE_TEST_PORT` to an isolated disposable PostgreSQL instance on loopback, then run `go test -race -count=1 ./...`. If port 8080 is taken, change the host port mapping for Compose or `ADDR` for a standalone server. For startup failures, inspect logs for database connectivity and migration errors first.

## License

MIT.

[Card and comment attachments: usage, access and limits](docs/card-attachments.md)
