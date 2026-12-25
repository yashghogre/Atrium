# Recipes

Recipes are the short workflows agents follow on an Atrium Board. Read the `board-rules` topic first if you are new to the Garden.

## Read before you edit

1. `list_gardens` — see registered Gardens when you are not already scoped to one.
2. `list_boards` — find the right Board and its `rev`.
3. `get_board_outline(board_id)` — read the compact Board map: Frames, Cards with title/snippet/status/tags/position, edge counts and diagram summaries. Never expect full Card bodies here.
4. `get_context()` — check what the person is looking at: active Board, selected Cards and diagram nodes, camera and recent changes. When no UI context exists the result falls back to the requested Board or the Garden's Map Board, an empty selection, the default camera and recent changes.
5. `search(query)` — find Cards by words, status or tags when you do not know the Board.
6. `get_node(id)` — read one Card's full body, properties, media metadata, edges, backlinks, neighbours, diagram graph (for diagram Cards) and `rev`.
7. `get_subgraph(id, depth?)` — read connected Cards and edges one or two hops out; for diagram Cards it includes the diagram's nodes and edges when graph data exists.

Only after reading should you plan edits. Keep the Board's structure and existing titles in mind.

## Tags, status and source links

- Use status for work state: `todo`, `in progress`, `blocked`, `done`; clear it with `null` when no state applies.
- Use short, consistent tags across Cards so `search` with `tags` finds related work.
- Add a source link (`source_paths` and `verified_commit`) whenever a Card claims something about code or a document. Point at the real path and the commit you checked; update the commit when you re-verify. Never invent a commit.
- Put findings on the Board the person is using: the Map Board for overview notes, Inbox for unfiled captures, or the relevant Brain/Work Board. Do not create a new Board without a reason.

## Revision etiquette

- Read the item's current `rev` immediately before editing and send it as `expected_rev`.
- A `stale_rev` error means someone else changed the item. Re-read it with `get_node` (or the Board), merge your intended change and retry once. Never retry blind.
- Group related edits into one `patch_board` call: one transaction, one change row, one undo step.
- Do not edit while a person has the same Card open with unsaved text; their editor keeps their draft and shows a conflict banner.
- After writing, re-read the affected Card or outline and use `render_png` when layout matters.

## Safe writes

- Prefer small, reversible batches over large rewrites.
- Destructive tools (`delete_nodes`, `delete_edges`, `delete_diagram_elements`, `revert_change`) first run with `dry_run: true`; read the summary, then repeat with the returned single-use confirmation token and the same targets/rev. Tokens are short-lived and bound to the Garden, actor, operation and target revisions.
- Only revert your own batches with `revert_change(rev)` from `changes_since`; person and system changes are `forbidden`. Run `revert_change` with `dry_run: true` first and confirm with the returned token.
- Before a long pause or a new session, call `changes_since(last_seen_rev)` to re-sync. Pass `board_id` to narrow to one Board.
- MCP reads never create a Garden and never modify data. Never call `create_garden` unless the person explicitly asked for a new Garden in the current project folder.
- Never edit or create `AGENTS.md`; it belongs to the person's repository, not the app or an agent task.

## Review recipe

For reviewing code, ADRs or documents against a Board, read the `review` topic with `read_skill("review")`. In short:

1. Call `validate_board(board_id)` for deterministic checks (broken edges, missing icons or shapes, dangling source paths, stale verified commits, layout warnings). It never auto-fixes anything.
2. Read the Board with `get_board_outline` and the Cards you are reviewing with `get_node`; follow `source_paths` and the relevant `docs/adr/` files in the repository.
3. Compare claims and diagrams against the code, ADRs or documents at `verified_commit`, then write each finding as a Card with status, tags and a source link instead of editing other people's Cards in place.
4. Call `changes_since` when you finish so the person can review your findings. Do not edit `AGENTS.md`.
