import type { CardDto } from "./cards";
import type { DiagramGraph } from "./diagrams";
import {
  clampRenderScale,
  collectDiagramDecorations,
  diagramRenderSize,
  diagramSvgBody,
  gifFirstFramePng,
  prepareGifFirstFrames,
  RENDER_BACKGROUND,
  rasterizeSvgToPng,
  svgDataUriForFrame,
} from "./diagramRender";

export interface RenderAsset {
  bytes: Uint8Array;
  mime: string;
}

export interface RenderDiagramRef {
  id: string;
  graph: DiagramGraph;
}

export interface RenderedBoardDecoration {
  element_type: "node" | "edge";
  element_id: string;
  gifAssetId: string;
  placement: string;
  diagram_id: string;
  card_id: string;
}

export interface BoardSvgResult {
  svg: string;
  width: number;
  height: number;
  decorations: RenderedBoardDecoration[];
}

export interface BoardPngResult extends BoardSvgResult {
  png: Uint8Array;
  scale: number;
}

export interface CardSvgResult {
  svg: string;
  width: number;
  height: number;
  decorations: RenderedBoardDecoration[];
}

export interface CardPngResult extends CardSvgResult {
  png: Uint8Array;
  scale: number;
}

export interface RenderBoardEdge {
  from_id: string;
  to_id: string;
  label?: string | null;
}

const CARD_PADDING = 48;
const CARD_BORDER_PAD = 24;
const KIND_COLORS: Record<string, string> = {
  sticky: "#f2d17c",
  note: "#9fb3c8",
  question: "#b197fc",
  decision: "#8ce99a",
  source: "#74c0fc",
  link: "#74c0fc",
  heading: "#eef2f8",
  code: "#9fb3c8",
  table: "#9fb3c8",
  portal: "#f0c56b",
  chart: "#8ce99a",
  gif: "#f0c56b",
  image: "#f0c56b",
  diagram: "#8ce99a",
  frame: "#8a8a9c",
  "file/pdf": "#9fb3c8",
  voice: "#b197fc",
  video: "#b197fc",
};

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

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length <= maxChars || current.length === 0) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
    if (lines.length >= maxLines) break;
  }
  return lines.slice(0, maxLines);
}

function bodyText(card: CardDto): string {
  const text = card.body?.text;
  return typeof text === "string" ? text : "";
}

function bodyAssetId(card: CardDto): string | null {
  const assetId = card.body?.asset_id;
  return typeof assetId === "string" && assetId.length > 0 ? assetId : null;
}

function chartRows(card: CardDto): Array<{ label: string; value: number }> {
  const raw = card.body?.rows;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 8).map((row) => {
    const record = (row ?? {}) as { label?: unknown; value?: unknown };
    return {
      label: typeof record.label === "string" ? record.label : "",
      value: typeof record.value === "number" && Number.isFinite(record.value) ? record.value : 0,
    };
  });
}

