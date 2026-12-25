import type { Database } from "bun:sqlite";
import type { CardDto } from "../cards";
import {
  DEFAULT_EDGE_GIF_PLACEMENT,
  DEFAULT_NODE_GIF_PLACEMENT,
  type DiagramEdge,
  type DiagramNode,
} from "../diagrams";
import {
  type DiagramPalette,
  type DiagramTheme,
  diagramPaletteFor,
  styleColorValue,
} from "../diagramStyle";
import { edgeStickerPoint, RENDER_BACKGROUND, renderEdgeGeometry } from "../diagramRender";
import type { EdgeDto } from "../edges";
import type { ExportBoard, ExportDiagram, ExportGardenSnapshot } from "./collect";
import { boardGroupLabel, EXPORT_MARGIN } from "./layout";
import { diagramGifFrames, escapeXml, gifFirstFramesForSnapshot } from "./office";

export interface DrawioPage {
  id: string;
  name: string;
  width: number;
  height: number;
  cells: string[];
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const CARD_BG = "#1b2330";
const CARD_STROKE = "#2a3648";
const CARD_TEXT = "#eef2f8";
const CARD_MUTED = "#9aa6b8";
const ACCENTS: Record<string, string> = {
  green: "#8ce99a",
  blue: "#7fb8ff",
  violet: "#c8b8ff",
  amber: "#f0c56b",
  rose: "#f08bb5",
};
const DIAGRAM_INSET_X = 12;
const DIAGRAM_INSET_Y = 30;
const MEDIA_CARD_KINDS = new Set(["image", "gif", "sticker", "voice", "video", "file/pdf"]);

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function styleString(entries: Array<[string, string | number | undefined | null]>): string {
  const parts: string[] = [];
  for (const [key, value] of entries) {
    if (value === undefined || value === null || value === "") continue;
    parts.push(`${key}=${String(value)}`);
  }
  return `${parts.join(";")};`;
}

function hexToRgb(color: string): { r: number; g: number; b: number } | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return null;
  const raw = match[1] as string;
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((part) => `${part}${part}`)
          .join("")
      : raw;
  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
  };
}

function parseCssColor(color: string): { r: number; g: number; b: number; a: number } | null {
  const match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
    color.trim(),
  );
  if (!match) {
    const rgb = hexToRgb(color);
    return rgb ? { ...rgb, a: 1 } : null;
  }
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4]),
  };
}

function rgbHex(r: number, g: number, b: number): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/** draw.io expects solid colours; blend translucent theme fills over the canvas backdrop. */
function solidColor(color: string, backdrop: string): string {
  const parsed = parseCssColor(color);
  if (!parsed) return color;
  if (parsed.a >= 1) return rgbHex(parsed.r, parsed.g, parsed.b);
  const back = parseCssColor(backdrop) ?? { r: 14, g: 14, b: 18, a: 1 };
  return rgbHex(
    back.r * (1 - parsed.a) + parsed.r * parsed.a,
    back.g * (1 - parsed.a) + parsed.g * parsed.a,
    back.b * (1 - parsed.a) + parsed.b * parsed.a,
  );
}

function backdropFor(palette: DiagramPalette): string {
  return palette.canvas === "transparent" ? RENDER_BACKGROUND : palette.canvas;
}

function drawioFont(theme: DiagramTheme | undefined): string {
  if (theme?.typeface === "rough") return "Comic Sans MS";
  if (theme?.typeface === "mono") return "Courier New";
  return "Helvetica";
}

interface NodePaint {
  fill: string;
  stroke: string;
  text: string;
}

