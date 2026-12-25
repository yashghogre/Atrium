import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  diagramFontFamily,
  diagramPaletteFor,
  LEGEND_SWATCH_TOKENS,
  type DiagramPalette,
  type DiagramTheme,
  styleColorValue,
} from "./diagramStyle";
import {
  DEFAULT_EDGE_GIF_PLACEMENT,
  DEFAULT_NODE_GIF_PLACEMENT,
  type DiagramEdge,
  type DiagramGraph,
  type DiagramNode,
} from "./diagrams";
import { decodeGifFirstFrame } from "./gifDecoder";

export const RENDER_BACKGROUND = "#0e0e12";
export const DIAGRAM_PADDING = 40;
export const DIAGRAM_MIN_WIDTH = 320;
export const DIAGRAM_MIN_HEIGHT = 200;
export const MAX_PNG_DIMENSION = 4096;

/** Icon metadata needed to draw icon nodes in static renders. */
export interface IconGlyphData {
  name?: string;
  label?: string;
  body: string;
  viewBox: string;
  source?: string;
}

/** Optional theme and icon data for static diagram rendering. */
export interface DiagramRenderOptions {
  prefix?: string;
  theme?: DiagramTheme;
  icons?: Record<string, IconGlyphData>;
}

/** Metadata for one GIF Decoration, included in get_diagram and render_png results. */
export interface DecorationMetadata {
  element_type: "node" | "edge";
  element_id: string;
  gifAssetId: string;
  placement: string;
}

export interface RenderedGifFrame {
  width: number;
  height: number;
  /** RGBA pixels of the first frame. */
  rgba: Uint8ClampedArray;
  /** First frame encoded as a PNG. */
  png: Uint8Array;
}

export interface DiagramSvgResult {
  svg: string;
  width: number;
  height: number;
  decorations: DecorationMetadata[];
}

export interface DiagramPngResult {
  png: Uint8Array;
  width: number;
  height: number;
  scale: number;
  decorations: DecorationMetadata[];
}

interface Point {
  x: number;
  y: number;
}

/** Decode the first frame of a GIF and encode exactly that frame as PNG. */
export function gifFirstFramePng(bytes: Uint8Array): RenderedGifFrame | null {
  const frame = decodeGifFirstFrame(bytes);
  if (!frame) return null;
  const canvas = createCanvas(frame.width, frame.height);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(frame.width, frame.height);
  image.data.set(frame.rgba);
  ctx.putImageData(image, 0, 0);
  const png = new Uint8Array(canvas.toBuffer("image/png"));
  return { width: frame.width, height: frame.height, rgba: frame.rgba, png };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function center(node: DiagramNode): Point {
  return { x: node.x + node.w / 2, y: node.y + node.h / 2 };
}

/** Where the ray from a node's center toward `toward` leaves the node outline. */
export function nodeBoundaryPoint(node: DiagramNode, toward: Point): Point {
  const origin = center(node);
  const dx = toward.x - origin.x;
  const dy = toward.y - origin.y;
  if (dx === 0 && dy === 0) return origin;
  const halfW = node.w / 2;
  const halfH = node.h / 2;
  const scale =
    node.shape === "diamond"
      ? 1 / (Math.abs(dx) / halfW + Math.abs(dy) / halfH)
      : 1 / Math.max(Math.abs(dx) / halfW, Math.abs(dy) / halfH);
  return { x: origin.x + dx * scale, y: origin.y + dy * scale };
}

export interface RenderEdgeGeometry {
  path: string;
  label: Point;
  start: Point;
  end: Point;
  /** Sampled points along the connector for sticker placement. */
  samples: Point[];
}

function quadraticPoint(p0: Point, p1: Point, p2: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
  };
}