function cardMarkup(
  card: CardDto,
  x: number,
  y: number,
  w: number,
  h: number,
  images: ReturnType<typeof prepareGifFirstFrames>,
  assets: ReadonlyMap<string, RenderAsset>,
  diagrams: ReadonlyMap<string, RenderDiagramRef>,
  prefix: string,
): string {
  const isFrame = card.kind === "frame";
  const kindColor = KIND_COLORS[card.kind] ?? "#9fb3c8";
  const parts: string[] = [];
  if (isFrame) {
    parts.push(
      `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" rx="14" fill="#141a24" fill-opacity="0.55" stroke="#3a465a" stroke-width="1.5" stroke-dasharray="8 6"/>`,
      `<text x="${round(x + 16)}" y="${round(y + 24)}" font-family="sans-serif" font-size="13" font-weight="700" fill="#cfd8e6">${escapeXml(bodyText(card) || "Frame")}</text>`,
    );
    return parts.join("");
  }
  parts.push(
    `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" rx="12" fill="#1b2330" stroke="#2a3648" stroke-width="1.5"/>`,
    `<circle cx="${round(x + 16)}" cy="${round(y + 16)}" r="4" fill="${kindColor}"/>`,
    `<text x="${round(x + 26)}" y="${round(y + 20)}" font-family="sans-serif" font-size="10" font-weight="700" letter-spacing="0.6" fill="#8a9ab0">${escapeXml(card.kind.toUpperCase())}</text>`,
  );
  const innerX = x + 12;
  const innerY = y + 30;
  const innerW = Math.max(10, w - 24);
  const innerH = Math.max(10, h - 42);
  const diagram = card.kind === "diagram" ? diagrams.get(card.id) : undefined;
  if (diagram) {
    const size = diagramRenderSize(diagram.graph);
    const body = diagramSvgBody(
      diagram.graph,
      images,
      size.width,
      size.height,
      `${prefix}-d-${card.id}`,
    );
    parts.push(
      `<svg x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" viewBox="0 0 ${size.width} ${size.height}" preserveAspectRatio="xMidYMid meet">${body}</svg>`,
    );
    return parts.join("");
  }
  const assetId = bodyAssetId(card);
  if ((card.kind === "gif" || card.kind === "image") && assetId) {
    const asset = assets.get(assetId);
    if (asset) {
      let uri: string | null = null;
      if (asset.mime === "image/gif") {
        const frame = gifFirstFramePng(asset.bytes);
        if (frame) uri = svgDataUriForFrame(frame.png);
      } else if (asset.mime.startsWith("image/")) {
        uri = `data:${asset.mime};base64,${Buffer.from(asset.bytes).toString("base64")}`;
      }
      if (uri) {
        const clipId = `${prefix}-media-${card.id}`;
        parts.push(
          `<defs><clipPath id="${clipId}"><rect x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" rx="8"/></clipPath></defs>`,
          `<g clip-path="url(#${clipId})"><rect x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" fill="#0e0e12"/><image href="${uri}" x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" preserveAspectRatio="xMidYMid meet"/></g>`,
        );
        const caption =
          bodyText(card) || (typeof card.body?.filename === "string" ? card.body.filename : "");
        if (caption) {
          parts.push(
            `<text x="${round(innerX)}" y="${round(y + h - 6)}" font-family="sans-serif" font-size="10" fill="#9aa6b8">${escapeXml(caption.slice(0, 60))}</text>`,
          );
        }
        return parts.join("");
      }
    }
  }
  if (card.kind === "chart") {
    const rows = chartRows(card);
    const max = Math.max(1, ...rows.map((row) => Math.abs(row.value)));
    const rowHeight = Math.min(22, innerH / Math.max(1, rows.length));
    rows.forEach((row, index) => {
      const barWidth = Math.max(2, (Math.abs(row.value) / max) * (innerW - 90));
      const rowY = innerY + index * rowHeight;
      parts.push(
        `<text x="${round(innerX)}" y="${round(rowY + 13)}" font-family="sans-serif" font-size="11" fill="#cfd8e6">${escapeXml(row.label.slice(0, 14))}</text>`,
        `<rect x="${round(innerX + 80)}" y="${round(rowY + 3)}" width="${round(barWidth)}" height="${round(Math.max(6, rowHeight - 7))}" rx="3" fill="#8ce99a"/>`,
        `<text x="${round(innerX + 86 + barWidth)}" y="${round(rowY + 13)}" font-family="sans-serif" font-size="10" fill="#9aa6b8">${row.value}</text>`,
      );
    });
    return parts.join("");
  }
  const title = bodyText(card);
  const lines = title
    ? wrapText(title, Math.max(6, Math.floor(innerW / 7.2)), Math.max(1, Math.floor(innerH / 17)))
    : [];
  if (card.kind === "heading") {
    parts.push(
      `<text x="${round(innerX)}" y="${round(innerY + 20)}" font-family="sans-serif" font-size="20" font-weight="700" fill="#eef2f8">${escapeXml(title.slice(0, 40))}</text>`,
    );
  } else if (lines.length > 0) {
    const fontSize = card.kind === "sticky" ? 14 : 13;
    lines.forEach((line, index) => {
      parts.push(
        `<text x="${round(innerX)}" y="${round(innerY + 14 + index * 17)}" font-family="sans-serif" font-size="${fontSize}" fill="#eef2f8">${escapeXml(line)}</text>`,
      );
    });
  } else if (card.kind === "portal") {
    parts.push(
      `<text x="${round(innerX)}" y="${round(innerY + 18)}" font-family="sans-serif" font-size="13" fill="#f0c56b">Open board →</text>`,
    );
  } else {
    parts.push(
      `<text x="${round(innerX)}" y="${round(innerY + 16)}" font-family="sans-serif" font-size="11" fill="#8a9ab0">${escapeXml(card.kind)}</text>`,
    );
  }
  return parts.join("");
}

function collectBoardDecorations(
  diagrams: ReadonlyMap<string, RenderDiagramRef>,
): RenderedBoardDecoration[] {
  const decorations: RenderedBoardDecoration[] = [];
  for (const [cardId, diagram] of diagrams) {
    for (const decoration of collectDiagramDecorations(diagram.graph)) {
      decorations.push({ ...decoration, diagram_id: diagram.id, card_id: cardId });
    }
  }
  return decorations;
}

function svgDocument(width: number, height: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
}