function nodePaint(node: DiagramNode, palette: DiagramPalette): NodePaint {
  const fillOverride = styleColorValue(node.style?.fill);
  const strokeOverride = styleColorValue(node.style?.stroke);
  const textOverride = styleColorValue(node.style?.text) ?? styleColorValue(node.style?.color);
  if (node.kind === "group") {
    return {
      fill: fillOverride ?? palette.groupFill,
      stroke: strokeOverride ?? palette.groupStroke,
      text: textOverride ?? palette.groupText,
    };
  }
  if (node.kind === "legend") {
    return {
      fill: fillOverride ?? palette.legendFill,
      stroke: strokeOverride ?? palette.legendStroke,
      text: textOverride ?? palette.legendText,
    };
  }
  if (node.kind === "note") {
    return {
      fill: fillOverride ?? palette.noteFill,
      stroke: strokeOverride ?? palette.noteStroke,
      text: textOverride ?? palette.noteText,
    };
  }
  if (node.kind === "icon") {
    return {
      fill: fillOverride ?? palette.iconTile,
      stroke: strokeOverride ?? palette.nodeStroke,
      text: textOverride ?? (fillOverride ? "#0b1220" : palette.text),
    };
  }
  return {
    fill: fillOverride ?? palette.nodeFill,
    stroke: strokeOverride ?? palette.nodeStroke,
    text: textOverride ?? (fillOverride ? "#0b1220" : palette.text),
  };
}

function nodeLabel(node: DiagramNode): string {
  if (node.kind === "legend") {
    const items = node.items && node.items.length > 0 ? node.items : (node.text ?? "").split("\n");
    return [node.label || node.id, ...items.map((item) => `• ${item}`)].join("\n");
  }
  if (node.kind === "note") {
    return [node.label, node.text ?? ""].filter((line) => line.length > 0).join("\n");
  }
  return node.label || node.id;
}

function nodeStyle(
  node: DiagramNode,
  theme: DiagramTheme | undefined,
  palette: DiagramPalette,
  transparentFill: boolean,
): string {
  const paint = nodePaint(node, palette);
  const backdrop = backdropFor(palette);
  const fill = transparentFill ? "none" : solidColor(paint.fill, backdrop);
  const stroke = solidColor(paint.stroke, backdrop);
  const text = solidColor(paint.text, backdrop);
  const font = drawioFont(theme);
  const common: Array<[string, string | number | undefined]> = [
    ["whiteSpace", "wrap"],
    ["html", 0],
    ["fontFamily", font],
    ["fontColor", text],
    ["fillColor", fill],
    ["strokeColor", stroke],
    ["strokeWidth", 1.5],
  ];
  if (node.kind === "group") {
    return styleString([
      ["rounded", 1],
      ["arcSize", 6],
      ["dashed", 1],
      ["dashPattern", "7 5"],
      ["align", "left"],
      ["verticalAlign", "top"],
      ["spacingLeft", 10],
      ["spacingTop", 4],
      ["fontSize", 12],
      ["fontStyle", 1],
      ...common,
    ]);
  }
  if (node.kind === "legend") {
    return styleString([
      ["rounded", 1],
      ["arcSize", 8],
      ["align", "left"],
      ["verticalAlign", "top"],
      ["spacingLeft", 10],
      ["spacingTop", 6],
      ["fontSize", 12],
      ...common,
    ]);
  }
  if (node.kind === "note") {
    return styleString([
      ["shape", "note"],
      ["size", 14],
      ["align", "left"],
      ["verticalAlign", "top"],
      ["spacingLeft", 8],
      ["spacingTop", 6],
      ["fontSize", 12],
      ...common,
    ]);
  }
  if (node.kind === "icon") {
    return styleString([
      ["rounded", 1],
      ["arcSize", 18],
      ["verticalAlign", "bottom"],
      ["spacingBottom", 4],
      ["fontSize", 11],
      ...common,
    ]);
  }
  const shape = node.shape ?? "box";
  if (shape === "diamond") {
    return `rhombus;${styleString([["fontSize", 13], ["fontStyle", 1], ...common])}`;
  }
  if (shape === "cylinder") {
    return styleString([
      ["shape", "cylinder3"],
      ["boundedLbl", 1],
      ["backgroundOutline", 1],
      ["size", 15],
      ["fontSize", 13],
      ...common,
    ]);
  }
  if (shape === "document") {
    return styleString([
      ["shape", "document"],
      ["boundedLbl", 1],
      ["size", 0.3],
      ["fontSize", 13],
      ...common,
    ]);
  }
  if (shape === "cloud") {
    return `ellipse;shape=cloud;${styleString([["fontSize", 13], ...common])}`;
  }
  if (shape === "pill") {
    return styleString([["rounded", 1], ["arcSize", 50], ["fontSize", 13], ...common]);
  }
  return styleString([["rounded", 0], ["fontSize", 13], ...common]);
}

