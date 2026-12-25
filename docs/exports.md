# Atrium static exports

Atrium exports a single Board or a whole Garden without changing data. Exports are
read-only: they work while a Garden is read-only and never bump revisions or write
change-log rows. GIF Decorations, GIF Cards and other animated media always render
their first frame only.

## HTTP routes

Both routes require the daemon bearer token and accept `GET` only.

| Route | Target |
| --- | --- |
| `/api/boards/:boardId/export/:format` | One Board |
| `/api/gardens/:gardenId/export/:format` | Whole Garden (all Boards in sidebar order) |

`:format` is one of `png`, `svg`, `pdf`, `md`, `canvas`, `mmd`, `excalidraw`.
Unknown formats return `400 invalid`; unknown Boards or Gardens return `404 not_found`.
Responses are attachments with `content-disposition` set to the file name below.

The UI **Export** menu in the top bar offers every format for the active Board
("This board") and for the whole Garden ("Whole garden").

## Formats and file names

Board slugs and Garden slugs are lowercase ASCII with hyphens; ids contribute their first
8 alphanumeric characters so names stay unique and safe on disk.

| Format | Board file | Garden file | Content |
| --- | --- | --- | --- |
| PNG | `<board-slug>-<boardId8>.png` | `<garden-slug>.png` | Raster render via `@napi-rs/canvas`; Garden is one tall stacked image |
| SVG | `<board-slug>-<boardId8>.svg` | `<garden-slug>.svg` | Vector render with cards, charts, diagrams and first-frame GIFs |
| PDF | `<board-slug>-<boardId8>.pdf` | `<garden-slug>.pdf` | Valid PDF; one page per Board (single page for a Board) |
| Markdown | `<board-slug>-<boardId8>.md` | `<garden-slug>.md` | Snapshot with stable ids, metadata, chart tables and Mermaid blocks |
| JSON Canvas | `<board-slug>-<boardId8>.canvas` | `<garden-slug>.canvas` | JSON Canvas `{ nodes, edges }` |
| Mermaid | `<board-slug>-<boardId8>-mmd.zip` | `<garden-slug>-mmd.zip` | Store-only ZIP with one `.mmd` file per diagram |
| Excalidraw | `<board-slug>-<boardId8>.excalidraw` | `<garden-slug>.excalidraw` | Excalidraw scene JSON (`type: "excalidraw"`, `version: 2`) |

`.mmd` entries are named `<board-slug>-<boardId8>-<diagram-slug>-<diagramId8>.mmd` for a
Board export and `<garden-slug>-<board-slug>-<boardId8>-<diagram-slug>-<diagramId8>.mmd`
for a Garden export. Native diagrams use generated Mermaid; read-only Mermaid types
(sequence, ER, BPMN, class) use their stored source.

## What the static renders include

- Cards: text forms, code blocks, tables, Portals (with target Board title), Frames as
  dashed containers, Chart cards (bar, line and pie from inline data), image previews and
  GIF first frames, and media placeholders for video, voice/audio and PDF/files.
- Board card edges: labels, solid/dashed lines and arrow direction.
- Diagrams: shape nodes (box, diamond, pill, cylinder, document, cloud), icon nodes using
  the Garden's icon catalog/custom icons, nested groups, legends, notes, theme presets and
  typefaces (pastel/bold/outline, rough/clean/mono), per-node and per-edge style overrides,
  connector labels, solid/dashed lines, arrow directions, elbow/straight/arc routing and
  first-frame GIF decorations (node tile/background and edge stickers).
- Read-only Mermaid diagrams with no native graph render their Mermaid source as a code panel.
- Garden renders stack Boards vertically with a `SPACE / Board title` heading per Board.
  Garden PDFs put one Board on each page.

## Structured formats

### Markdown snapshot

Boards are grouped in sidebar order. Each Board lists Space/Type/status metadata, Frames
with their members, every Card with stable `Card ID`, kind, status, tags, source paths,
verified commit, geometry, chart tables, media **references** (Asset id, MIME, filename,
caption; never binary bytes) and diagram sections with Mermaid blocks. Card edges follow.
HTML comments (`<!-- atrium:card:<id> -->`, `<!-- atrium:board:<id> -->`,
`<!-- atrium:frame:<id> -->`, `<!-- atrium:snapshot {...} -->`) and explicit ID bullets make
round-trip checks easy. A final "Mermaid files" section maps each diagram to its `.mmd` name.

### JSON Canvas (`.canvas`)

Top-level `{ "nodes": [], "edges": [] }` following the JSON Canvas spec.

- Frames become `type: "group"` nodes with the Frame Card id and `label`.
- Text cards, code blocks, tables, headings, Portals, Charts and Diagrams become
  `type: "text"` nodes (Charts include a Markdown table; Diagrams include a Mermaid fence
  plus an `atrium.diagram` block with id, type, theme, Mermaid and graph).
- Media cards become `type: "file"` nodes with `file: "atrium-asset://<assetId>"` and
  `atrium.media` metadata. No media bytes are embedded.
- Card edges become edges with `id` = edge id, `fromNode`/`toNode` = Card ids, `label`,
  `fromEnd`/`toEnd` arrows and `atrium` line/arrow metadata.
- Single-Board exports use the Board's own ids. Garden exports place Boards vertically,
  each wrapped in a `type: "group"` node whose `id` is the Board id (`atrium.kind:
  "atrium-board"`) and shift child node coordinates inside it.

### Excalidraw (`.excalidraw`)

Top-level `{ type: "excalidraw", version: 2, source, elements, appState, files }`.
`files` stays empty so no media bytes are inlined. Elements use stable ids:

- Frames are `type: "frame"` elements with the Frame Card id; member cards set `frameId`.
- Cards are `rectangle` elements with the Card id plus a text element `${cardId}-text`
  containing the Card text, Chart data, Portal target or media reference.
- Diagram nodes are elements with id `<diagramId>-node-<nodeId>` (plus `-label` text) and
  carry node kind/shape/icon/theme/GIF reference in `customData.atrium`.
- Diagram connectors are `arrow` elements `<diagramId>-edge-<edgeId>` with routed points,
  labels, and arrowheads; diagram groups set `groupIds`.
- Card edges are `arrow` elements with the edge id; Garden exports add one dashed
  `rectangle` per Board with the Board id.
- `seed` and `versionNonce` are derived from ids and `updated` is a fixed timestamp, so
  repeated exports are identical.