/** Same connector geometry as the canvas editor (elbow, straight, arc). */
export function renderEdgeGeometry(
  edge: DiagramEdge,
  from: DiagramNode,
  to: DiagramNode,
): RenderEdgeGeometry {
  const fromCenter = center(from);
  const toCenter = center(to);
  if (edge.routing === "straight") {
    const start = nodeBoundaryPoint(from, toCenter);
    const end = nodeBoundaryPoint(to, fromCenter);
    return {
      path: `M ${round(start.x)} ${round(start.y)} L ${round(end.x)} ${round(end.y)}`,
      label: { x: round((start.x + end.x) / 2), y: round((start.y + end.y) / 2 - 10) },
      start,
      end,
      samples: [start, end],
    };
  }
  if (edge.routing === "arc") {
    const start = nodeBoundaryPoint(from, toCenter);
    const end = nodeBoundaryPoint(to, fromCenter);
    const midX = (start.x + end.x) / 2;
    const midY = (start.y + end.y) / 2;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy) || 1;
    const offset = Math.min(90, Math.max(26, length * 0.22));
    const control = { x: midX - (dy / length) * offset, y: midY + (dx / length) * offset };
    const samples: Point[] = [];
    for (let index = 0; index <= 32; index += 1) {
      samples.push(quadraticPoint(start, control, end, index / 32));
    }
    const mid = quadraticPoint(start, control, end, 0.5);
    return {
      path: `M ${round(start.x)} ${round(start.y)} Q ${round(control.x)} ${round(control.y)} ${round(end.x)} ${round(end.y)}`,
      label: { x: round(mid.x), y: round(mid.y - 10) },
      start,
      end,
      samples,
    };
  }
  if (Math.abs(toCenter.x - fromCenter.x) >= Math.abs(toCenter.y - fromCenter.y)) {
    const rightward = toCenter.x >= fromCenter.x;
    const start = { x: rightward ? from.x + from.w : from.x, y: fromCenter.y };
    const end = { x: rightward ? to.x : to.x + to.w, y: toCenter.y };
    const midX = (start.x + end.x) / 2;
    const samples = [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
    return {
      path: `M ${round(start.x)} ${round(start.y)} L ${round(midX)} ${round(start.y)} L ${round(midX)} ${round(end.y)} L ${round(end.x)} ${round(end.y)}`,
      label: { x: round(midX), y: round((start.y + end.y) / 2 - 8) },
      start,
      end,
      samples,
    };
  }
  const downward = toCenter.y >= fromCenter.y;
  const start = { x: fromCenter.x, y: downward ? from.y + from.h : from.y };
  const end = { x: toCenter.x, y: downward ? to.y : to.y + to.h };
  const midY = (start.y + end.y) / 2;
  const samples = [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end];
  return {
    path: `M ${round(start.x)} ${round(start.y)} L ${round(start.x)} ${round(midY)} L ${round(end.x)} ${round(midY)} L ${round(end.x)} ${round(end.y)}`,
    label: { x: round((start.x + end.x) / 2), y: round(midY - 8) },
    start,
    end,
    samples,
  };
}

function pointAlong(samples: Point[], distance: number): Point {
  if (samples.length === 0) return { x: 0, y: 0 };
  const first = samples[0] as Point;
  if (samples.length === 1 || distance <= 0) return { ...first };
  let remaining = distance;
  for (let index = 1; index < samples.length; index += 1) {
    const from = samples[index - 1] as Point;
    const to = samples[index] as Point;
    const segment = Math.hypot(to.x - from.x, to.y - from.y);
    if (segment >= remaining) {
      const t = segment === 0 ? 0 : remaining / segment;
      return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    }
    remaining -= segment;
  }
  return { ...(samples[samples.length - 1] as Point) };
}

function pathLength(samples: Point[]): number {
  let total = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const from = samples[index - 1] as Point;
    const to = samples[index] as Point;
    total += Math.hypot(to.x - from.x, to.y - from.y);
  }
  return total;
}

/** Center point for an edge GIF sticker: midpoint (below the edge label) or near the head. */
export function edgeStickerPoint(
  edge: DiagramEdge,
  geometry: RenderEdgeGeometry,
  placement: string,
): Point {
  const total = pathLength(geometry.samples);
  const headOffset = Math.min(22, total * 0.45);
  if (placement === "head") return pointAlong(geometry.samples, Math.max(0, total - headOffset));
  const mid = pointAlong(geometry.samples, total / 2);
  if (edge.routing === "elbow" && Math.abs(geometry.start.x - geometry.end.x) < 0.5) {
    return { x: mid.x + 16, y: mid.y };
  }
  return { x: mid.x, y: mid.y + 16 };
}

export function collectDiagramDecorations(graph: DiagramGraph): DecorationMetadata[] {
  const decorations: DecorationMetadata[] = [];
  for (const node of graph.nodes) {
    if (!node.gifAssetId) continue;
    decorations.push({
      element_type: "node",
      element_id: node.id,
      gifAssetId: node.gifAssetId,
      placement: node.gifPlacement ?? DEFAULT_NODE_GIF_PLACEMENT,
    });
  }
  for (const edge of graph.edges) {
    if (!edge.gifAssetId) continue;
    decorations.push({
      element_type: "edge",
      element_id: edge.id,
      gifAssetId: edge.gifAssetId,
      placement: edge.gifPlacement ?? DEFAULT_EDGE_GIF_PLACEMENT,
    });
  }
  return decorations;
}