function arrowTokens(arrow: string): string {
  if (arrow === "back") return "startArrow=classic;startFill=1;endArrow=none;";
  if (arrow === "both") {
    return "startArrow=classic;startFill=1;endArrow=classic;endFill=1;";
  }
  if (arrow === "none") return "startArrow=none;endArrow=none;";
  return "startArrow=none;endArrow=classic;endFill=1;";
}

function diagramEdgeStyle(
  edge: DiagramEdge,
  theme: DiagramTheme | undefined,
  palette: DiagramPalette,
): string {
  const backdrop = backdropFor(palette);
  const color = solidColor(
    styleColorValue(edge.override?.color) ?? styleColorValue(edge.override?.stroke) ?? palette.edge,
    backdrop,
  );
  const rawWidth = edge.override?.width;
  const width =
    typeof rawWidth === "number" && Number.isFinite(rawWidth) ? Math.max(1, rawWidth) : 2;
  const routing =
    edge.routing === "elbow"
      ? "edgeStyle=orthogonalEdgeStyle;"
      : edge.routing === "straight"
        ? "edgeStyle=none;"
        : "curved=1;";
  const dash = edge.style === "dashed" ? "dashed=1;dashPattern=7 6;" : "";
  const labelBg = solidColor(palette.edgeLabelBg, backdrop);
  const labelText = solidColor(palette.edgeLabelText, backdrop);
  return `${routing}rounded=0;html=0;whiteSpace=wrap;fontFamily=${drawioFont(theme)};fontSize=11;fontColor=${labelText};labelBackgroundColor=${labelBg};strokeColor=${color};strokeWidth=${round(width)};${dash}${arrowTokens(edge.arrow)}endSize=6;startSize=6;`;
}

function cardAccentStroke(card: CardDto): string {
  const key = typeof card.style?.accent === "string" ? card.style.accent : "";
  return ACCENTS[key] ?? CARD_STROKE;
}

