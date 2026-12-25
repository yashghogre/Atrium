import { createCanvas, loadImage } from "@napi-rs/canvas";
import { DEFAULT_EDGE_GIF_PLACEMENT, DEFAULT_NODE_GIF_PLACEMENT } from "./diagrams";
import type { DiagramEdge, DiagramGraph, DiagramNode } from "./diagrams";
import { decodeGifFirstFrame } from "./gifDecoder";

export const RENDER_BACKGROUND = "#0e0e12";
export const DIAGRAM_PADDING = 40;
export const DIAGRAM_MIN_WIDTH = 320;
export const DIAGRAM_MIN_HEIGHT = 200;
export const MAX_PNG_DIMENSION = 4096;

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

function nodeShapeSvg(node: DiagramNode, attrs: string): string {
  const cx = node.x + node.w / 2;
  const cy = node.y + node.h / 2;
  if (node.shape === "diamond") {
    return `<path d="M ${round(cx)} ${round(node.y)} L ${round(node.x + node.w)} ${round(cy)} L ${round(cx)} ${round(node.y + node.h)} L ${round(node.x)} ${round(cy)} Z" ${attrs}/>`;
  }
  const radius = node.shape === "pill" ? Math.min(node.h / 2, node.w / 2) : 8;
  return `<rect x="${round(node.x)}" y="${round(node.y)}" width="${round(node.w)}" height="${round(node.h)}" rx="${round(radius)}" ${attrs}/>`;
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

interface GifImages {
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

function nodeMarkup(node: DiagramNode, prefix: string, images: GifImages): string {
  const label = escapeXml(node.label || node.id);
  const cx = (node.x + node.w / 2).toFixed(2);
  const baseline = node.y + node.h / 2 + 5;
  const textFill = "#eef2f8";
  const shapeId = `${prefix}-shape-${node.id}`;
  const gifUri = node.gifAssetId ? images.dataUris.get(node.gifAssetId) : undefined;
  if (!gifUri || !node.gifAssetId) {
    return [
      `<g data-node-id="${escapeXml(node.id)}">`,
      nodeShapeSvg(node, 'fill="#1b2330" stroke="#5b6b82" stroke-width="1.5"'),
      `<text x="${cx}" y="${round(baseline)}" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="600" fill="${textFill}">${label}</text>`,
      `</g>`,
    ].join("");
  }
  const placement = node.gifPlacement ?? DEFAULT_NODE_GIF_PLACEMENT;
  const parts: string[] = [];
  parts.push(`<defs><clipPath id="${shapeId}">${nodeShapeSvg(node, "")}</clipPath></defs>`);
  parts.push(`<g data-node-id="${escapeXml(node.id)}" data-gif-placement="${placement}">`);
  if (placement === "background") {
    parts.push(nodeShapeSvg(node, 'fill="#1b2330"'));
    parts.push(
      `<g clip-path="url(#${shapeId})"><image href="${gifUri}" x="${round(node.x)}" y="${round(node.y)}" width="${round(node.w)}" height="${round(node.h)}" preserveAspectRatio="xMidYMid slice"/><rect x="${round(node.x)}" y="${round(node.y)}" width="${round(node.w)}" height="${round(node.h)}" fill="#0a0c12" opacity="0.5"/></g>`,
    );
    parts.push(nodeShapeSvg(node, 'fill="none" stroke="#5b6b82" stroke-width="1.5"'));
  } else {
    const size = Math.max(14, Math.min(node.h - 12, 34));
    const tileX = node.x + 8;
    const tileY = node.y + (node.h - size) / 2;
    const tileId = `${prefix}-tile-${node.id}`;
    parts.push(nodeShapeSvg(node, 'fill="#1b2330" stroke="#5b6b82" stroke-width="1.5"'));
    parts.push(
      `<defs><clipPath id="${tileId}"><rect x="${round(tileX)}" y="${round(tileY)}" width="${round(size)}" height="${round(size)}" rx="6"/></clipPath><clipPath id="${tileId}-node">${nodeShapeSvg(node, "")}</clipPath></defs>`,
    );
    parts.push(
      `<g clip-path="url(#${tileId}-node)"><g clip-path="url(#${tileId})"><image href="${gifUri}" x="${round(tileX)}" y="${round(tileY)}" width="${round(size)}" height="${round(size)}" preserveAspectRatio="xMidYMid slice"/></g><rect x="${round(tileX)}" y="${round(tileY)}" width="${round(size)}" height="${round(size)}" rx="6" fill="none" stroke="#ffffff" stroke-opacity="0.22"/></g>`,
    );
  }
  parts.push(
    `<text x="${cx}" y="${round(baseline)}" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="600" fill="${textFill}" stroke="#0e0e12" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${label}</text>`,
  );
  parts.push(`</g>`);
  return parts.join("");
}

function stickerMarkup(id: string, point: Point, gifUri: string, attributes: string): string {
  const size = 28;
  const x = point.x - size / 2;
  const y = point.y - size / 2;
  const clipId = `${id}-clip`;
  return [
    `<g ${attributes}>`,
    `<defs><clipPath id="${clipId}"><rect x="${round(x)}" y="${round(y)}" width="${size}" height="${size}" rx="7"/></clipPath></defs>`,
    `<rect x="${round(x - 2)}" y="${round(y - 2)}" width="${size + 4}" height="${size + 4}" rx="9" fill="#0e0e12" stroke="#0e0e12" stroke-width="1.5"/>`,
    `<g clip-path="url(#${clipId})"><image href="${gifUri}" x="${round(x)}" y="${round(y)}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice"/></g>`,
    `</g>`,
  ].join("");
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
): string {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const parts: string[] = [];
  parts.push(
    `<defs><marker id="${prefix}-arrow-end" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#9fb3c8"/></marker><marker id="${prefix}-arrow-start" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 10 0 L 0 5 L 10 10 z" fill="#9fb3c8"/></marker></defs>`,
  );
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${RENDER_BACKGROUND}"/>`);

  const geometryById = new Map<string, RenderEdgeGeometry>();
  for (const edge of graph.edges) {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    if (!from || !to) continue;
    const geometry = renderEdgeGeometry(edge, from, to);
    geometryById.set(edge.id, geometry);
    const markerEnd =
      edge.arrow === "forward" || edge.arrow === "both"
        ? ` marker-end="url(#${prefix}-arrow-end)"`
        : "";
    const markerStart =
      edge.arrow === "back" || edge.arrow === "both"
        ? ` marker-start="url(#${prefix}-arrow-start)"`
        : "";
    const dash = edge.style === "dashed" ? ' stroke-dasharray="7 6"' : "";
    parts.push(
      `<g data-edge-id="${escapeXml(edge.id)}"><path d="${geometry.path}" fill="none" stroke="#9fb3c8" stroke-width="2"${dash}${markerStart}${markerEnd}/>`,
    );
    if (edge.label) {
      const label = escapeXml(edge.label);
      const widthPx = edge.label.length * 6.8 + 14;
      parts.push(
        `<rect x="${round(geometry.label.x - widthPx / 2)}" y="${round(geometry.label.y - 12)}" width="${round(widthPx)}" height="17" rx="4" fill="#101016" opacity="0.92"/><text x="${round(geometry.label.x)}" y="${round(geometry.label.y + 1)}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#d6d6e2">${label}</text>`,
      );
    }
    parts.push(`</g>`);
  }

  for (const node of graph.nodes) {
    parts.push(nodeMarkup(node, prefix, images));
  }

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
      ),
    );
  }
  return parts.join("");
}

/** Single-frame SVG rendering of a diagram graph (static export truth). */
export function renderDiagramSvg(
  graph: DiagramGraph,
  assets: ReadonlyMap<string, Uint8Array>,
  options: { prefix?: string } = {},
): DiagramSvgResult {
  const { width, height } = diagramRenderSize(graph);
  const prefix = options.prefix ?? "diagram";
  const images = prepareGifFirstFrames(assets);
  const body = diagramSvgBody(graph, images, width, height, prefix);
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
  options: { scale?: number; prefix?: string } = {},
): Promise<DiagramPngResult> {
  const { svg, width, height, decorations } = renderDiagramSvg(graph, assets, {
    prefix: options.prefix,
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
