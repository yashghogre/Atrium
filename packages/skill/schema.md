# Schema and quick reference

## Resolving the Garden

- Transports: stdio via `atrium mcp`, or loopback HTTP `POST http://127.0.0.1:<port>/mcp` with `Authorization: Bearer <token>` (port and token live owner-only in `~/.atrium/daemon.json`, written by `atrium open`). Both expose the same tools, schemas, annotations, structured errors and actor labels.
- By default every tool uses the Garden for the current project folder (walks up from cwd to `.atrium/atrium.sqlite`; over HTTP this is the daemon's project folder).
- Pass `garden_id` only to target another registered Garden explicitly.
- `list_gardens` needs no Garden or `garden_id`.
- Reads never create a Garden, never modify data and never edit `AGENTS.md`.
- Unknown or missing items return structured errors: `{ "error": { "code", "message" } }` with codes `invalid`, `not_found`, `forbidden` or `stale_rev`.

## Tool groups

### Understand (read-only, `readOnlyHint: true`)

| Tool | Input | Returns |
|---|---|---|
| `list_gardens` | none | Registered Gardens: id, name, path, db_path, created_at, last_opened_at |
| `list_boards` | `garden_id?` | Garden info and Boards by Space with type, status, temporary, order, rev, card_count, updated_at |
| `get_board_outline` | `board_id`, `garden_id?` | Board summary, Frames with member ids, Cards with id/kind/title/snippet/status/tags/position/parent_id/rev/edge counts, Board edge count, diagram summaries and counts |
| `get_context` | `board_id?`, `garden_id?` | Active Board, selected Cards, selected diagram id and node ids, camera, recent changes, source (`ui` or `fallback`) |
| `search` | `query`, `garden_id?`, `board_id?`, `kinds?`, `tags?`, `limit?` | Compact matches with ids, kinds, status, tags and snippets |
| `get_node` | `id`, `garden_id?` | Full Card: kind, body, geometry, style, status, tags, source link, rev, updated_at/updated_by, edges, backlinks, neighbours, media metadata, diagram graph |
| `get_subgraph` | `id`, `depth?` (1–2, default 1), `garden_id?` | Connected Cards (compact), induced edges, diagram graphs for diagram Cards found, counts |
| `get_diagram` | `diagram_id`, `garden_id?` | Graph JSON, Mermaid source, theme, rev and `read_only` (true for sequence, ER, BPMN and class imports) |
| `get_media` | `asset_id`, `garden_id?` | Asset metadata and image content for images and GIFs |
| `changes_since` | `rev`, `board_id?`, `garden_id?` | Changes after `rev`: actor, actor_kind, op, board_id, node_id, invertible patch, created_at, reverted_by_rev |
| `search_icons`, `search_gifs` | query | Curated Iconify-style icon names plus uploaded custom icons / online GIF results |
| `validate_board` | `board_id`, `garden_id?` | Deterministic read-only findings for broken edges, missing icons or shapes, dangling source paths, stale verified commits and layout warnings; never auto-fixes |
| `render_png` | target | PNG preview |
| `read_skill` | `topic?` | Topic index or one topic's Markdown |

### Create and edit

`create_board`, `update_board`, `create_nodes`, `update_nodes`, `delete_nodes`, `create_edges`, `delete_edges`, `patch_board`, `revert_change`, `cache_gif`, `create_garden`.

- Writes return `{ ok, ids, rev, summary }` (and `change_rev` where applicable).
- Updates and deletes need `expected_rev` (on the call or, for node/edge updates, on every item); creating new items needs none. Batch writes run in one transaction with one change row and one undo step.
- Destructive tools (`delete_nodes`, `delete_edges`, `delete_diagram_elements`, `revert_change`) accept `dry_run: true`, which returns a summary plus a short-lived single-use `confirmation_token`; the real call requires that token and the same targets/rev. Invalid, expired, reused, mismatched or stale tokens fail structured without changing data.

### Diagram

`create_diagram`, `add_diagram_nodes`, `update_diagram_nodes`, `connect_diagram_nodes`, `delete_diagram_elements`, `apply_mermaid`, `import_mermaid`, `layout_diagram`, `set_diagram_theme`.

- Native types: flowchart, architecture, freeform. Import/render-only: sequence, er, bpmn, class (`get_diagram` returns `read_only: true`, an empty graph and the persisted Mermaid as `mermaid`/`source_text`).
- `import_mermaid(board_id, source, { title?, x?, y? })` creates a new Diagram Card: `flowchart`/`graph` headers import as flowchart, `architecture-beta` as architecture, a leading `%% freeform` comment plus flowchart/graph as freeform; `sequenceDiagram`, `erDiagram`, `classDiagram` import read-only; a leading `%% bpmn` comment followed by a valid flowchart/graph imports read-only as bpmn. Invalid source returns `invalid` and creates nothing.
- Existing-Diagram mutations (`add_diagram_nodes`, `update_diagram_nodes`, `connect_diagram_nodes`, `delete_diagram_elements`, `apply_mermaid`, `layout_diagram`, `set_diagram_theme`) require `expected_rev`; `create_diagram` and `import_mermaid` create a new Diagram and need none. A missing `expected_rev` fails with `invalid`; a mismatch fails with `stale_rev`.
- `apply_mermaid(diagram_id, source, expected_rev)` parses, diffs by stable node/edge ids (existing edges may be written `from e1@--> to`), keeps untouched node positions, sizes, routing and decorations, auto-places new nodes, updates Mermaid theme/style lines and applies as one undoable change row. Syntax errors return `invalid` with a line number and leave the diagram unchanged.
- Graph shape: nodes `{ id, kind, label, icon?, shape?, text?, items?, x, y, w, h, parentId?, gifAssetId?, style? }`; edges `{ id, from, to, label?, style?, arrow?, routing?, gifAssetId?, override? }`.
- Node kinds: `shape` (`box`, `diamond`, `pill`, `cylinder`, `document`, `cloud`), `icon` (Iconify name such as `logos:postgres`, or `custom:<id>` from a custom SVG upload), `group` (nested containers via `parentId`; moving a group moves descendants), `legend` (`label` + `items[]`), `note` (`label` + `text`). Only shapes and icons can be connected by edges.
- Theme: `set_diagram_theme` sets color preset (`pastel`, `bold`, `outline`) and typeface (`rough`, `clean`, `mono`). Per-element `style`/`override` values take precedence and Mermaid export carries `classDef`/`style`/`linkStyle`.

## Card body shapes

- Text Cards (sticky, note, question, decision, source, link, heading, code, table): `{ text }`.
- Chart Card: `{ chartType: "bar" | "line" | "pie", columns: [labelColumn, valueColumn], rows: [{ label, value }] }` — exactly two non-empty columns, at least one row, finite numeric values; pie values zero or greater with a positive total.
- Media Cards (image, gif, sticker, voice, video, file/pdf): `{ text (caption), asset_id, filename? }`. Local GIF pack picks create `sticker` Cards; online picks create `gif` Cards.
- Device-frame Card (`device`): `{ text, frame: "phone" | "tablet" | "desktop" }` — inline content plus a dark device-frame variant; `frame` defaults to `phone`.
- Frame Card: `{ text }`; member Cards point at it with `parent_id`.
- Portal Card: `{ text, target_board_id }`.
- Diagram Card: graph row in `diagrams` (`diagram_type`, `source_lang`, `source_text`, `graph_json`, `theme_json`, `rev`) keyed by the Card id.

## MCP resources

The bundled skill is also exposed as MCP resources:

- `atrium://skill/SKILL.md` (overview)
- `atrium://skill/board-rules.md`
- `atrium://skill/templates.md`
- `atrium://skill/recipes.md`
- `atrium://skill/review.md`
- `atrium://skill/schema.md`

`read_skill` returns the same content as these resources and the files in `packages/skill`.
