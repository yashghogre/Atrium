# GIF Decorations on diagrams

Canvas-only GIFs attached to diagram nodes and edges. Implemented in
`packages/core/src/diagrams.ts` (graph fields and validation),
`packages/core/src/mermaid.ts` (projection), `apps/web/src/GifDecorationCanvas.tsx`
(canvas rendering), `packages/core/src/diagramRender.ts` and
`packages/core/src/boardRender.ts` (single-frame static rendering).

## Graph shape

Decorated diagram nodes and edges store two optional fields next to their normal graph
fields. Both are omitted when there is no decoration.

```json
{
  "id": "n1",
  "kind": "shape",
  "shape": "box",
  "label": "API",
  "x": 40,
  "y": 40,
  "w": 140,
  "h": 52,
  "gifAssetId": "<64-char lowercase SHA-256 Asset id>",
  "gifPlacement": "tile"
}
```

```json
{
  "id": "e1",
  "from": "n1",
  "to": "n2",
  "label": "calls",
  "style": "solid",
  "arrow": "forward",
  "routing": "elbow",
  "gifAssetId": "<64-char lowercase SHA-256 Asset id>",
  "gifPlacement": "midpoint"
}
```

- Node `gifPlacement` is `"tile"` (default; a small GIF tile inset on the left of the node,
  with the label on top) or `"background"` (the GIF covers the node behind a dark overlay
  and the label).
- Edge `gifPlacement` is `"midpoint"` (default; sticker at the connector midpoint, offset
  clear of the edge label) or `"head"` (sticker just before the arrow head).
- `gifAssetId: null` removes the decoration and its placement.
- `gifPlacement` without a decoration is invalid; setting a new `gifAssetId` without a
  placement keeps the current placement or uses the default.

## Assets and validation

A decoration points at an Asset in the same Garden stored in `assets`. The Asset must:

- exist in the Garden (missing Asset fails with `not_found`);
- have mime `image/gif` and GIF87a/GIF89a bytes (otherwise `invalid`);
- be at most **2 MB** (2,097,152 bytes); larger Assets fail with `invalid` and a message
  naming the 2 MB limit. Media Cards may still use larger Assets.

GIF headers are also capped before decoding or rendering: at most **4096px** per side,
**16,777,216 pixels** total (width × height) and **512 frames**. Uploads whose GIF header
exceeds those dimensions or pixels fail with `invalid`; decoration validation rejects
oversized header dimensions or unreadable bytes even for legacy Assets; and the decoder
returns `null` instead of allocating memory so static renders fall back to the normal
media placeholder.

All writes validate the whole batch first, so a rejected decoration leaves the graph and
diagram revision unchanged. Node decorations attach/remove through PATCH
`/api/diagrams/:id/nodes` and MCP `update_diagram_nodes` (`patch.gifAssetId` /
`patch.gifPlacement`); edge decorations attach/remove through PATCH
`/api/diagrams/:id/edges`, MCP `connect_diagram_nodes` (new edge, or an existing edge `id`
with the same `from`/`to` to update it in place) and `add_diagram_nodes` /
`connect_diagram_nodes` when creating elements. `get_diagram` returns both fields on
decorated nodes and edges. Writes use the normal revision checks, change log and undo.

## Mermaid

Decorations never change graph semantics. `generateMermaid` emits the same Mermaid as an
undecorated graph and, when at least one node or edge is decorated, appends one trailing
comment line:

```
%% gif n1: background, e1: head
```

Graphs without decorations produce byte-identical Mermaid to before.

## Canvas editor

`DiagramEditor` draws decorations on two `<canvas>` layers sized to the SVG viewBox: a node
layer behind the SVG (so node labels and selection outlines stay on top, and decorated node
shapes skip their opaque SVG fill) and an edge layer above the SVG for stickers. GIF bytes
come from `/api/assets/:id`; frames are decoded with `omggif` (`packages/core/src/gifDecoder.ts`)
and cached per Asset for the page.

- Animation runs via `requestAnimationFrame` only while the canvas intersects the viewport.
  `IntersectionObserver` sets `data-gif-offscreen="true"` and `data-gif-state="paused-offscreen"`.
- Under `prefers-reduced-motion: reduce`, only the first frame is drawn
  (`data-gif-state="reduced-motion"`).
- Removal and unmount cancel the frame loop, disconnect observers and clear the canvas
  (`data-gif-state="idle"` when no decorations remain).
- Selecting a node shows a **Node editor** with **Choose GIF** / **Change GIF**, a
  placement select and **Remove GIF**. Selecting an edge adds the same controls to the
  **Edge editor**. The picker lists Garden GIF Assets (GET
  `/api/gardens/:id/assets?mime=image/gif`), the opt-in local GIF pack and online search
  through the existing GIF endpoints; picks are cached into Assets first and oversize GIFs
  surface the server's 2 MB message in the picker.

## Static rendering and `render_png`

Static rendering shows exactly one frame per GIF Decoration: the first frame.

- `gifFirstFramePng(bytes)` decodes the first frame and encodes it as PNG.
- `renderDiagramSvg` / `renderDiagramPng` embed that PNG as a data URI inside SVG and
  rasterize the SVG to PNG at the requested scale. `renderBoardSvg` / `renderBoardPng`
  and `renderCardSvg` / `renderCardPng` reuse the same first-frame logic for diagram cards,
  GIF Cards and Boards. Output is deterministic for identical inputs.
- MCP `render_png` (read-only) takes `target: { type: "board" | "card" | "diagram", id }`
  and optional `options: { scale }`, returns an `image/png` content block plus metadata
  (`target`, `width`, `height`, `bytes`, `scale`, `single_frame: true`, and every
  decoration with element type/id, `gifAssetId`, `placement`, `diagram_id`, `card_id`).
  It never writes data.