function formatChartValue(value: number): string {
  if (Object.is(value, -0)) return "0";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

function chartText(card: CardDto): string {
  const chartType = card.body.chartType ?? "bar";
  const columns = card.body.columns ?? ["Label", "Value"];
  const rows = card.body.rows ?? [];
  const lines = [`${String(chartType).toUpperCase()} CHART · ${columns[1]} by ${columns[0]}`];
  for (const row of rows) lines.push(`${row.label}: ${formatChartValue(row.value)}`);
  return lines.join("\n");
}

function mediaText(card: CardDto, board: ExportBoard): string {
  const assetId = typeof card.body.asset_id === "string" ? card.body.asset_id : null;
  const meta = assetId ? board.assets.get(assetId) : undefined;
  const filename = card.body.filename ?? meta?.filename ?? "";
  const lines = [
    card.kind.toUpperCase(),
    filename || "(unnamed)",
    assetId ? `asset ${assetId}` : "asset missing",
  ];
  if (meta?.mime) lines.push(meta.mime);
  if (card.body.text) lines.push(card.body.text);
  return lines.join("\n");
}

function cardLabel(
  card: CardDto,
  board: ExportBoard,
  portalTitle: (boardId: string) => string | undefined,
): string {
  if (card.kind === "frame") return card.body.text || "Frame";
  if (card.kind === "chart") return chartText(card);
  if (MEDIA_CARD_KINDS.has(card.kind)) return mediaText(card, board);
  if (card.kind === "portal") {
    const targetId = card.body.target_board_id ?? null;
    const targetTitle = targetId ? portalTitle(targetId) : undefined;
    return [card.body.text ?? "Portal", targetId ? `Open board → ${targetTitle ?? targetId}` : ""]
      .filter((line) => line.length > 0)
      .join("\n");
  }
  return card.body.text ?? "";
}

function cardStyle(card: CardDto): string {
  const stroke = cardAccentStroke(card);
  if (card.kind === "frame") {
    return styleString([
      ["rounded", 0],
      ["dashed", 1],
      ["dashPattern", "7 5"],
      ["whiteSpace", "wrap"],
      ["html", 0],
      ["align", "left"],
      ["verticalAlign", "top"],
      ["spacingLeft", 10],
      ["spacingTop", 6],
      ["fontSize", 12],
      ["fontFamily", "Helvetica"],
      ["fontStyle", 1],
      ["fontColor", CARD_MUTED],
      ["fillColor", "none"],
      ["strokeColor", stroke],
      ["strokeWidth", 1.5],
    ]);
  }
  if (card.kind === "diagram") {
    return styleString([
      ["rounded", 1],
      ["arcSize", 6],
      ["whiteSpace", "wrap"],
      ["html", 0],
      ["align", "left"],
      ["verticalAlign", "top"],
      ["spacingLeft", 10],
      ["spacingTop", 6],
      ["fontSize", 12],
      ["fontFamily", "Helvetica"],
      ["fontStyle", 1],
      ["fontColor", CARD_TEXT],
      ["fillColor", CARD_BG],
      ["strokeColor", stroke],
      ["strokeWidth", 1.5],
    ]);
  }
  const isCode = card.kind === "code" || card.kind === "table";
  const fontSize = card.kind === "heading" ? 20 : card.kind === "sticky" ? 16 : 14;
  return styleString([
    ["rounded", 1],
    ["arcSize", 8],
    ["whiteSpace", "wrap"],
    ["html", 0],
    ["align", "left"],
    ["verticalAlign", "top"],
    ["spacingLeft", 12],
    ["spacingTop", 8],
    ["fontSize", isCode ? 12 : fontSize],
    ["fontFamily", isCode ? "Courier New" : "Helvetica"],
    ["fontStyle", card.kind === "heading" ? 1 : 0],
    ["fontColor", CARD_TEXT],
    ["fillColor", CARD_BG],
    ["strokeColor", stroke],
    ["strokeWidth", 1.5],
  ]);
}

function readOnlyDiagramStyle(card: CardDto): string {
  return styleString([
    ["rounded", 1],
    ["arcSize", 6],
    ["whiteSpace", "wrap"],
    ["html", 0],
    ["align", "left"],
    ["verticalAlign", "top"],
    ["spacingLeft", 10],
    ["spacingTop", 8],
    ["fontSize", 11],
    ["fontFamily", "Courier New"],
    ["fontColor", CARD_TEXT],
    ["fillColor", CARD_BG],
    ["strokeColor", cardAccentStroke(card)],
    ["strokeWidth", 1.5],
  ]);
}

function boardCardEdgeStyle(edge: EdgeDto): string {
  const dash = edge.style.line === "dashed" ? "dashed=1;dashPattern=7 5;" : "";
  return `edgeStyle=none;rounded=0;html=0;whiteSpace=wrap;fontFamily=Helvetica;fontSize=12;fontColor=#cfd8e6;labelBackgroundColor=${CARD_BG};strokeColor=#5b6b82;strokeWidth=2;${dash}${arrowTokens(edge.style.arrow)}endSize=6;startSize=6;`;
}

function imageStyle(png: Uint8Array): string {
  const base64 = Buffer.from(png).toString("base64");
  return `shape=image;imageAspect=0;aspect=fixed;image=data:image/png,${base64};`;
}

function vertexGeometry(x: number, y: number, w: number, h: number): string {
  return `<mxGeometry x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" as="geometry"/>`;
}

function edgeGeometry(waypoints: Array<{ x: number; y: number }>): string {
  if (waypoints.length === 0) return '<mxGeometry relative="1" as="geometry"/>';
  const points = waypoints
    .map((point) => `<mxPoint x="${round(point.x)}" y="${round(point.y)}"/>`)
    .join("");
  return `<mxGeometry relative="1" as="geometry"><Array as="points">${points}</Array></mxGeometry>`;
}

interface CellInit {
  id: string;
  value?: string;
  style: string;
  vertex?: boolean;
  edge?: boolean;
  parent?: string;
  source?: string;
  target?: string;
  geometry: string;
  extra?: Record<string, string>;
}

function cellXml(init: CellInit): string {
  const attrs = [
    `id="${escapeXml(init.id)}"`,
    `value="${escapeXml(init.value ?? "")}"`,
    `style="${escapeXml(init.style)}"`,
  ];
  if (init.vertex) attrs.push('vertex="1"');
  if (init.edge) attrs.push('edge="1"');
  attrs.push(`parent="${escapeXml(init.parent ?? "1")}"`);
  if (init.source) attrs.push(`source="${escapeXml(init.source)}"`);
  if (init.target) attrs.push(`target="${escapeXml(init.target)}"`);
  for (const [key, value] of Object.entries(init.extra ?? {})) {
    attrs.push(`${key}="${escapeXml(value)}"`);
  }
  return `<mxCell ${attrs.join(" ")}>${init.geometry}</mxCell>`;
}

function diagramNodeCellId(diagram: ExportDiagram, nodeId: string): string {
  return `${diagram.id}-node-${nodeId}`;
}

function diagramEdgeCellId(diagram: ExportDiagram, edgeId: string): string {
  return `${diagram.id}-edge-${edgeId}`;
}

function groupDepth(node: DiagramNode, byId: ReadonlyMap<string, DiagramNode>): number {
  let depth = 0;
  let cursor: DiagramNode | undefined = node;
  const seen = new Set<string>();
  while (cursor?.parentId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    const parent = byId.get(cursor.parentId);
    if (!parent) break;
    cursor = parent;
    depth += 1;
  }
  return depth;
}

interface DiagramCellGroups {
  backgrounds: string[];
  shapes: string[];
  edges: string[];
  stickers: string[];
}

function diagramGraphCells(
  diagram: ExportDiagram,
  originX: number,
  originY: number,
  frames: ReadonlyMap<string, Uint8Array>,
): DiagramCellGroups {
  const backgrounds: string[] = [];
  const shapes: string[] = [];
  const edges: string[] = [];
  const stickers: string[] = [];
  const palette = diagramPaletteFor(diagram.theme);
  const theme = diagram.theme;
  const nodeById = new Map(diagram.graph.nodes.map((node) => [node.id, node]));
  const groups = diagram.graph.nodes
    .map((node, index) => ({ node, index }))
    .filter((entry) => entry.node.kind === "group")
    .sort(
      (left, right) =>
        groupDepth(left.node, nodeById) - groupDepth(right.node, nodeById) ||
        left.index - right.index,
    )
    .map((entry) => entry.node);
  const others = diagram.graph.nodes.filter((node) => node.kind !== "group");

  for (const node of [...groups, ...others]) {
    const x = originX + node.x;
    const y = originY + node.y;
    const placement = node.gifPlacement ?? DEFAULT_NODE_GIF_PLACEMENT;
    const frame = node.gifAssetId ? frames.get(node.gifAssetId) : undefined;
    const backgroundImage = Boolean(frame) && placement === "background";
    const extra: Record<string, string> = {
      "data-node-id": node.id,
      "data-node-kind": node.kind,
      "data-diagram-id": diagram.id,
    };
    if (node.kind === "shape") extra["data-node-shape"] = node.shape ?? "box";
    if (node.kind === "icon" && node.icon) extra["data-node-icon"] = node.icon;
    if (frame) extra["data-gif-placement"] = placement;
    if (backgroundImage && frame) {
      backgrounds.push(
        cellXml({
          id: `${diagram.id}-deco-node-${node.id}`,
          value: "",
          style: imageStyle(frame),
          vertex: true,
          geometry: vertexGeometry(x, y, node.w, node.h),
          extra: {
            "data-decoration-for": node.id,
            "data-decoration-kind": "node",
            "data-diagram-id": diagram.id,
          },
        }),
      );
    }
    shapes.push(
      cellXml({
        id: diagramNodeCellId(diagram, node.id),
        value: nodeLabel(node),
        style: nodeStyle(node, theme, palette, backgroundImage),
        vertex: true,
        geometry: vertexGeometry(x, y, node.w, node.h),
        extra,
      }),
    );
    if (frame && !backgroundImage) {
      const size = Math.max(8, Math.min(34, Math.max(14, node.h - 12), Math.max(8, node.w - 8)));
      const tileX = x + 8;
      const tileY = y + (node.h - size) / 2;
      shapes.push(
        cellXml({
          id: `${diagram.id}-deco-node-${node.id}`,
          value: "",
          style: imageStyle(frame),
          vertex: true,
          geometry: vertexGeometry(tileX, tileY, size, size),
          extra: {
            "data-decoration-for": node.id,
            "data-decoration-kind": "node",
            "data-diagram-id": diagram.id,
          },
        }),
      );
    }
  }

  for (const edge of diagram.graph.edges) {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    if (!from || !to) continue;
    const geometry = renderEdgeGeometry(edge, from, to);
    const waypoints =
      edge.routing === "elbow"
        ? geometry.samples.slice(1, -1).map((point) => ({
            x: originX + point.x,
            y: originY + point.y,
          }))
        : [];
    edges.push(
      cellXml({
        id: diagramEdgeCellId(diagram, edge.id),
        value: edge.label || "",
        style: diagramEdgeStyle(edge, theme, palette),
        edge: true,
        source: diagramNodeCellId(diagram, edge.from),
        target: diagramNodeCellId(diagram, edge.to),
        geometry: edgeGeometry(waypoints),
        extra: {
          "data-edge-id": edge.id,
          "data-diagram-id": diagram.id,
          "data-edge-routing": edge.routing,
          "data-edge-style": edge.style,
          "data-edge-arrow": edge.arrow,
        },
      }),
    );
    const frame = edge.gifAssetId ? frames.get(edge.gifAssetId) : undefined;
    if (frame) {
      const point = edgeStickerPoint(
        edge,
        geometry,
        edge.gifPlacement ?? DEFAULT_EDGE_GIF_PLACEMENT,
      );
      const size = 28;
      stickers.push(
        cellXml({
          id: `${diagram.id}-deco-edge-${edge.id}`,
          value: "",
          style: imageStyle(frame),
          vertex: true,
          geometry: vertexGeometry(
            originX + point.x - size / 2,
            originY + point.y - size / 2,
            size,
            size,
          ),
          extra: {
            "data-decoration-for": edge.id,
            "data-decoration-kind": "edge",
            "data-diagram-id": diagram.id,
          },
        }),
      );
    }
  }
  return { backgrounds, shapes, edges, stickers };
}

function boardBounds(board: ExportBoard): Bounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const touch = (x: number, y: number, w: number, h: number): void => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };
  for (const card of board.cards) {
    touch(card.x, card.y, card.w, card.h);
    if (card.kind !== "diagram") continue;
    const diagram = board.diagrams.find((item) => item.card_id === card.id);
    if (!diagram) continue;
    for (const node of diagram.graph.nodes) {
      touch(card.x + DIAGRAM_INSET_X + node.x, card.y + DIAGRAM_INSET_Y + node.y, node.w, node.h);
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 320, maxY: 200 };
  return { minX, minY, maxX, maxY };
}