/** Render a Board's cards, Frames, edges and embedded diagrams to one static SVG. */
export function renderBoardSvg(input: {
  cards: CardDto[];
  edges?: RenderBoardEdge[];
  diagrams?: ReadonlyMap<string, RenderDiagramRef>;
  assets: ReadonlyMap<string, RenderAsset>;
  background?: string;
}): BoardSvgResult {
  const diagrams = input.diagrams ?? new Map<string, RenderDiagramRef>();
  const assets = input.assets;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const card of input.cards) {
    minX = Math.min(minX, card.x);
    minY = Math.min(minY, card.y);
    maxX = Math.max(maxX, card.x + card.w);
    maxY = Math.max(maxY, card.y + card.h);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 480;
    maxY = 320;
  }
  const offsetX = CARD_PADDING - minX;
  const offsetY = CARD_PADDING - minY;
  const width = Math.max(480, Math.ceil(maxX - minX + CARD_PADDING * 2));
  const height = Math.max(320, Math.ceil(maxY - minY + CARD_PADDING * 2));
  const shiftedCards = input.cards.map((card) => ({
    ...card,
    x: card.x + offsetX,
    y: card.y + offsetY,
  }));

  const bytesMap = new Map<string, Uint8Array>();
  for (const [assetId, asset] of assets) bytesMap.set(assetId, asset.bytes);
  const images = prepareGifFirstFrames(bytesMap);

  const parts: string[] = [];
  parts.push(
    `<defs><marker id="board-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#5b6b82"/></marker></defs>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${input.background ?? RENDER_BACKGROUND}"/>`,
  );

  const shiftedById = new Map(shiftedCards.map((card) => [card.id, card]));
  for (const edge of input.edges ?? []) {
    const from = shiftedById.get(edge.from_id);
    const to = shiftedById.get(edge.to_id);
    if (!from || !to) continue;
    const x1 = from.x + from.w / 2;
    const y1 = from.y + from.h / 2;
    const x2 = to.x + to.w / 2;
    const y2 = to.y + to.h / 2;
    parts.push(
      `<line x1="${round(x1)}" y1="${round(y1)}" x2="${round(x2)}" y2="${round(y2)}" stroke="#5b6b82" stroke-width="2" marker-end="url(#board-arrow)"/>`,
    );
    if (edge.label) {
      parts.push(
        `<text x="${round((x1 + x2) / 2)}" y="${round((y1 + y2) / 2 - 6)}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#cfd8e6">${escapeXml(edge.label)}</text>`,
      );
    }
  }

  const frames = shiftedCards.filter((card) => card.kind === "frame");
  const others = shiftedCards
    .filter((card) => card.kind !== "frame")
    .sort((left, right) => left.z - right.z || left.id.localeCompare(right.id));
  for (const card of [...frames, ...others]) {
    parts.push(cardMarkup(card, card.x, card.y, card.w, card.h, images, assets, diagrams, "board"));
  }

  return {
    svg: svgDocument(width, height, parts.join("")),
    width,
    height,
    decorations: collectBoardDecorations(diagrams),
  };
}

/** Render one Card (including Diagram Cards and GIF media) to one static SVG. */
export function renderCardSvg(input: {
  card: CardDto;
  diagram?: RenderDiagramRef | null;
  assets: ReadonlyMap<string, RenderAsset>;
  background?: string;
}): CardSvgResult {
  const diagrams = new Map<string, RenderDiagramRef>();
  if (input.diagram) diagrams.set(input.card.id, input.diagram);
  const width = Math.max(200, Math.ceil(input.card.w + CARD_BORDER_PAD * 2));
  const height = Math.max(120, Math.ceil(input.card.h + CARD_BORDER_PAD * 2));
  const bytesMap = new Map<string, Uint8Array>();
  for (const [assetId, asset] of input.assets) bytesMap.set(assetId, asset.bytes);
  const images = prepareGifFirstFrames(bytesMap);
  const body = cardMarkup(
    input.card,
    CARD_BORDER_PAD,
    CARD_BORDER_PAD,
    input.card.w,
    input.card.h,
    images,
    input.assets,
    diagrams,
    "card",
  );
  const svg = svgDocument(
    width,
    height,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${input.background ?? RENDER_BACKGROUND}"/>${body}`,
  );
  return { svg, width, height, decorations: collectBoardDecorations(diagrams) };
}

/** Render a Board to PNG (GIF Decorations show only their first frame). */
export async function renderBoardPng(
  input: Parameters<typeof renderBoardSvg>[0] & { scale?: number },
): Promise<BoardPngResult> {
  const { svg, width, height, decorations } = renderBoardSvg(input);
  const scale = clampRenderScale(width, height, input.scale ?? 2);
  const png = await rasterizeSvgToPng(svg, scale);
  return {
    svg,
    png,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
    decorations,
  };
}

/** Render one Card to PNG (GIF Decorations and GIF Cards show only their first frame). */
export async function renderCardPng(
  input: Parameters<typeof renderCardSvg>[0] & { scale?: number },
): Promise<CardPngResult> {
  const { svg, width, height, decorations } = renderCardSvg(input);
  const scale = clampRenderScale(width, height, input.scale ?? 2);
  const png = await rasterizeSvgToPng(svg, scale);
  return {
    svg,
    png,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
    decorations,
  };
}
