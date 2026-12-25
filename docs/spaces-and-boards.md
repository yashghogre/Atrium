# Spaces, Boards, order, Archive and Temporary

Rules implemented in `packages/core/src/boards.ts` and `packages/core/src/templates.ts`.

## Fixed Spaces and fixed Boards

- Spaces are fixed: `map`, `brain`, `work`, `inbox`, `archive`.
- `map` holds exactly one `map` Board (title `Map`); `inbox` holds exactly one `inbox` Board (title `Inbox`). Both are created with the Garden.
- New Boards are created only in `brain` or `work` with type `brain`, `plan`, `research` or `decision`. Creating directly in `map`, `inbox` or `archive`, or with type `map` / `inbox`, is rejected with `invalid`.
- The fixed Map and Inbox Boards cannot be renamed, moved, reordered, archived or made temporary; any such update is rejected with `invalid`.

**Choice:** the spec says Temporary is a flag "on any Board" and that expiry moves the Board to Archive. Because Map and Inbox must each keep exactly one Board in their own Space, putting the flag on them would let 7 days of inactivity archive them and break that invariant. So Temporary is available on every active Brain and Work Board and rejected on Map, Inbox and already-archived Boards. Archiving a Board clears its Temporary flag because Archive no longer expires it.

## Templates

Built-ins are fixed snapshots in core: `map`, `brain`, `plan`, `research`, `decision`, `tracker`, `temporary`.
`map` is reserved for the fixed Map Board and is not creatable. Every other template copies its starter Cards (`heading`, `note`, `question`, `decision`, `source`, `link`, `sticky`, `frame` with `body_json = {"text":"..."}`) at creation; later edits to the Board never touch the template.

- `brain` defaults to Brain / type `brain`; `plan`, `research`, `decision`, `tracker` default to Work with their type.
- `tracker` copies four Frame Cards titled `Todo`, `In progress`, `Blocked`, `Done` with five starter Cards (two Todo and one each in In progress, Blocked and Done) carrying the matching status. See [card-properties.md](card-properties.md).
- `temporary` has no own type: it defaults to `brain` in Brain and `plan` in Work unless a type is given, and sets the Temporary flag.
- Creating with only a type (`brain`, `plan`, `research`, `decision`) makes an empty Board of that type.

## Order

- Each Space keeps explicit dense `sort_order` values starting at 0.
- Creating a Board appends to its Space (or inserts at `order` when given).
- Updating a Board with `order` reindexes it within its Space; adding `space` moves it to Brain or Work, appending unless `order` is given.
- Out-of-range orders and moves to Map, Inbox or Archive (use `archive: true`) are rejected with `invalid`.
- Incidental renumbering of neighbour Boards does not bump their `rev`; the Board being moved/edited does.

## Archive

- `archive: true` moves an active Brain/Work Board whole to `archive`, sets `status: "archived"`, clears `temp_until`, bumps `rev` and appends it to the Archive list.
- Archived Boards stay out of Brain/Work lists, remain in `GET /api/gardens/:id/boards` with `space: "archive"`, and open with all Cards intact.
- Archived Boards cannot be moved or reordered back out (`invalid`); renaming an archived Board is allowed. Re-archiving is a no-op.

## Temporary, activity and expiry

- Setting `temporary: true` writes `temp_until = now + 7 days`.
- Activity means **opening** a Board (`GET /api/boards/:id`, which refreshes `temp_until` to `now + 7 days` and bumps `rev`) or **editing** the Board (`PATCH /api/boards/:id` that keeps the flag set, including rename, move, reorder and setting the flag again). Listing Boards does not refresh activity.
- **Keep** (`keep: true`, or `temporary: false`) clears `temp_until` and leaves the Board active.
- Expiry is deterministic: every Board access (list, open, create, update) first sweeps the Garden and moves each active Temporary Board with `temp_until <= now` to Archive whole, clearing the flag and bumping `rev`.
- `ATRIUM_NOW_MS` pins the daemon's clock for tests; advancing it and restarting the daemon exercises the real sweep.

## Errors

All Board failures return `{ "error": { "code", "message" } }` with HTTP statuses: `invalid` 400, `forbidden` 403, `not_found` 404, `stale_rev` 409. `stale_rev` is returned when `expected_rev` does not match the Board's current `rev`.

## HTTP and MCP surface

- `GET /api/templates` — built-in Template summaries.
- `POST /api/gardens/:id/boards` — `{ type?, template?, space?, title?, temporary?, order? }` → `201 { board, cards }`.
- `PATCH /api/boards/:id` — `{ title?, space?, order?, archive?, temporary?, keep?, expected_rev }` → `{ board, summary }` (`expected_rev` is required).
- MCP `create_board` and `update_board` wrap the same endpoints (`update_board(board_id, patch, expected_rev)`) and return `{ ok, board, ids, rev, summary }`.
- MCP `list_boards` returns each Board's `space`, `type`, `title`, `status`, `temporary`, `temp_until`, `sort_order`, `rev`, `card_count` and `updated_at`.