function buildBoardPage(
  board: ExportBoard,
  snapshot: ExportGardenSnapshot,
  frames: ReadonlyMap<string, Uint8Array>,
  pageId: string,
  pageName: string,
): DrawioPage {
  const bounds = boardBounds(board);
  const dx = EXPORT_MARGIN - bounds.minX;
  const dy = EXPORT_MARGIN - bounds.minY;
  const width = Math.max(480, Math.ceil(bounds.maxX - bounds.minX + EXPORT_MARGIN * 2));
  const height = Math.max(320, Math.ceil(bounds.maxY - bounds.minY + EXPORT_MARGIN * 2));
  const portalTitle = (id: string) => snapshot.boardTitles.get(id);
  const frames_ = board.cards.filter((card) => card.kind === "frame");
  const others = board.cards
    .filter((card) => card.kind !== "frame")
    .sort((left, right) => left.z - right.z || left.id.localeCompare(right.id));
  const cardCells: string[] = [];
  const backgrounds: string[] = [];
  const shapes: string[] = [];
  const edges: string[] = [];
  const stickers: string[] = [];
  const cardEdges: string[] = [];

  for (const card of [...frames_, ...others]) {
    const diagram =
      card.kind === "diagram" ? board.diagrams.find((item) => item.card_id === card.id) : undefined;
    const readOnly = Boolean(diagram && diagram.graph.nodes.length === 0);
    let label = cardLabel(card, board, portalTitle);
    let style = cardStyle(card);
    if (card.kind === "diagram") {
      if (diagram && readOnly) {
        label = [card.body.text ?? "", diagram.mermaid.trim()]
          .filter((part) => part.length > 0)
          .join("\n\n");
        style = readOnlyDiagramStyle(card);
      } else if (label.length === 0) {
        label = "Diagram";
      }
    }
    cardCells.push(
      cellXml({
        id: card.id,
        value: label,
        style,
        vertex: true,
        geometry: vertexGeometry(dx + card.x, dy + card.y, card.w, card.h),
        extra: { "data-card-kind": card.kind, "data-board-id": board.info.id },
      }),
    );
    if (!diagram || diagram.graph.nodes.length === 0) continue;
    const cells = diagramGraphCells(
      diagram,
      dx + card.x + DIAGRAM_INSET_X,
      dy + card.y + DIAGRAM_INSET_Y,
      frames,
    );
    backgrounds.push(...cells.backgrounds);
    shapes.push(...cells.shapes);
    edges.push(...cells.edges);
    stickers.push(...cells.stickers);
  }

  for (const edge of board.edges) {
    const from = board.cards.find((card) => card.id === edge.from_id);
    const to = board.cards.find((card) => card.id === edge.to_id);
    if (!from || !to) continue;
    cardEdges.push(
      cellXml({
        id: edge.id,
        value: edge.label ?? "",
        style: boardCardEdgeStyle(edge),
        edge: true,
        source: from.id,
        target: to.id,
        geometry: edgeGeometry([]),
        extra: {
          "data-edge-id": edge.id,
          "data-board-id": board.info.id,
          "data-edge-line": edge.style.line,
          "data-edge-arrow": edge.style.arrow,
        },
      }),
    );
  }

  return {
    id: pageId,
    name: pageName,
    width,
    height,
    cells: [...cardCells, ...backgrounds, ...shapes, ...edges, ...stickers, ...cardEdges],
  };
}

