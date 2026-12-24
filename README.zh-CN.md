# TrelloLite

[English](README.md) · [Русский](README.ru.md) · **简体中文**

一款可自行部署的轻量看板工具，面向团队成员和 AI 智能体。成员在浏览器中规划任务、查看进度；智能体通过拥有独立权限的 API 操作，不必模拟点击网页。

[打开 Railway 实例](https://trellolite-production.up.railway.app/) · [智能体接入指南](integrations/agent/README.md) · [OpenAPI](web/openapi.json) · [报表与归档参考](docs/analytics.md)

## 团队看板

- **专业图标**：为看板、列及卡片选择 32 种固定线性图标之一，独立设置色调。可从标题按钮或右键菜单打开图标选择器。移除图标会恢复原有颜色标记，不改变原来的颜色。
- **智能文件夹**：跨有权访问的看板保存个人组合筛选条件。结果是原始卡片的链接而非副本。包含九个预设、已知列进入时间、可见页面每 15 秒及获得焦点时更新。智能体可在密钥权限范围内只读查询预设或自定义条件；用户的个人保存视图不公开。
- 用项目组织看板，并向用户组授权。使用 **Mine（我的）** 和 **Groups（群组）** 过滤看板。
- 在**个人看板文件夹**模式下，单击标题可折叠或展开文件夹。拖动标题可调整任意文件夹（包括**无文件夹**）的顺序，也可使用 Alt+↑/↓。双击标题或按 F2 可就地编辑，Enter 保存，Esc 取消。重命名“无文件夹”仅更改本地显示名称，不改变看板归属。当前浏览器会按账户记住排序、折叠状态和已关闭的提示。无需打开看板，可拖动任意看板的标题或色点。拖到同一文件夹内相邻行的边缘可排序，拖到文件夹标题可移入。拖到另一块未归档看板的中央可新建文件夹。Alt+↑/↓ 也可以调整当前分区内的顺序。文件夹内的看板顺序和共享看板的个人顺序仅保存在当前浏览器的本账户下，不影响群组权限。
- 添加列表、嵌套卡片、负责人、截止时间、颜色及评论。可以在列之间拖动卡片，在看板之间移动列表，也可以在侧栏内对看板排序。其他已打开的客户端通过服务器发送事件（SSE）接收更新。 即使当前打开的是其他看板，所有具有相应权限的已连接客户端也会实时更新侧栏中的看板名称和颜色；重新连接时同步最新列表。
- 卡片分组默认关闭。在 **设置 → 界面 → 卡片分组** 中启用后，可查看和拖动嵌套卡片。关闭时，所有卡片均在各自的列中平铺，已有的关联和权限不会改变。此偏好只适用于当前浏览器中的当前账号。
- 将卡片拖到侧栏中的目标看板名称上，再选择目标列。使用触屏或键盘时，也可以通过卡片菜单 **⋯ → Move…** 完成操作。卡片及其子任务的编号保持不变；有权访问目标看板的用户仍可使用原来的私有链接。
- 在未归档的卡片中，点击自己或自己的智能体所发评论旁的 **Edit（编辑）**。只有仍有看板访问权限的原作者或智能体原密钥的所有者可以编辑相应的评论。编辑后会保留原署名，并显示 **edited（已编辑）** 标记。
- 网页版和 Android 版的评论均支持 Markdown。如需在手机上编辑，请在 **Agent access** 中为有写入权限的个人手机密钥开启 **Edit my comments and those of my agents**。
- 拖动彩色圆点或标题即可对看板和列排序。在可滚动的侧栏中，先短按住标题再拖动，或直接拖动圆点。双击圆点修改颜色，双击标题重命名。聚焦标题后按 **F2** 重命名，按 **Alt + ↑/↓** 移动看板，按 **Alt + ←/→** 移动列。只有看板所有者可以修改看板名称、颜色和顺序。
- 双击或双点卡片将其打开，也可聚焦标题后按 **Enter**。进入卡片后即可编辑标题。触屏上拖动圆点移动卡片，双点圆点更改颜色。
- **Groups（群组）** 旁的省略号按钮打开群组管理。个人资料、智能体访问、主题和语言位于 **Settings（设置）** 下。
- **卡片编号**（如 `TL-98`）由项目简称和全局唯一的数字 ID 组成。没有项目时使用看板简称。系统自动为已有卡片、新建卡片及子任务分配编号。重命名、跨看板移动、归档或恢复均不会改变编号；复制会生成新编号。
- 点击编号即可复制。在顶部搜索框输入完整编号并按 **Enter**，可跨看板打开卡片。在卡片中选择 **Copy private link（复制私有链接）** 可复制 `/?card=TL-98` 形式的链接。登录后需具有相应权限才能查看当前看板或归档中的卡片。此操作不会开启公开分享。
- 可在每列菜单中选择手动排序、按标题排序或最新优先。浏览器会分别记住各列的设置；无论选择哪种排序，都可以跨列拖动卡片。若要手动调整同级卡片的顺序，请恢复手动排序。
- 响应式界面适配手机和桌面，支持键盘操作、浅色/深色/跟随系统主题。浏览器界面支持英语和俄语；本 README 另有简体中文版。
- 可以使用密码登录，也可以启用 GitHub 或 Google OAuth。验证邮箱和重置密码通过邮件进行。卡片公开链接可单独创建；看板和归档 API 均需访问权限。

## 接入智能体

1. 使用已验证邮箱的账户登录，在个人菜单中打开 **Settings（设置）→ Agent access（智能体访问）**。为每个智能体创建独立的限时密钥，并选择授权看板。默认仅允许读取；修改内容和创建看板需分别授权。智能体新建的看板会加入该密钥的授权范围。
2. 密钥只显示一次。请将它保存在客户端的密钥管理器中。将 `TRELLOLITE_URL` 设置为不带路径的可信 HTTPS 站点地址，将 `TRELLOLITE_TOKEN` 设置为密钥。不要将密钥放入提示词、URL、命令参数或代码仓库。签发者可以撤销密钥并查看近期操作。
3. 使用 Node.js 22+ 运行 [独立适配器](integrations/agent/trellolite.mjs)，以 **stdio MCP 或 CLI** 接入；也可以用 Bearer 认证直接访问 **REST `/api/v1`**。应用地址不是远程 MCP 端点。支持 HTTP 工具的云端客户端可直接调用 REST。

按完整编号查找时，可调用 `resolve_card_code` 并传入 `{"code":"TL-98"}`，或请求 `GET /api/v1/card-refs/TL-98`。后续操作使用返回的数字 `id` 和当前的 `list_id`。字段 `code` 为只读。

使用 `POST /api/v1/cards/{id}/parent` 和 `{"parent_id":57,"expected_parent_id":0}` 将现有卡片设为子卡片。两个字段都是必填项，`0` 表示列表根层级。父卡片必须位于同一列表，原卡片的状态、位置和下级卡片不变。请求需要写入权限和 `Idempotency-Key`；若当前父卡片已变化（409），请重新读取卡片。

18 个工具可检查身份及权限、读取看板快照与成员、搜索卡片、创建及编辑列表和卡片、分配负责人、移动卡片以及读写评论。智能体不能操作已归档卡片。示例：

- “在‘发布’看板查找与迁移有关的卡片，列出 ID 和截止时间。只读。”
- “创建‘上线’看板，包含‘待办’、‘进行中’、‘已完成’三列。在待办中添加‘检查登录’，返回相应 ID。”
- “将此卡片移到‘进行中’，评论说明已开始验证，然后检查最新的看板快照。有冲突时只报告当前状态。”

使用 TrelloLite 返回的 ID。重试写操作时使用**同一**请求 ID 和原参数（REST 中对应 `Idempotency-Key`）。移动卡片时，服务端会核对预期的来源列；有冲突时请刷新数据。[接入指南](integrations/agent/README.md) 包含 MCP 配置、CLI 示例和测试环境演示。

通过 `set_board_color`、`update_list` 或 `update_card` 设置现有对象的颜色，例如 `color: "#3b82f6"`。传入 `color: ""` 可恢复默认。密钥须有权编辑该看板；修改看板本身的颜色还要求签发者是看板所有者。请参阅[颜色示例](integrations/agent/README.md#5-изменить-цвет)。

要重命名看板，请使用 `update_board`，并传入 `board_id`、`title` 和 `request_id`。仅当密钥签发者拥有该看板且密钥具有写入权限时才可操作。未指定的字段和已有卡片编号保持不变。

## 为成员或智能体分配任务

打开 **Agent access → Agent profiles → Add agent**，填写名称和接收通知的邮箱，并关联一个或多个有效密钥。看板所有者的智能体在其关联密钥已有看板权限时可被选为负责人。轮换密钥时，将新密钥关联到原档案，档案 ID 和现有分配保持不变。解除所有关联后，该智能体将不再接受新分配。看板目录只显示智能体的名称和 ID，不返回邮箱或密钥详情。

组管理员可在 **Groups → Agents** 添加自己拥有的智能体档案，任何该组管理员均可移除已加入的档案。只有关联的有效密钥已获共享看板权限，才能在该看板选择该智能体。加入组不会扩展密钥的权限。

- 在新建或编辑卡片时选择**看板成员**或**智能体**。分配任务本身不会授予访问权限。跨看板移动卡片或列表前，所有负责人（包括子任务负责人）都必须有权访问目标看板。
- **Requested** 按浏览器本地时区显示原始任务提出时间，与卡片创建时间、甘特图计划开始日期、截止时间相互独立。未知时留空。即使成员和智能体的数字 ID 相同，工作量统计也会区分两者。
- 更换负责人时，系统将带有 `/?card=TL-98` 私有链接的邮件加入队列，收件人为成员的已验证邮箱或智能体的通知邮箱。打开卡片仍需看板权限。只编辑其他字段、再次选择同一负责人或取消分配均不会触发邮件。保存成功不等于邮件已送达。
- 看板所有者可使用 **Import past assignments** 静默补录，每批最多 100 张卡片。提供 `code`、`assignee_id`（成员）或 `assignee_agent_id`（档案）二选一，以及可选的 RFC 3339 时间 `requested_at`。若与现有值冲突，整批将被拒绝。通过 `list_members` 和 `list_agents` 查询可用 ID。

## 排期与报表

点击侧栏 **Boards（看板）** 旁的分析图标，即可查看当前用户有权访问的全部看板汇总，侧栏筛选条件不会限制汇总范围。可在明细表中为各看板设置完成列，也可进入单个看板的报表。

在看板中打开 **Analytics（分析）**。甘特图分别显示计划起止区间、只有一个日期的标记以及未排期任务。可在图中修改日期，按负责人或状态过滤任务，或点击标题打开卡片。

- 可选择一周、本月、季度，也可自定义不超过 366 天的区间，起止日均包含。报表采用浏览器时区并显示该时区。选择完成列后，才会计算完成、重新打开、当前未完成和逾期的指标。
- **期间报表**统计创建的卡片、进入或离开完成列的去重任务以及列间移动次数。统计范围包括仍属于本看板的活动和已归档卡片。这不是期末快照；删除或移出本看板的卡片不再纳入统计。
- **当前工作量**和逾期反映当前状态，不含已归档卡片。甘特图筛选不改变全看板汇总数据。无历史记录与实际为零分别显示。以前未记录的移动事件和操作人姓名不能补推。
- 可将选定期间的每日数据和历史覆盖范围下载为 CSV，也可以通过浏览器打印或另存为 PDF。

参见[计算规则和 API](docs/analytics.md)。

## 归档与移动记录

- 在卡片中选择 **Archive（归档）**，不删除数据即可隐藏卡片及其子任务。从看板打开 **Archive（归档）**，可按标题、描述或 ID 搜索，按原列过滤，查看备注、日期、评论和记录，或恢复整组卡片。原列存在时会优先选择；若原列已不可用，请在同一看板选择其他列。
- 要批量归档已完成的旧任务，请选择完成列和最短停留天数，预览符合条件的卡片，再确认。这是手动批处理，不是定时规则。无法确认进入该列日期的旧卡片不会被选中。
- 记录展示可访问且已采集的时间、操作人（成员或智能体）、来源列和目标列。归档 CSV 包含卡片及可访问的事件；分析 CSV 对应所选报表期间。
- 归档会撤销原有公开链接，恢复卡片不会重新启用这些链接。活动看板、智能体工具、甘特图和当前工作量不显示归档卡片；已经记录的事件仍计入期间报表。

参见[归档规则和路由](docs/analytics.md#archive-and-card-history)。

## 本地运行

安装 Docker 和 Compose 后执行：

```sh
docker compose up -d --build
docker compose logs -f app
```

打开 [http://localhost:8080](http://localhost:8080)。`docker compose down` 会停止服务并保留数据库卷。也可用 [Taskfile](taskfile.yml) 中的 `task up`、`task logs`、`task down`。

如需本地 Go 开发，先运行 `docker compose up -d db` 启动 PostgreSQL，然后在仓库根目录执行：

```sh
export DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5433/trellolite?sslmode=disable'
go run ./server
```

示例密码和禁用 TLS 的配置仅用于本地临时 Compose 数据库。PowerShell 中可用 `$env:DATABASE_URL = '…'`。需要 Go 1.25+；Compose 使用 PostgreSQL 16。仅在运行智能体适配器时需要 Node.js 22+。

## 部署与配置

用 [Dockerfile](Dockerfile) 构建应用并连接 PostgreSQL。在 Railway 上使用应用实际监听的内部 HTTP 端口，默认 `8080`，由 `ADDR` 配置。HTTPS 由平台终止。将数据库服务提供的 `DATABASE_URL` 放入部署平台的机密配置，不要提交至 Git。

| 用途 | 变量与说明 |
| --- | --- |
| 服务器 | `ADDR`（默认 `:8080`）、`DATABASE_URL`。使用数据库服务商要求的 TLS 设置。 |
| 公网地址 | `PUBLIC_BASE_URL`：不带路径的可信 HTTPS 站点地址。未配置时，若 Railway 提供了公开域名则使用该域名。自定义域名通过 TLS 检查前，请使用 Railway 服务地址。 |
| 浏览器会话 | HTTPS 下设置 `COOKIE_SECURE=true`；`COOKIE_SAMESITE` 默认为 `lax`，可选设定 `SESSION_COOKIE_NAME` 和 `SESSION_TTL`。 |
| 邮件 | `SMTP_HOST`、`SMTP_PORT`、`SMTP_FROM`；可选 `SMTP_USERNAME` 和 `SMTP_PASSWORD`。邮箱验证和密码重置需要可用的 SMTP。一次性链接保存在服务器进程中；多实例部署需要共享令牌服务。 |
| 分配通知 | 默认使用 TLS SMTP（465 或 STARTTLS）。如需改用 [Resend HTTPS API](https://resend.com/docs/add-a-domain)，请同时设置 `ASSIGNMENT_RESEND_API_KEY`（仅允许从已验证域名发送的密钥）和 `ASSIGNMENT_RESEND_FROM`（该域名下不含显示名称的邮箱地址）。配置不完整时暂停发送分配通知。服务商会收到收件地址、卡片编号及私有链接。请使用可信的 HTTPS 站点地址；`ASSIGNMENT_ORIGIN` 仅为这些链接覆盖 `PUBLIC_BASE_URL`。请分别检查队列状态及邮件是否送达。 |
| GitHub / Google | 可选 `OAUTH_GITHUB_*` 和 `OAUTH_GOOGLE_*`（`CLIENT_ID`、`CLIENT_SECRET`、`REDIRECT_URL`）。在对应服务注册与实际站点完全一致的回调地址，路径为 `/api/auth/oauth/github/callback` 或 `/api/auth/oauth/google/callback`。 |

本地 Compose 配置可参考 [`.env.example`](.env.example)；传给容器的环境变量见 [docker-compose.yml](docker-compose.yml)。无需在服务器环境变量中预置智能体密钥。

**数据库升级。** 部署前备份数据库。应用启动时会迁移数据库 schema，包括智能体密钥、排期字段、归档元数据以及记录触发器。数据库角色须能创建和修改应用对象，有权使用现有 schema，并能创建或替换 PL/pgSQL 函数及触发器。迁移失败会阻止应用启动；请检查日志和权限，不要删除数据。旧版程序不能管理归档，也不能可靠地记录操作人。应保留已经迁移的数据库，重新部署新版程序后再管理归档。

**部署验收。** 检查 `GET /api/health` 是否返回 HTTP 200 和 `"ok": true`。它仅证明应用正在运行，不代表登录、邮件或数据库事务的端到端验证已经完成。确认浏览器登录，然后通过测试看板验证报表、归档/恢复及智能体接入；不要对生产库执行集成测试。

## 开发与测试

后端使用 Go 的 `net/http`、`database/sql`、pgx v5 及 `slog` 结构化日志。前端为原生 HTML/CSS/JavaScript，使用 Fetch 和 SSE。参见[路由定义](server/api.go)、[存储层](server/store.go)、[网页入口](web/index.html)和[开发任务](taskfile.yml)。

| API | 常用入口 |
| --- | --- |
| 身份验证 | `POST /api/auth/register`、`/api/auth/login`、`/api/auth/logout`；`GET /api/auth/me`、`/api/auth/providers`；密码重置：`/api/auth/reset` 和 `/api/auth/reset/confirm`。 |
| 看板与访问权限 | `/api/boards`、`/api/boards/{id}/full`、`/api/boards/{id}/events`（SSE）、`/api/boards/{id}/groups`、`/api/my/groups`。 |
| 列表与卡片 | `/api/boards/{id}/lists`、`/api/lists/{id}/cards`、`/api/cards/{id}`、`/api/cards/{id}/move`、`/api/cards/{id}/comments`、`PATCH /api/cards/{id}/comments/{commentID}`。 |
| 排期与归档 | [报表、排期、归档和记录 API](docs/analytics.md)。 |
| 智能体密钥 | [OpenAPI `/api/v1`](web/openapi.json)；密钥通过已登录的浏览器管理。 |
| 负责人 | 登录会话：`/api/me/agent-profiles`、`/api/me/assignment-import`、`/api/boards/{id}/agents`。Bearer：`GET /api/v1/boards/{id}/agents` 返回可选档案的 ID 和名称。 |

```sh
go vet ./...
go test ./...
node --test integrations/agent/test.mjs
```

如需集成测试，请用 `TRELLOLITE_TEST_PORT` 指向回环地址上的隔离临时 PostgreSQL 实例，然后运行 `go test -race -count=1 ./...`。如 8080 端口已被占用，可修改 Compose 的主机端口映射或独立服务的 `ADDR`。启动失败时，优先检查数据库连接和迁移日志。

## 许可证

MIT。

[卡片和评论附件：使用方法、访问权限及限制](docs/card-attachments.md)
