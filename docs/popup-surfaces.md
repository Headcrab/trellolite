# Web overlays

TrelloLite uses native HTML dialogs for accessibility and focus, with shared
application styling and motion from `web/popups.css` / `web/popups.js`.

| Page | App-owned surfaces |
| --- | --- |
| Board | Board/list/card creation and edit, confirm, text and option prompts, date and time, assignee, card archive, groups and members, color palette/hex input, avatar/context menus, status/error toasts, clipboard fallback. |
| Analytics | Civil-date range, local date/time schedule editor, column/assignee/state filters, clipboard fallback. |
| Archive | Filter and destination options, restore/bulk confirmations, movement history, clipboard fallback. |
| Agents | One-time token, revoke, profile and inline status. |
| Administration | User, group, group members, confirmations and errors. |
| Profile / Settings | Options and errors, shared with the board. |
| Login / Register / Home / About / Privacy / Public share | No app-owned modal menus; inline messages stay inline. |

Native form models retain their existing constraints, keyboard cancellation and
request serialization. Range dates are civil dates, analytics times are local
wall values until the existing save handler validates them, and unchanged card
instants retain seconds and offsets. Destructive confirmation only accepts an
explicit affirmative action. Token, password and manual-copy surfaces are not
retained for exit animation; the one-time value is cleared at dismissal.

Classic mode uses short, restrained transitions. Liquid Glass uses layered rim
light, an elastic dialog and option entrance, animated selection/press response,
and compact notices. Content behind dense option lists is diffused; contrast and
transparency preferences override the material. Reduced motion disables
animation, preserving the controls, state and results. The approach is original
HTML/CSS/JavaScript, inspired by the [Liquid Glass UI demos](https://liquidglass.onemorethink.dev/docs),
not a port of their WebGL engine.

Browser-owned security/permissions, credential/autofill, login provider windows,
input keyboards and OS file selection stay with the browser. The application
does not intercept those prompts.