export function diagramRenderSize(graph: DiagramGraph): { width: number; height: number } {
  let width = DIAGRAM_MIN_WIDTH;
  let height = DIAGRAM_MIN_HEIGHT;
  for (const node of graph.nodes) {
    width = Math.max(width, node.x + node.w + DIAGRAM_PADDING * 2);
    height = Math.max(height, node.y + node.h + DIAGRAM_PADDING * 2);
  }
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

export interface GifImages {
  dataUris: Map<string, string>;
}

/** Decode the first frame of every referenced GIF once per render call. */
export function prepareGifFirstFrames(assets: ReadonlyMap<string, Uint8Array>): GifImages {
  const dataUris = new Map<string, string>();
  for (const [assetId, bytes] of assets) {
    const frame = gifFirstFramePng(bytes);
    if (frame) {
      dataUris.set(assetId, `data:image/png;base64,${Buffer.from(frame.png).toString("base64")}`);
    }
  }
  return { dataUris };
}

function wrapDiagramText(text: string, maxChars: number, maxLines: number): string[] {
  const lines: string[] = [];
  const limit = Math.max(6, maxChars);
  for (const paragraph of text.split(/\r?\n/)) {
    if (lines.length >= maxLines) break;
    if (paragraph.trim().length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const pieces: string[] = [];
      for (let index = 0; index < word.length; index += limit) {
        pieces.push(word.slice(index, index + limit));
      }
      for (const piece of pieces) {
        if (current.length === 0) current = piece;
        else if (current.length + 1 + piece.length <= limit) current = `${current} ${piece}`;
        else {
          lines.push(current);
          current = piece;
          if (lines.length >= maxLines) break;
        }
      }
      if (lines.length >= maxLines) break;
    }
    if (current.length > 0 && lines.length < maxLines) lines.push(current);
  }
  return lines.slice(0, maxLines);
}

interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function parseViewBox(raw: string | undefined): ViewBox {
  const parts = (raw ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (
    parts.length === 4 &&
    parts.every((part) => Number.isFinite(part)) &&
    (parts[2] ?? 0) > 0 &&
    (parts[3] ?? 0) > 0
  ) {
    return {
      x: parts[0] as number,
      y: parts[1] as number,
      w: parts[2] as number,
      h: parts[3] as number,
    };
  }
  return { x: 0, y: 0, w: 24, h: 24 };
}

function roundedRectRadius(node: DiagramNode): number {
  if (node.kind === "group") return 14;
  if (node.kind === "icon") return 12;
  if (node.kind === "legend") return 8;
  if (node.kind === "note") return 6;
  if (node.kind === "shape") {
    if (node.shape === "pill") return Math.min(node.h / 2, node.w / 2);
    if (node.shape === "cylinder" || node.shape === "document") {
      return Math.min(14, node.h * 0.22);
    }
  }
  return 8;
}

/**
 * SVG geometry for a node's outline. `attrs` is appended to each element (use an empty
 * string inside `<clipPath>`). Cylinders use two elements (body and top ellipse).
 */
function shapeElements(node: DiagramNode, attrs: string): string[] {
  const cx = node.x + node.w / 2;
  const cy = node.y + node.h / 2;
  const shape = node.kind === "shape" ? (node.shape ?? "box") : "box";
  if (shape === "diamond") {
    return [
      `<path d="M ${round(cx)} ${round(node.y)} L ${round(node.x + node.w)} ${round(cy)} L ${round(cx)} ${round(node.y + node.h)} L ${round(node.x)} ${round(cy)} Z" ${attrs}/>`,
    ];
  }
  if (shape === "cylinder") {
    const ry = Math.min(14, node.h * 0.22);
    const body = `M ${round(node.x)} ${round(node.y + ry)} L ${round(node.x)} ${round(node.y + node.h - ry)} A ${round(node.w / 2)} ${round(ry)} 0 0 0 ${round(node.x + node.w)} ${round(node.y + node.h - ry)} L ${round(node.x + node.w)} ${round(node.y + ry)} Z`;
    return [
      `<path d="${body}" ${attrs}/>`,
      `<ellipse cx="${round(cx)}" cy="${round(node.y + ry)}" rx="${round(node.w / 2)}" ry="${round(ry)}" ${attrs}/>`,
    ];
  }
  if (shape === "document") {
    const wave = Math.min(14, node.h * 0.22);
    const bottom = node.y + node.h;
    const d = `M ${round(node.x)} ${round(node.y)} L ${round(node.x + node.w)} ${round(node.y)} L ${round(node.x + node.w)} ${round(bottom - wave)} C ${round(node.x + node.w * 0.76)} ${round(bottom - wave * 1.9)}, ${round(node.x + node.w * 0.58)} ${round(bottom + wave * 0.25)}, ${round(node.x + node.w * 0.4)} ${round(bottom - wave * 0.5)} C ${round(node.x + node.w * 0.24)} ${round(bottom - wave * 1.1)}, ${round(node.x + node.w * 0.12)} ${round(bottom - wave * 0.2)}, ${round(node.x)} ${round(bottom - wave * 0.7)} Z`;
    return [`<path d="${d}" ${attrs}/>`];
  }
  if (shape === "cloud") {
    const x = node.x;
    const y = node.y;
    const w = node.w;
    const h = node.h;
    const d = `M ${round(x + w * 0.22)} ${round(y + h * 0.84)} C ${round(x + w * 0.06)} ${round(y + h * 0.84)}, ${round(x + w * 0.01)} ${round(y + h * 0.62)}, ${round(x + w * 0.13)} ${round(y + h * 0.48)} C ${round(x + w * 0.11)} ${round(y + h * 0.27)}, ${round(x + w * 0.32)} ${round(y + h * 0.14)}, ${round(x + w * 0.46)} ${round(y + h * 0.27)} C ${round(x + w * 0.57)} ${round(y + h * 0.06)}, ${round(x + w * 0.86)} ${round(y + h * 0.12)}, ${round(x + w * 0.86)} ${round(y + h * 0.4)} C ${round(x + w * 1.01)} ${round(y + h * 0.5)}, ${round(x + w * 0.98)} ${round(y + h * 0.84)}, ${round(x + w * 0.78)} ${round(y + h * 0.84)} Z`;
    return [`<path d="${d}" ${attrs}/>`];
  }
  const radius = roundedRectRadius(node);
  return [
    `<rect x="${round(node.x)}" y="${round(node.y)}" width="${round(node.w)}" height="${round(node.h)}" rx="${round(radius)}" ${attrs}/>`,
  ];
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

interface MarkupContext {
  prefix: string;
  images: GifImages;
  palette: DiagramPalette;
  font: string;
  rough: boolean;
  icons: Record<string, IconGlyphData>;
}

function haloAttrs(decorated: boolean): string {
  return decorated
    ? ' stroke="#0e0e12" stroke-width="3" paint-order="stroke" stroke-linejoin="round"'
    : "";
}

function surfaceMarkup(
  node: DiagramNode,
  ctx: MarkupContext,
  paint: NodePaint,
  extraShapeAttrs: string,
): string {
  const roughFilter = ctx.rough ? ` filter="url(#${ctx.prefix}-rough)"` : "";
  const gifUri = node.gifAssetId ? ctx.images.dataUris.get(node.gifAssetId) : undefined;
  const clipId = `${ctx.prefix}-clip-${node.id}`;
  const shapeDefs = shapeElements(node, "");
  const baseAttrs = `fill="${escapeXml(paint.fill)}" stroke="${escapeXml(paint.stroke)}" stroke-width="1.5"${extraShapeAttrs}`;
  const baseShapes = (attrs: string) => shapeElements(node, `${attrs}${roughFilter}`).join("");
  if (!gifUri) return baseShapes(baseAttrs);
  const placement = node.gifPlacement ?? DEFAULT_NODE_GIF_PLACEMENT;
  if (placement === "background") {
    return [
      `<defs><clipPath id="${clipId}">${shapeDefs.join("")}</clipPath></defs>`,
      shapeElements(node, `fill="${escapeXml(paint.fill)}" stroke="none"`).join(""),
      `<g clip-path="url(#${clipId})"><image href="${escapeXml(gifUri)}" x="${round(node.x)}" y="${round(node.y)}" width="${round(node.w)}" height="${round(node.h)}" preserveAspectRatio="xMidYMid slice"/><rect x="${round(node.x)}" y="${round(node.y)}" width="${round(node.w)}" height="${round(node.h)}" fill="#0a0c12" opacity="0.5"/></g>`,
      shapeElements(
        node,
        `fill="none" stroke="${escapeXml(paint.stroke)}" stroke-width="1.5"${extraShapeAttrs}${roughFilter}`,
      ).join(""),
    ].join("");
  }
  const size = Math.max(8, Math.min(34, Math.max(14, node.h - 12), Math.max(8, node.w - 8)));
  const tileX = node.x + 8;
  const tileY = node.y + (node.h - size) / 2;
  const tileId = `${clipId}-tile`;
  return [
    baseShapes(baseAttrs),
    `<defs><clipPath id="${clipId}">${shapeDefs.join("")}</clipPath><clipPath id="${tileId}"><rect x="${round(tileX)}" y="${round(tileY)}" width="${round(size)}" height="${round(size)}" rx="6"/></clipPath></defs>`,
    `<g clip-path="url(#${clipId})"><g clip-path="url(#${tileId})"><image href="${escapeXml(gifUri)}" x="${round(tileX)}" y="${round(tileY)}" width="${round(size)}" height="${round(size)}" preserveAspectRatio="xMidYMid slice"/></g><rect x="${round(tileX)}" y="${round(tileY)}" width="${round(size)}" height="${round(size)}" rx="6" fill="none" stroke="#ffffff" stroke-opacity="0.22"/></g>`,
  ].join("");
}

function iconTileRect(node: DiagramNode): { x: number; y: number; size: number } {
  const cx = node.x + node.w / 2;
  const size = Math.max(16, Math.min(56, node.w - 16, node.h - 24));
  return { x: cx - size / 2, y: node.y + 10, size };
}

function iconMarkup(node: DiagramNode, ctx: MarkupContext, paint: NodePaint): string {
  const roughFilter = ctx.rough ? ` filter="url(#${ctx.prefix}-rough)"` : "";
  const tile = iconTileRect(node);
  const cx = node.x + node.w / 2;
  const label = node.label || node.id;
  const labelY = Math.min(node.y + node.h - 8, tile.y + tile.size + 16);
  const gifUri = node.gifAssetId ? ctx.images.dataUris.get(node.gifAssetId) : undefined;
  const parts: string[] = [];
  const tileClipId = `${ctx.prefix}-icon-tile-${node.id}`;
  parts.push(
    `<rect x="${round(tile.x)}" y="${round(tile.y)}" width="${round(tile.size)}" height="${round(tile.size)}" rx="12" fill="${escapeXml(paint.fill)}" stroke="${escapeXml(paint.stroke)}" stroke-width="1.5"${roughFilter}/>`,
  );
  if (gifUri) {
    parts.push(
      `<defs><clipPath id="${tileClipId}"><rect x="${round(tile.x)}" y="${round(tile.y)}" width="${round(tile.size)}" height="${round(tile.size)}" rx="12"/></clipPath></defs>`,
      `<g clip-path="url(#${tileClipId})"><image href="${escapeXml(gifUri)}" x="${round(tile.x)}" y="${round(tile.y)}" width="${round(tile.size)}" height="${round(tile.size)}" preserveAspectRatio="xMidYMid slice"/></g>`,
    );
  }
  const data = node.icon ? ctx.icons[node.icon] : undefined;
  if (data) {
    const vb = parseViewBox(data.viewBox);
    const inner = tile.size - 16;
    const scale = Math.min(inner / vb.w, inner / vb.h);
    const tx = tile.x + 8 + (inner - vb.w * scale) / 2 - vb.x * scale;
    const ty = tile.y + 8 + (inner - vb.h * scale) / 2 - vb.y * scale;
    parts.push(
      `<g transform="translate(${round(tx)} ${round(ty)}) scale(${round(scale)})">${data.body}</g>`,
    );
  } else {
    parts.push(
      `<text x="${round(cx)}" y="${round(tile.y + tile.size / 2 + 7)}" text-anchor="middle" font-family="${ctx.font}" font-size="20" font-weight="700" fill="${escapeXml(paint.text)}">?</text>`,
    );
  }
  parts.push(
    `<text x="${round(cx)}" y="${round(labelY)}" text-anchor="middle" font-family="${ctx.font}" font-size="11.5" font-weight="650" fill="${escapeXml(paint.text)}"${haloAttrs(Boolean(gifUri))}>${escapeXml(label)}</text>`,
  );
  return parts.join("");
}

function legendContent(node: DiagramNode, ctx: MarkupContext, paint: NodePaint): string {
  const title = node.label || node.id;
  const items = node.items && node.items.length > 0 ? node.items : (node.text ?? "").split("\n");
  const maxRows = Math.max(1, Math.floor((node.h - 46) / 18));
  const decorated = Boolean(node.gifAssetId);
  const parts: string[] = [
    `<text x="${round(node.x + 12)}" y="${round(node.y + 21)}" font-family="${ctx.font}" font-size="12" font-weight="700" fill="${escapeXml(paint.text)}"${haloAttrs(decorated)}>${escapeXml(title)}</text>`,
  ];
  items.slice(0, maxRows).forEach((item, index) => {
    const rowY = node.y + 42 + index * 18;
    const token = LEGEND_SWATCH_TOKENS[index % LEGEND_SWATCH_TOKENS.length] ?? "slate";
    const swatchColor = styleColorValue(token) ?? "#94a3b8";
    parts.push(
      `<rect x="${round(node.x + 12)}" y="${round(rowY - 8)}" width="9" height="9" rx="2" fill="${swatchColor}"/>`,
      `<text x="${round(node.x + 27)}" y="${round(rowY)}" font-family="${ctx.font}" font-size="11" fill="${escapeXml(paint.text)}"${haloAttrs(decorated)}>${escapeXml(item)}</text>`,
    );
  });
  return parts.join("");
}

function noteContent(node: DiagramNode, ctx: MarkupContext, paint: NodePaint): string {
  const title = node.label;
  const body = node.text ?? "";
  const lineHeight = 15;
  const titleOffset = title ? 22 : 0;
  const maxLines = Math.max(1, Math.floor((node.h - 24 - titleOffset) / lineHeight));
  const maxChars = Math.max(10, Math.floor((node.w - 24) / 6.1));
  const lines = wrapDiagramText(body, maxChars, maxLines);
  const decorated = Boolean(node.gifAssetId);
  const parts: string[] = [
    `<path d="M ${round(node.x + node.w - 14)} ${round(node.y)} L ${round(node.x + node.w)} ${round(node.y + 14)} L ${round(node.x + node.w)} ${round(node.y)} Z" fill="${escapeXml(ctx.palette.noteStroke)}" opacity="0.7"/>`,
  ];
  if (title) {
    parts.push(
      `<text x="${round(node.x + 12)}" y="${round(node.y + 20)}" font-family="${ctx.font}" font-size="11.5" font-weight="700" fill="${escapeXml(paint.text)}"${haloAttrs(decorated)}>${escapeXml(title)}</text>`,
    );
  }
  lines.forEach((line, index) => {
    parts.push(
      `<text x="${round(node.x + 12)}" y="${round(node.y + 20 + titleOffset + index * lineHeight)}" font-family="${ctx.font}" font-size="10.5" fill="${escapeXml(paint.text)}"${haloAttrs(decorated)}>${escapeXml(line)}</text>`,
    );
  });
  return parts.join("");
}

function nodeMarkup(node: DiagramNode, ctx: MarkupContext): string {
  const label = escapeXml(node.label || node.id);
  const paint = nodePaint(node, ctx.palette);
  const decorated = Boolean(node.gifAssetId);
  const extras: string[] = [
    `data-node-id="${escapeXml(node.id)}"`,
    `data-node-kind="${node.kind}"`,
  ];
  if (node.kind === "shape") extras.push(`data-node-shape="${node.shape ?? "box"}"`);
  if (node.kind === "icon" && node.icon) extras.push(`data-node-icon="${escapeXml(node.icon)}"`);
  if (decorated) {
    extras.push(`data-gif-placement="${node.gifPlacement ?? DEFAULT_NODE_GIF_PLACEMENT}"`);
  }
  const open = `<g ${extras.join(" ")}>`;
  if (node.kind === "icon") {
    return `${open}${iconMarkup(node, ctx, paint)}</g>`;
  }
  const extraShapeAttrs = node.kind === "group" ? ' stroke-dasharray="7 5"' : "";
  const parts: string[] = [open, surfaceMarkup(node, ctx, paint, extraShapeAttrs)];
  if (node.kind === "group") {
    parts.push(
      `<text x="${round(node.x + 12)}" y="${round(node.y + 21)}" font-family="${ctx.font}" font-size="12" font-weight="700" fill="${escapeXml(paint.text)}"${haloAttrs(decorated)}>${label}</text>`,
    );
  } else if (node.kind === "legend") {
    parts.push(legendContent(node, ctx, paint));
  } else if (node.kind === "note") {
    parts.push(noteContent(node, ctx, paint));
  } else {
    const cx = round(node.x + node.w / 2);
    const offset = node.shape === "cylinder" ? 10 : node.shape === "document" ? 7 : 5;
    const baseline = round(node.y + node.h / 2 + offset);
    parts.push(
      `<text x="${cx}" y="${baseline}" text-anchor="middle" font-family="${ctx.font}" font-size="14" font-weight="600" fill="${escapeXml(paint.text)}"${haloAttrs(decorated)}>${label}</text>`,
    );
  }
  parts.push("</g>");
  return parts.join("");
}

function stickerMarkup(
  id: string,
  point: Point,
  gifUri: string,
  attributes: string,
  backdrop: string,
): string {
  const size = 28;
  const x = point.x - size / 2;
  const y = point.y - size / 2;
  const clipId = `${id}-clip`;
  return [
    `<g ${attributes}>`,
    `<defs><clipPath id="${clipId}"><rect x="${round(x)}" y="${round(y)}" width="${size}" height="${size}" rx="7"/></clipPath></defs>`,
    `<rect x="${round(x - 2)}" y="${round(y - 2)}" width="${size + 4}" height="${size + 4}" rx="9" fill="${backdrop}" stroke="${backdrop}" stroke-width="1.5"/>`,
    `<g clip-path="url(#${clipId})"><image href="${escapeXml(gifUri)}" x="${round(x)}" y="${round(y)}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice"/></g>`,
    `</g>`,
  ].join("");
}

function effectiveEdgeColor(edge: DiagramEdge, palette: DiagramPalette): string {
  return (
    styleColorValue(edge.override?.color) ?? styleColorValue(edge.override?.stroke) ?? palette.edge
  );
}

function edgeWidth(edge: DiagramEdge): number {
  const raw = edge.override?.width;
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(1, raw) : 2;
}

function groupDepth(node: DiagramNode, byId: ReadonlyMap<string, DiagramNode>): number {
  let depth = 0;
  let cursor: DiagramNode | undefined = node;
  const seen = new Set<string>();
  while (cursor?.parentId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    cursor = byId.get(cursor.parentId);
    if (cursor) depth += 1;
  }
  return depth;
}

/**
 * Render the inside of a diagram SVG document (no outer `<svg>` tag). `prefix` keeps
 * marker and clip ids unique when several diagrams share one board document.
 */
export function diagramSvgBody(
  graph: DiagramGraph,
  images: GifImages,
  width: number,
  height: number,
  prefix: string,
  options: { theme?: DiagramTheme; icons?: Record<string, IconGlyphData> } = {},
): string {
  const palette = diagramPaletteFor(options.theme);
  const font = escapeXml(diagramFontFamily(options.theme));
  const rough = options.theme?.typeface === "rough";
  const ctx: MarkupContext = {
    prefix,
    images,
    palette,
    font,
    rough,
    icons: options.icons ?? {},
  };
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const geometryById = new Map<string, RenderEdgeGeometry>();
  const edgeColors = new Map<string, number>();
  const registerColor = (color: string): number => {
    const existing = edgeColors.get(color);
    if (existing !== undefined) return existing;
    const index = edgeColors.size;
    edgeColors.set(color, index);
    return index;
  };
  registerColor(palette.edge);
  for (const edge of graph.edges) registerColor(effectiveEdgeColor(edge, palette));
  const colorIndex = (color: string): number => edgeColors.get(color) ?? 0;

  const parts: string[] = [];
  const defs: string[] = [];
  for (const [color, index] of edgeColors) {
    defs.push(
      `<marker id="${prefix}-arrow-end-${index}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${escapeXml(color)}"/></marker>`,
      `<marker id="${prefix}-arrow-start-${index}" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 10 0 L 0 5 L 10 10 z" fill="${escapeXml(color)}"/></marker>`,
    );
  }
  if (rough) {
    defs.push(
      `<filter id="${prefix}-rough" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="2" seed="7" result="noise"/><feDisplacementMap in="SourceGraphic" in2="noise" scale="3" xChannelSelector="R" yChannelSelector="G"/></filter>`,
    );
  }
  parts.push(`<defs>${defs.join("")}</defs>`);
  const background = palette.canvas === "transparent" ? RENDER_BACKGROUND : palette.canvas;
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${background}"/>`);

  const groups = graph.nodes
    .map((node, index) => ({ node, index }))
    .filter((entry) => entry.node.kind === "group")
    .sort(
      (left, right) =>
        groupDepth(left.node, nodeById) - groupDepth(right.node, nodeById) ||
        left.index - right.index,
    )
    .map((entry) => entry.node);
  const otherNodes = graph.nodes.filter((node) => node.kind !== "group");

  for (const node of groups) parts.push(nodeMarkup(node, ctx));

  const roughFilter = rough ? ` filter="url(#${prefix}-rough)"` : "";
  for (const edge of graph.edges) {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    if (!from || !to) continue;
    const geometry = renderEdgeGeometry(edge, from, to);
    geometryById.set(edge.id, geometry);
    const color = effectiveEdgeColor(edge, palette);
    const markerIndex = colorIndex(color);
    const markerEnd =
      edge.arrow === "forward" || edge.arrow === "both"
        ? ` marker-end="url(#${prefix}-arrow-end-${markerIndex})"`
        : "";
    const markerStart =
      edge.arrow === "back" || edge.arrow === "both"
        ? ` marker-start="url(#${prefix}-arrow-start-${markerIndex})"`
        : "";
    const dash = edge.style === "dashed" ? ' stroke-dasharray="7 6"' : "";
    const widthValue = edgeWidth(edge);
    parts.push(
      `<g data-edge-id="${escapeXml(edge.id)}" data-edge-routing="${edge.routing}" data-edge-style="${edge.style}" data-edge-arrow="${edge.arrow}"><path d="${geometry.path}" fill="none" stroke="${escapeXml(color)}" stroke-width="${round(widthValue)}"${dash}${markerStart}${markerEnd}${roughFilter}/>`,
    );
    if (edge.label) {
      const label = escapeXml(edge.label);
      const widthPx = edge.label.length * 6.8 + 14;
      parts.push(
        `<rect x="${round(geometry.label.x - widthPx / 2)}" y="${round(geometry.label.y - 12)}" width="${round(widthPx)}" height="17" rx="4" fill="${escapeXml(palette.edgeLabelBg)}" opacity="0.92"/><text x="${round(geometry.label.x)}" y="${round(geometry.label.y + 1)}" text-anchor="middle" font-family="${font}" font-size="11" fill="${escapeXml(palette.edgeLabelText)}">${label}</text>`,
      );
    }
    parts.push(`</g>`);
  }

  for (const node of otherNodes) parts.push(nodeMarkup(node, ctx));

  for (const edge of graph.edges) {
    if (!edge.gifAssetId) continue;
    const gifUri = images.dataUris.get(edge.gifAssetId);
    const geometry = geometryById.get(edge.id);
    if (!gifUri || !geometry) continue;
    const placement = edge.gifPlacement ?? DEFAULT_EDGE_GIF_PLACEMENT;
    const point = edgeStickerPoint(edge, geometry, placement);
    parts.push(
      stickerMarkup(
        `${prefix}-edge-${edge.id}`,
        point,
        gifUri,
        `data-edge-sticker="${escapeXml(edge.id)}" data-gif-placement="${placement}"`,
        RENDER_BACKGROUND,
      ),
    );
  }
  return parts.join("");
}

/** Single-frame SVG rendering of a diagram graph (static export truth). */
export function renderDiagramSvg(
  graph: DiagramGraph,
  assets: ReadonlyMap<string, Uint8Array>,
  options: DiagramRenderOptions = {},
): DiagramSvgResult {
  const { width, height } = diagramRenderSize(graph);
  const prefix = options.prefix ?? "diagram";
  const images = prepareGifFirstFrames(assets);
  const body = diagramSvgBody(graph, images, width, height, prefix, {
    theme: options.theme,
    icons: options.icons,
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  return { svg, width, height, decorations: collectDiagramDecorations(graph) };
}

/** Rasterize an SVG document string to PNG bytes at the requested pixel scale. */
export async function rasterizeSvgToPng(svg: string, scale = 1): Promise<Uint8Array> {
  const image = await loadImage(Buffer.from(svg));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0, width, height);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

export function clampRenderScale(width: number, height: number, requested: number): number {
  const scale = Math.min(4, Math.max(0.25, requested));
  const longest = Math.max(width, height) * scale;
  if (longest <= MAX_PNG_DIMENSION) return scale;
  return Math.max(0.25, MAX_PNG_DIMENSION / Math.max(width, height));
}

/** Render a diagram to PNG, showing exactly the first frame of each GIF Decoration. */
export async function renderDiagramPng(
  graph: DiagramGraph,
  assets: ReadonlyMap<string, Uint8Array>,
  options: {
    scale?: number;
    prefix?: string;
    theme?: DiagramTheme;
    icons?: Record<string, IconGlyphData>;
  } = {},
): Promise<DiagramPngResult> {
  const { svg, width, height, decorations } = renderDiagramSvg(graph, assets, {
    prefix: options.prefix,
    theme: options.theme,
    icons: options.icons,
  });
  const scale = clampRenderScale(width, height, options.scale ?? 2);
  const png = await rasterizeSvgToPng(svg, scale);
  return {
    png,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
    decorations,
  };
}

/** SVG string helper for callers that want only an SVG fragment. */
export function svgDataUriForFrame(png: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
}

/** First-frame data URI for an asset, or null when the bytes are not a readable GIF. */
export function gifFirstFrameDataUri(bytes: Uint8Array): string | null {
  const frame = gifFirstFramePng(bytes);
  return frame ? svgDataUriForFrame(frame.png) : null;
}