function buildDiagramPage(
  board: ExportBoard,
  diagram: ExportDiagram,
  frames: ReadonlyMap<string, Uint8Array>,
): DrawioPage {
  const pageId = diagram.id;
  const pageName = diagram.title || "Diagram";
  if (diagram.graph.nodes.length === 0) {
    const card = board.cards.find((item) => item.id === diagram.card_id);
    const cardWidth = card?.w ?? 480;
    const cardHeight = card?.h ?? 240;
    const width = Math.max(480, Math.ceil(cardWidth + EXPORT_MARGIN * 2));
    const height = Math.max(320, Math.ceil(cardHeight + EXPORT_MARGIN * 2));
    const value = [diagram.title, diagram.mermaid.trim()]
      .filter((part) => part.length > 0)
      .join("\n\n");
    const style = card
      ? readOnlyDiagramStyle(card)
      : styleString([
          ["rounded", 1],
          ["arcSize", 6],
          ["whiteSpace", "wrap"],
          ["html", 0],
          ["align", "left"],
          ["verticalAlign", "top"],
          ["spacingLeft", 10],
          ["spacingTop", 8],
          ["fontSize", 11],
          ["fontFamily", "Courier New"],
          ["fontColor", CARD_TEXT],
          ["fillColor", CARD_BG],
          ["strokeColor", CARD_STROKE],
          ["strokeWidth", 1.5],
        ]);
    return {
      id: pageId,
      name: pageName,
      width,
      height,
      cells: [
        cellXml({
          id: diagram.card_id,
          value,
          style,
          vertex: true,
          geometry: vertexGeometry(EXPORT_MARGIN, EXPORT_MARGIN, cardWidth, cardHeight),
          extra: { "data-diagram-id": diagram.id, "data-diagram-type": diagram.diagram_type },
        }),
      ],
    };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of diagram.graph.nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.w);
    maxY = Math.max(maxY, node.y + node.h);
  }
  const originX = EXPORT_MARGIN - minX;
  const originY = EXPORT_MARGIN - minY;
  const width = Math.max(320, Math.ceil(maxX - minX + EXPORT_MARGIN * 2));
  const height = Math.max(200, Math.ceil(maxY - minY + EXPORT_MARGIN * 2));
  const cells = diagramGraphCells(diagram, originX, originY, frames);
  return {
    id: pageId,
    name: pageName,
    width,
    height,
    cells: [...cells.backgrounds, ...cells.shapes, ...cells.edges, ...cells.stickers],
  };
}

