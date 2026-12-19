# Column ordering and scrolling

The board's manual order is shared. Moving a card with the agent API from another list without `new_index` puts it first; the latest committed arrival is first. An explicit zero-based index wins, including an index past the end to append. Same-list moves without an index still append. Use the observed `expected_list_id` and a stable idempotency key to guard concurrent moves/retries.

Open the column’s **⋯ → Sort cards** icon row: **Manual**, **A–Z**, or **Newest**. The active mode is shown below that header with a one-click **Restore board order**. This display preference survives a reload in the same browser for this account, board and column; it does not sync across devices or change anyone else’s order. With browser storage disabled it lasts only until reload. Selecting Manual clears the saved preference. Each sibling group is sorted separately. Dragging into or from that column requires restoring board order so a displayed position cannot silently change a different shared position.

Scroll the card area (wheel, touch, or focus it and use the keyboard) to browse a long column. Its heading and the adjacent columns stay in place. While dragging a card, the canvas scrolls at its left/right edges and the hovered card area scrolls at its own top/bottom. Short and empty columns expand their drop areas during the drag. Background board updates retain each column's scroll offset.

For an isolated local app and accounts configured as in `scripts/workspace.browser.cjs`, run `node scripts/column-flow.browser.cjs`. Do not point fixtures at production.
