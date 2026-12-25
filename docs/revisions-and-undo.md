# Revisions, change log, undo and live updates

Atrium writes through the single local daemon. Every row that can be edited carries a `rev`
number, and every mutating batch appends one row to the Garden's `changes` table.

## Revisions (compare-and-swap)

- Creates start at `rev: 1` and need no `expected_rev`.
- Updating or deleting an existing Board, Card or edge requires `expected_rev` (the loaded
  revision). A missing value is a structured `invalid`; a mismatch is a structured
  `stale_rev` and leaves data unchanged.
- A successful update bumps `rev`. Card deletes detach Frame members (bumping their `rev`)
  and remove incident edges in the same transaction.
- Camera saves (`PATCH /api/boards/:id/camera`) also require `expected_rev` and bump the
  Board's `rev`. Camera changes are view state, not document history: they broadcast a
  `board.camera` WebSocket event so other clients update the Board rev, but they append no
  change-log row and are never undone.
- Opening a live Temporary Board refreshes `temp_until` and bumps its `rev` the same way: a
  `board.touch` event updates other clients' revisions without a change-log row.

## Change log

Each batch stores `rev` (the Garden-wide change revision, separate from row `rev`), `actor`,
`actor_kind` (`person`, `agent` or `system`), `op`, `board_id`, `node_id`, `patch_json`,
`created_at` and `reverted_by_rev`. The patch carries before/after row snapshots and Space
order before/after so it can be inverted exactly.

- HTTP and UI writes default to `actor: "person"`.
- MCP writes send the trusted headers `x-atrium-actor-kind: agent` and
  `x-atrium-actor: <label>`; the label comes from `ATRIUM_AGENT_LABEL` when set, otherwise the
  MCP handshake `clientInfo.name`, otherwise `"Agent"`.
- Automatic Temporary Board expiry is logged as `actor: "system"`.
- Flipping the per-Garden read-only switch logs one `garden.settings.update` row and saving a
  Board as a Template logs one `template.save` row, each with its actor and one WebSocket `change`
  event so other open UIs refresh settings and Template lists.
- Read it with `GET /api/gardens/:id/changes?since=<changeRev>` (optional `board_id`, `limit`)
  or MCP `changes_since`.

Rows affected by a batch include Cards moved with a Frame, detached Frame members, and
incident edges removed with a Card.

## Revert and undo

- MCP `revert_change(rev)` inverts one **agent** change batch in one immediate transaction,
  bumps the restored rows' revisions, appends a new `revert` change row and marks the
  original `reverted_by_rev`. It is destructive, so it uses the two-step confirmation flow:
  `dry_run: true` returns a summary and single-use `confirmation_token` bound to the Garden,
  actor, operation, change rev and affected revisions; the real call requires that token.
  Reverting a person/system change is `forbidden`; a missing change is `not_found`; an
  already-reverted or revert/undo change is rejected; a later edit to the same data makes
  the revert fail with `stale_rev` instead of clobbering it. Invalid, expired, reused or
  mismatched tokens fail structured and change nothing.
- `POST /api/gardens/:id/undo` (used by ⌘Z / Ctrl+Z) reverts only the person's most recent
  un-reverted own change. Agent and system changes are never selected. A newer edit to the
  same data returns `stale_rev`. The shortcut is ignored inside inputs, textareas and
  contenteditable elements so native text undo keeps working there.
- `garden.settings.update` and `template.save` are logged and broadcast but are not invertible
  document edits: `revert_change` on them fails with structured `invalid` and changes nothing,
  and person undo skips them to undo the latest undoable edit instead.
- Both endpoints append a new change row and broadcast it over WebSocket.

## Live updates and the conflict banner

Every mutation broadcasts a `change` event over the authenticated `/ws` socket:
`{ type: "change", garden_id, origin, change_rev, actor, actor_kind, op, board_id, node_id,
changed: { boards, cards, edges }, created_at }` (`change_rev` is `null` for `board.camera`
and `board.touch`, which include `board_rev`). The UI sends its per-tab `x-atrium-origin`
header and WebSocket `origin`, and ignores events carrying its own origin so own writes do
not trigger refetch loops.

When another session changes a Card whose text editor is open with unsaved text, the draft
stays, the Card updates to the new server revision, and a banner offers **Show agent's
version** (replace the editor with the server text and adopt its revision) or **Keep mine**
(keep the draft and adopt the current revision so the next save is an explicit overwrite).
Saving always sends `expected_rev`; a stale save surfaces the same banner and never silently
overwrites.