function renderMxfile(pages: readonly DrawioPage[]): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<mxfile host="atrium" agent="Atrium" version="24.0.0">',
  ];
  for (const page of pages) {
    lines.push(`  <diagram id="${escapeXml(page.id)}" name="${escapeXml(page.name)}">`);
    lines.push(
      `    <mxGraphModel dx="${page.width}" dy="${page.height}" grid="0" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${page.width}" pageHeight="${page.height}" math="0" shadow="0">`,
    );
    lines.push("      <root>");
    lines.push('        <mxCell id="0"/>');
    lines.push('        <mxCell id="1" parent="0"/>');
    for (const cell of page.cells) lines.push(`        ${cell}`);
    lines.push("      </root>");
    lines.push("    </mxGraphModel>");
    lines.push("  </diagram>");
  }
  lines.push("</mxfile>");
  return `${lines.join("\n")}\n`;
}

/** Editable draw.io XML for one Board or a whole Garden (one page per Board). */
export function buildDrawioXml(
  db: Database,
  snapshot: ExportGardenSnapshot,
  scope: "board" | "garden",
): string {
  const frames = gifFirstFramesForSnapshot(db, snapshot);
  const pages = snapshot.boards.map((board) =>
    buildBoardPage(
      board,
      snapshot,
      frames,
      board.info.id,
      scope === "garden" ? boardGroupLabel(board) : board.info.title,
    ),
  );
  if (pages.length === 0) {
    pages.push({ id: "page-1", name: "Atrium", width: 480, height: 320, cells: [] });
  }
  return renderMxfile(pages);
}

/** Editable draw.io XML for one Diagram only (native graph or read-only Mermaid source). */
export function buildDiagramDrawioXml(
  db: Database,
  board: ExportBoard,
  diagram: ExportDiagram,
): string {
  const frames = diagramGifFrames(db, diagram);
  return renderMxfile([buildDiagramPage(board, diagram, frames)]);
}
