# Board rules

Atrium vocabulary: a Garden holds fixed Spaces; Spaces hold Boards; Boards hold Cards (not "nodes") connected by edges.

## Spaces and Board types

- Fixed Spaces: Map, Brain, Work, Inbox, Archive.
- Board types: map, brain, plan, research, decision. The Inbox Board has type inbox.
- Each Garden has exactly one Map Board (the pinned overview, never archivable) and one Inbox Board (quick captures and unfiled agent findings).
- Brain and Work hold any number of typed Boards. Archive holds archived Boards whole and they stay searchable.
- Boards never nest. Portals are Cards that link to another Board by `target_board_id`.
- Board order is explicit inside each Space.
- Only active Brain and Work Boards can carry the Temporary flag: Map, Inbox and archived Boards reject it. A Temporary Board moves to Archive after 7 days without activity unless someone presses Keep. Keeping clears the flag and leaves it as a normal Board.

## Frames

- A Frame is a named visual group of Cards on one Board.
- Frames are explicit membership through `parent_id` on each Card: one Frame per Card, and a Card belongs to at most one Frame.
- Board Frames do not nest. Moving a Frame moves its member Cards. Dragging a Card in or out changes membership.
- Frames are not Boards and never appear in the sidebar.

## Cards

- Card kinds: sticky, note, question, decision, source, link, code, table, frame, heading, portal, chart, image, gif, sticker, voice, video, file/pdf, diagram, device.
- Text Cards hold `body.text`. Chart Cards hold inline `{ chartType: "bar" | "line" | "pie", columns: [labelColumn, valueColumn], rows: [{ label, value }] }`. Media Cards (including `sticker`) hold an `asset_id` into Assets plus a caption (`body.text`) and `filename`. Portal Cards hold `target_board_id`. Device-frame Cards (`device`) hold inline `body.text` plus a `body.frame` variant: `phone`, `tablet` or `desktop`.
- Local GIF pack picks create `sticker` Cards; online GIF search picks create `gif` Cards. Both are media Cards backed by Assets.
- Every Card may carry an optional status: `todo`, `in progress`, `blocked` or `done`.
- Every Card may carry free-form tags.
- Every Card may carry a source link: `source_paths` plus the `verified_commit` it was last checked at. Changing a source path clears the old verified commit unless a new one is given.
- Tracker Boards use Frame Cards as status columns and derive counts from Card statuses; there is no separate tracker Card kind.
- Media bytes live in the Garden as content-addressed Assets keyed by SHA-256; identical bytes are stored once.

## Templates

- Templates are snapshots copied when a new Board is created. They are not live links to the Board they came from.
- Built-in Templates are fixed and read-only; user-saved Templates are copied snapshots saved inside one Garden. Both appear in the New board menu.
- See the `templates` topic for the list.

## Revisions and safety

- Every Board, Card, edge and Diagram carries a `rev`. Updates and deletes require `expected_rev` (creating a new Board, Card, edge, Diagram or Mermaid import needs none); a missing value fails with `invalid`, and a mismatch fails with `stale_rev` and changes nothing.
- Each mutating MCP call runs in one transaction, bumps the affected revisions, appends one change row with actor and minimal patch, and is one undo step.
- Camera saves and Temporary Board touches bump the Board revision without appending a change row.
- The change log is read with `changes_since(rev, board_id?)`.
- `revert_change` reverts one agent batch and rejects person or system changes; it is a destructive tool, so call it with `dry_run: true` first and confirm with the returned single-use token. People undo only their own edits in the UI.

## App boundaries

- The app never edits or creates `AGENTS.md`. The skill lives outside the app and the person wires it into repository instructions.
- Reads never create a Garden and never write domain data. `create_garden` is explicit, project-scoped and never called by a read tool.
- All writes go through the Atrium MCP tools; there is no raw SQL tool.
