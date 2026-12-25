import type { CardDto } from "./cards";
import type { DiagramGraph } from "./diagrams";
import {
  clampRenderScale,
  collectDiagramDecorations,
  diagramRenderSize,
  diagramSvgBody,
  gifFirstFramePng,
  type GifImages,
  type IconGlyphData,
  prepareGifFirstFrames,
  RENDER_BACKGROUND,
  rasterizeSvgToPng,
  svgDataUriForFrame,
} from "./diagramRender";
import type { DiagramTheme } from "./diagramStyle";

export interface RenderAsset {
  bytes: Uint8Array;
  mime: string;
  filename?: string | null;
  durationMs?: number | null;
}

export interface RenderDiagramRef {
  id: string;
  graph: DiagramGraph;
  theme?: DiagramTheme;
  icons?: Record<string, IconGlyphData>;
  readOnly?: boolean;
  source?: string;
  diagramType?: string;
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
  style?: { line?: string; arrow?: string };
}

export interface BoardRenderInput {
  cards: CardDto[];
  edges?: RenderBoardEdge[];
  diagrams?: ReadonlyMap<string, RenderDiagramRef>;
  assets: ReadonlyMap<string, RenderAsset>;
  background?: string;
  /** Board titles keyed by board id, used to label Portal cards. */
  boardTitles?: ReadonlyMap<string, string>;
}

export interface GardenBoardRenderInput {
  title: string;
  space?: string;
  cards: CardDto[];
  edges?: RenderBoardEdge[];
  diagrams?: ReadonlyMap<string, RenderDiagramRef>;
  assets: ReadonlyMap<string, RenderAsset>;
  boardTitles?: ReadonlyMap<string, string>;
}

export interface GardenRenderInput {
  boards: GardenBoardRenderInput[];
  background?: string;
}

const CARD_PADDING = 48;
const CARD_BORDER_PAD = 24;
const GARDEN_HEADER_HEIGHT = 52;
const GARDEN_BOARD_GAP = 28;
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
  sticker: "#f0c56b",
  image: "#f0c56b",
  device: "#6fc7e8",
  diagram: "#8ce99a",
  frame: "#8a8a9c",
  "file/pdf": "#9fb3c8",
  voice: "#b197fc",
  video: "#b197fc",
};
const CARD_ACCENTS: Record<string, string> = {
  green: "#8ce99a",
  blue: "#7fb8ff",
  violet: "#c8b8ff",
  amber: "#f0c56b",
  rose: "#f08bb5",
};
const CHART_COLORS = [
  "#8ce99a",
  "#7fb8ff",
  "#c8b8ff",
  "#f0c56b",
  "#f08bb5",
  "#6fc7e8",
  "#f5a97f",
  "#a6e3a1",
];
const CHART_LABEL_COLOR = "#b9b9c9";
const CHART_VALUE_COLOR = "#f0f0f6";
const CHART_AXIS_COLOR = "#3a3a4a";
const CHART_GRID_COLOR = "#262631";
const MONO_FONT = "monospace";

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
  const limit = Math.max(1, maxChars);
  for (const rawLine of text.split(/\r?\n/)) {
    if (lines.length >= maxLines) break;
    const words = rawLine.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      const pieces: string[] = [];
      for (let index = 0; index < word.length; index += limit) {
        pieces.push(word.slice(index, index + limit));
      }
      for (const piece of pieces) {
        if (lines.length >= maxLines) break;
        const candidate = current ? `${current} ${piece}` : piece;
        if (candidate.length <= limit || current.length === 0) {
          current = candidate;
        } else {
          lines.push(current);
          current = piece;
        }
      }
      if (lines.length >= maxLines) break;
    }
    if (current && lines.length < maxLines) lines.push(current);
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

function formatChartValue(value: number): string {
  if (Object.is(value, -0)) return "0";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

interface ChartPoint {
  label: string;
  value: number;
}

function chartData(card: CardDto): {
  chartType: "bar" | "line" | "pie";
  columns: [string, string];
  rows: ChartPoint[];
} {
  const rawType = card.body?.chartType;
  const chartType = rawType === "line" || rawType === "pie" ? rawType : "bar";
  const rawColumns = card.body?.columns;
  const columns: [string, string] = [
    typeof rawColumns?.[0] === "string" ? rawColumns[0] : "Label",
    typeof rawColumns?.[1] === "string" ? rawColumns[1] : "Value",
  ];
  const raw = card.body?.rows;
  const rows: ChartPoint[] = Array.isArray(raw)
    ? raw.map((row) => ({
        label: typeof row?.label === "string" ? row.label : "",
        value: typeof row?.value === "number" && Number.isFinite(row.value) ? row.value : 0,
      }))
    : [];
  return { chartType, columns, rows };
}

function chartScale(rows: ChartPoint[]): {
  top: number;
  plotWidth: number;
  plotHeight: number;
  zeroY: number;
  y: (value: number) => number;
  slotWidth: number;
} {
  const left = 16;
  const right = 14;
  const top = 24;
  const bottom = 36;
  const chartWidth = 360;
  const chartHeight = 220;
  const plotWidth = chartWidth - left - right;
  const plotHeight = chartHeight - top - bottom;
  const values = rows.map((row) => row.value);
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (min === max) {
    min = 0;
    max = 1;
  }
  const y = (value: number) => top + ((max - value) / (max - min)) * plotHeight;
  return {
    top,
    plotWidth,
    plotHeight,
    zeroY: y(0),
    y,
    slotWidth: plotWidth / Math.max(1, rows.length),
  };
}

function chartBody(card: CardDto): string {
  const data = chartData(card);
  const chartWidth = 360;
  const chartHeight = 220;
  const description = `${data.chartType.charAt(0).toUpperCase()}${data.chartType.slice(1)} chart of ${data.columns[1]} by ${data.columns[0]}: ${data.rows
    .map((row) => `${row.label} ${formatChartValue(row.value)}`)
    .join(", ")}`;
  const parts: string[] = [
    `<title>${escapeXml(description)}</title>`,
    `<desc>${escapeXml(`${data.columns[0]} and ${data.columns[1]} for ${data.rows.length} ${data.rows.length === 1 ? "row" : "rows"}.`)}</desc>`,
  ];
  if (data.chartType === "pie") {
    const total = data.rows.reduce((sum, row) => sum + row.value, 0);
    const positive = data.rows.filter((row) => row.value > 0);
    const positiveIndex = data.rows.findIndex((row) => row.value > 0);
    const cx = 104;
    const cy = 110;
    const radius = 78;
    if (positive.length === 1) {
      const only = positive[0] as ChartPoint;
      parts.push(
        `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${CHART_COLORS[Math.max(0, positiveIndex) % CHART_COLORS.length]}"><title>${escapeXml(`${only.label}: ${formatChartValue(only.value)}`)}</title></circle>`,
      );
    } else {
      let angle = -Math.PI / 2;
      for (const [index, row] of data.rows.entries()) {
        const fraction = total > 0 ? row.value / total : 0;
        const start = angle;
        const end = angle + fraction * Math.PI * 2;
        angle = end;
        if (row.value <= 0) continue;
        const x1 = cx + radius * Math.cos(start);
        const y1 = cy + radius * Math.sin(start);
        const x2 = cx + radius * Math.cos(end);
        const y2 = cy + radius * Math.sin(end);
        const largeArc = end - start > Math.PI ? 1 : 0;
        const path = `M ${cx} ${cy} L ${round(x1)} ${round(y1)} A ${radius} ${radius} 0 ${largeArc} 1 ${round(x2)} ${round(y2)} Z`;
        parts.push(
          `<path d="${path}" fill="${CHART_COLORS[index % CHART_COLORS.length]}" stroke="#10141c" stroke-width="1"><title>${escapeXml(`${row.label}: ${formatChartValue(row.value)}`)}</title></path>`,
        );
      }
    }
    const rowStep = Math.min(22, 176 / Math.max(1, data.rows.length));
    const legendStart = Math.max(28, cy - ((data.rows.length - 1) * rowStep) / 2);
    data.rows.forEach((row, index) => {
      const y = legendStart + index * rowStep;
      const percent = total > 0 ? Math.round((row.value / total) * 100) : 0;
      parts.push(
        `<circle cx="204" cy="${round(y - 3)}" r="4.5" fill="${CHART_COLORS[index % CHART_COLORS.length]}"/>`,
        `<text x="214" y="${round(y)}" font-family="sans-serif" font-size="10" fill="${CHART_LABEL_COLOR}">${escapeXml(row.label)}</text>`,
        `<text x="${chartWidth - 8}" y="${round(y)}" text-anchor="end" font-family="sans-serif" font-size="10" font-weight="650" fill="${CHART_VALUE_COLOR}">${escapeXml(`${formatChartValue(row.value)} (${percent}%)`)}</text>`,
      );
    });
    return parts.join("");
  }
  const scale = chartScale(data.rows);
  if (data.chartType === "line") {
    for (const fraction of [0.25, 0.5, 0.75]) {
      const y = round(scale.top + scale.plotHeight * fraction);
      parts.push(
        `<line x1="16" x2="${chartWidth - 12}" y1="${y}" y2="${y}" stroke="${CHART_GRID_COLOR}" stroke-width="1"/>`,
      );
    }
  }
  parts.push(
    `<line x1="16" x2="${chartWidth - 12}" y1="${round(scale.zeroY)}" y2="${round(scale.zeroY)}" stroke="${CHART_AXIS_COLOR}" stroke-width="1"/>`,
  );
  const points = data.rows.map((row, index) => ({
    ...row,
    index,
    x: round(16 + index * scale.slotWidth + scale.slotWidth / 2),
    y: round(scale.y(row.value)),
  }));
  if (data.chartType === "line") {
    if (points.length > 1) {
      const polyline = points.map((point) => `${point.x},${point.y}`).join(" ");
      parts.push(
        `<polyline points="${polyline}" fill="none" stroke="#8ce99a" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
      );
    }
    for (const point of points) {
      parts.push(
        `<circle cx="${point.x}" cy="${point.y}" r="4" fill="${CHART_COLORS[point.index % CHART_COLORS.length]}" stroke="#10141c" stroke-width="1.5"><title>${escapeXml(`${point.label}: ${formatChartValue(point.value)}`)}</title></circle>`,
        `<text x="${point.x}" y="${Math.max(12, round(point.y - 9))}" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="650" fill="${CHART_VALUE_COLOR}">${escapeXml(formatChartValue(point.value))}</text>`,
        `<text x="${point.x}" y="${chartHeight - 12}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${CHART_LABEL_COLOR}">${escapeXml(point.label)}</text>`,
      );
    }
    return parts.join("");
  }
  data.rows.forEach((row, index) => {
    const slotX = 16 + index * scale.slotWidth;
    const barWidth = Math.min(46, scale.slotWidth * 0.62);
    const x = slotX + (scale.slotWidth - barWidth) / 2;
    const valueY = scale.y(row.value);
    const y = Math.min(valueY, scale.zeroY);
    const height = Math.abs(scale.zeroY - valueY);
    const centerX = round(slotX + scale.slotWidth / 2);
    const valueTextY =
      row.value >= 0
        ? Math.max(12, round(round(y) - 5))
        : Math.min(chartHeight - 30, round(round(y + height) + 11));
    parts.push(
      `<rect x="${round(x)}" y="${round(y)}" width="${round(barWidth)}" height="${round(Math.max(height, 1))}" rx="3" fill="${CHART_COLORS[index % CHART_COLORS.length]}"><title>${escapeXml(`${row.label}: ${formatChartValue(row.value)}`)}</title></rect>`,
      `<text x="${centerX}" y="${valueTextY}" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="650" fill="${CHART_VALUE_COLOR}">${escapeXml(formatChartValue(row.value))}</text>`,
      `<text x="${centerX}" y="${chartHeight - 12}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${CHART_LABEL_COLOR}">${escapeXml(row.label)}</text>`,
    );
  });
  return parts.join("");
}

function chartMarkup(
  card: CardDto,
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number,
): string {
  const data = chartData(card);
  return `<svg data-chart-type="${data.chartType}" x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" viewBox="0 0 360 220" preserveAspectRatio="xMidYMid meet">${chartBody(card)}</svg>`;
}

function tableMarkup(
  text: string,
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number,
): string {
  const rows = text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) =>
      line
        .split("|")
        .map((cell) => cell.trim())
        .filter((cell, index, all) => !(cell === "" && (index === 0 || index === all.length - 1))),
    );
  if (rows.length === 0) return "";
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const cellWidth = innerW / columns;
  const rowHeight = 22;
  const maxRows = Math.max(1, Math.floor(innerH / rowHeight));
  const parts: string[] = [];
  rows.slice(0, maxRows).forEach((row, rowIndex) => {
    const rowY = innerY + rowIndex * rowHeight;
    if (rowIndex === 0) {
      parts.push(
        `<line x1="${round(innerX)}" x2="${round(innerX + innerW)}" y1="${round(rowY + rowHeight)}" y2="${round(rowY + rowHeight)}" stroke="#3a465a" stroke-width="1"/>`,
      );
    }
    row.slice(0, columns).forEach((cell, cellIndex) => {
      const maxChars = Math.max(1, Math.floor(cellWidth / 6.6) - 1);
      const shown = cell.length > maxChars ? `${cell.slice(0, Math.max(1, maxChars - 1))}…` : cell;
      parts.push(
        `<text x="${round(innerX + cellIndex * cellWidth + 4)}" y="${round(rowY + 15)}" font-family="sans-serif" font-size="11" font-weight="${rowIndex === 0 ? "700" : "400"}" fill="${rowIndex === 0 ? "#eef2f8" : "#cfd8e6"}">${escapeXml(shown)}</text>`,
      );
    });
  });
  return parts.join("");
}

function placeholderLabel(text: string, x: number, y: number, fill = "#eef2f8"): string {
  return `<text x="${round(x)}" y="${round(y)}" font-family="sans-serif" font-size="13" font-weight="600" fill="${fill}">${escapeXml(text)}</text>`;
}

function mediaPlaceholder(
  card: CardDto,
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number,
  asset: RenderAsset | undefined,
): string {
  const filename = card.body?.filename ?? asset?.filename ?? "";
  const caption = bodyText(card);
  const mime = asset?.mime ?? "";
  const parts: string[] = [];
  if (card.kind === "video") {
    const cx = innerX + innerW / 2;
    const cy = innerY + innerH / 2 - 8;
    const r = Math.min(26, Math.max(14, Math.min(innerW, innerH) * 0.16));
    parts.push(
      `<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(r)}" fill="#1b2330" stroke="#5b6b82" stroke-width="1.5"/>`,
      `<path d="M ${round(cx - r * 0.3)} ${round(cy - r * 0.42)} L ${round(cx + r * 0.48)} ${round(cy)} L ${round(cx - r * 0.3)} ${round(cy + r * 0.42)} Z" fill="#b197fc"/>`,
      `<text x="${round(cx)}" y="${round(cy + r + 18)}" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" letter-spacing="0.6" fill="#8a9ab0">${escapeXml(mime || "VIDEO")}</text>`,
    );
    if (filename)
      parts.push(placeholderLabel(filename.slice(0, 48), innerX, innerY + innerH - 4, "#9aa6b8"));
    else if (caption)
      parts.push(placeholderLabel(caption.slice(0, 48), innerX, innerY + innerH - 4, "#9aa6b8"));
    return parts.join("");
  }
  if (card.kind === "voice") {
    const bars = 28;
    const barGap = 3;
    const available = Math.max(40, innerW - 8);
    const barWidth = Math.max(2, (available - barGap * (bars - 1)) / bars);
    const baseY = innerY + Math.min(innerH * 0.55, 64);
    for (let index = 0; index < bars; index += 1) {
      const amplitude = 6 + Math.abs(Math.sin((index + 1) * 1.7)) * 22;
      parts.push(
        `<rect x="${round(innerX + 4 + index * (barWidth + barGap))}" y="${round(baseY - amplitude / 2)}" width="${round(barWidth)}" height="${round(amplitude)}" rx="${round(Math.min(2, barWidth / 2))}" fill="#b197fc" opacity="${index % 3 === 0 ? 0.55 : 0.9}"/>`,
      );
    }
    const duration =
      typeof asset?.durationMs === "number" && Number.isFinite(asset.durationMs)
        ? `${(asset.durationMs / 1000).toFixed(1)}s`
        : "";
    parts.push(
      `<text x="${round(innerX)}" y="${round(baseY + 34)}" font-family="sans-serif" font-size="10" font-weight="700" letter-spacing="0.6" fill="#8a9ab0">${escapeXml(`VOICE${duration ? ` · ${duration}` : ""}`)}</text>`,
    );
    const captionLine = caption || filename;
    if (captionLine) {
      parts.push(
        placeholderLabel(captionLine.slice(0, 56), innerX, innerY + innerH - 4, "#9aa6b8"),
      );
    }
    return parts.join("");
  }
  if (card.kind === "sticker") {
    parts.push(
      `<circle cx="${round(innerX + 22)}" cy="${round(innerY + 14)}" r="9" fill="#2a3648" stroke="#f0c56b" stroke-width="1.5"/>`,
      `<text x="${round(innerX + 40)}" y="${round(innerY + 18)}" font-family="sans-serif" font-size="11" font-weight="700" fill="#cfd8e6">STICKER</text>`,
    );
    const label = caption || filename;
    if (label) parts.push(placeholderLabel(label.slice(0, 40), innerX, innerY + 46, "#9aa6b8"));
    return parts.join("");
  }
  // file/pdf and any other media fallback
  const isPdf = mime === "application/pdf" || card.kind === "file/pdf";
  const badge = isPdf ? "PDF" : "FILE";
  const badgeW = 48;
  parts.push(
    `<rect x="${round(innerX)}" y="${round(innerY)}" width="${badgeW}" height="22" rx="5" fill="#2a3648"/>`,
    `<text x="${round(innerX + badgeW / 2)}" y="${round(innerY + 15)}" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" fill="#cfd8e6">${badge}</text>`,
  );
  const displayName = filename || card.body?.filename || "File";
  parts.push(
    `<text x="${round(innerX + badgeW + 10)}" y="${round(innerY + 15)}" font-family="sans-serif" font-size="12" font-weight="600" fill="#eef2f8">${escapeXml(displayName.slice(0, 36))}</text>`,
  );
  if (caption) {
    parts.push(placeholderLabel(caption.slice(0, 60), innerX, innerY + 48, "#9aa6b8"));
  }
  if (mime) {
    parts.push(
      `<text x="${round(innerX)}" y="${round(innerY + (caption ? 68 : 46))}" font-family="sans-serif" font-size="10" fill="#8a9ab0">${escapeXml(mime)}</text>`,
    );
  }
  return parts.join("");
}

function sourceBlock(
  text: string,
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number,
): string {
  const maxChars = Math.max(8, Math.floor(innerW / 6.3));
  const lineHeight = 14;
  const maxLines = Math.max(1, Math.floor(innerH / lineHeight));
  const lines: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (lines.length >= maxLines) break;
    for (let index = 0; index < rawLine.length; index += maxChars) {
      lines.push(rawLine.slice(index, index + maxChars));
      if (lines.length >= maxLines) break;
    }
    if (rawLine.length === 0) lines.push("");
  }
  return lines
    .map(
      (line, index) =>
        `<text x="${round(innerX)}" y="${round(innerY + 11 + index * lineHeight)}" font-family="${MONO_FONT}" font-size="10" fill="#cfd8e6">${escapeXml(line)}</text>`,
    )
    .join("");
}

function cardMarkup(
  card: CardDto,
  x: number,
  y: number,
  w: number,
  h: number,
  images: GifImages,
  assets: ReadonlyMap<string, RenderAsset>,
  diagrams: ReadonlyMap<string, RenderDiagramRef>,
  boardTitles: ReadonlyMap<string, string> | undefined,
  prefix: string,
): string {
  const isFrame = card.kind === "frame";
  const kindColor = KIND_COLORS[card.kind] ?? "#9fb3c8";
  const parts: string[] = [];
  const accentKey = typeof card.style?.accent === "string" ? card.style.accent : "";
  const accentColor = CARD_ACCENTS[accentKey];
  if (isFrame) {
    parts.push(
      `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" rx="14" fill="#141a24" fill-opacity="0.55" stroke="${accentColor ?? "#3a465a"}" stroke-width="1.5" stroke-dasharray="8 6"/>`,
      `<text x="${round(x + 16)}" y="${round(y + 24)}" font-family="sans-serif" font-size="13" font-weight="700" fill="#cfd8e6">${escapeXml(bodyText(card) || "Frame")}</text>`,
    );
    return parts.join("");
  }
  parts.push(
    `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" rx="12" fill="#1b2330" stroke="${accentColor ?? "#2a3648"}" stroke-width="1.5"/>`,
    `<circle cx="${round(x + 16)}" cy="${round(y + 16)}" r="4" fill="${kindColor}"/>`,
    `<text x="${round(x + 26)}" y="${round(y + 20)}" font-family="sans-serif" font-size="10" font-weight="700" letter-spacing="0.6" fill="#8a9ab0">${escapeXml(card.kind.toUpperCase())}</text>`,
  );
  if (card.status) {
    parts.push(
      `<text x="${round(x + w - 12)}" y="${round(y + 20)}" text-anchor="end" font-family="sans-serif" font-size="10" font-weight="600" fill="#9aa6b8">${escapeXml(card.status)}</text>`,
    );
  }
  const innerX = x + 12;
  const innerY = y + 30;
  const innerW = Math.max(10, w - 24);
  const innerH = Math.max(10, h - 42);
  const diagram = card.kind === "diagram" ? diagrams.get(card.id) : undefined;
  if (diagram) {
    if (diagram.graph.nodes.length > 0) {
      const size = diagramRenderSize(diagram.graph);
      const body = diagramSvgBody(
        diagram.graph,
        images,
        size.width,
        size.height,
        `${prefix}-d-${card.id}`,
        { theme: diagram.theme, icons: diagram.icons },
      );
      parts.push(
        `<svg x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" viewBox="0 0 ${size.width} ${size.height}" preserveAspectRatio="xMidYMid meet">${body}</svg>`,
      );
    } else {
      const source = diagram.source ?? "";
      if (source.trim().length > 0) {
        parts.push(
          `<text x="${round(innerX)}" y="${round(innerY + 10)}" font-family="sans-serif" font-size="10" font-weight="700" letter-spacing="0.6" fill="#8a9ab0">${escapeXml((diagram.diagramType ?? "mermaid").toUpperCase())} · MERMAID SOURCE</text>`,
          sourceBlock(source, innerX, innerY + 18, innerW, Math.max(10, innerH - 18)),
        );
      } else {
        parts.push(placeholderLabel("Empty diagram", innerX, innerY + 18, "#8a9ab0"));
      }
    }
    return parts.join("");
  }
  const assetId = bodyAssetId(card);
  const asset = assetId ? assets.get(assetId) : undefined;
  if ((card.kind === "gif" || card.kind === "image" || card.kind === "sticker") && assetId) {
    if (asset) {
      let uri: string | null = null;
      if (
        asset.mime === "image/gif" ||
        ((card.kind === "gif" || card.kind === "sticker") && asset.mime.startsWith("image/"))
      ) {
        const frame = gifFirstFramePng(asset.bytes);
        if (frame) uri = svgDataUriForFrame(frame.png);
      } else if (asset.mime.startsWith("image/")) {
        const safeMime = /^image\/[a-z0-9.+-]+$/.test(asset.mime) ? asset.mime : "image/png";
        uri = `data:${safeMime};base64,${Buffer.from(asset.bytes).toString("base64")}`;
      }
      if (uri) {
        const clipId = `${prefix}-media-${card.id}`;
        parts.push(
          `<defs><clipPath id="${clipId}"><rect x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" rx="8"/></clipPath></defs>`,
          `<g clip-path="url(#${clipId})"><rect x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" fill="#0e0e12"/><image href="${escapeXml(uri)}" x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" preserveAspectRatio="xMidYMid meet"/></g>`,
        );
        const caption = bodyText(card) || asset.filename || "";
        if (caption) {
          parts.push(
            `<text x="${round(innerX)}" y="${round(y + h - 6)}" font-family="sans-serif" font-size="10" fill="#9aa6b8">${escapeXml(caption.slice(0, 60))}</text>`,
          );
        }
        return parts.join("");
      }
    }
    parts.push(mediaPlaceholder(card, innerX, innerY, innerW, innerH, asset));
    return parts.join("");
  }
  if (card.kind === "video" || card.kind === "voice" || card.kind === "file/pdf") {
    parts.push(mediaPlaceholder(card, innerX, innerY, innerW, innerH, asset));
    return parts.join("");
  }
  if (card.kind === "chart") {
    parts.push(chartMarkup(card, innerX, innerY, innerW, innerH));
    return parts.join("");
  }
  const title = bodyText(card);
  if (card.kind === "heading") {
    const lines = wrapText(title, Math.max(6, Math.floor(innerW / 12)), 2);
    parts.push(
      `<text x="${round(innerX)}" y="${round(innerY + 22)}" font-family="sans-serif" font-size="20" font-weight="700" fill="#eef2f8">${escapeXml(lines[0] ?? title.slice(0, 40))}</text>`,
    );
    if (lines[1]) {
      parts.push(
        `<text x="${round(innerX)}" y="${round(innerY + 46)}" font-family="sans-serif" font-size="20" font-weight="700" fill="#eef2f8">${escapeXml(lines[1])}</text>`,
      );
    }
    return parts.join("");
  }
  if (card.kind === "code") {
    parts.push(
      `<rect x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" rx="6" fill="#121821"/>`,
      sourceBlock(
        title,
        innerX + 8,
        innerY + 4,
        Math.max(10, innerW - 16),
        Math.max(10, innerH - 8),
      ),
    );
    return parts.join("");
  }
  if (card.kind === "table") {
    const table = tableMarkup(title, innerX, innerY, innerW, innerH);
    if (table) {
      parts.push(table);
      return parts.join("");
    }
  }
  if (card.kind === "portal") {
    const target = card.body?.target_board_id;
    const targetTitle = target ? boardTitles?.get(target) : undefined;
    const lines = title
      ? wrapText(
          title,
          Math.max(6, Math.floor(innerW / 7.2)),
          Math.max(1, Math.floor(innerH / 18) - 1),
        )
      : [];
    lines.forEach((line, index) => {
      parts.push(
        `<text x="${round(innerX)}" y="${round(innerY + 14 + index * 17)}" font-family="sans-serif" font-size="13" fill="#eef2f8">${escapeXml(line)}</text>`,
      );
    });
    const linkY = lines.length > 0 ? innerY + 14 + lines.length * 17 + 4 : innerY + 16;
    parts.push(
      `<text x="${round(innerX)}" y="${round(linkY)}" font-family="sans-serif" font-size="12" fill="#f0c56b">${escapeXml(targetTitle ? `Open board → ${targetTitle}` : "Open board →")}</text>`,
    );
    return parts.join("");
  }
  if (card.kind === "device") {
    const frame =
      card.body?.frame === "tablet" || card.body?.frame === "desktop" ? card.body.frame : "phone";
    const bezel = frame === "desktop" ? 6 : 8;
    const screenX = innerX + bezel;
    const screenY = innerY + bezel + (frame === "phone" ? 10 : 0);
    const screenW = Math.max(12, innerW - bezel * 2);
    const screenH = Math.max(12, innerH - bezel * 2 - (frame === "phone" ? 10 : 0));
    parts.push(
      `<g data-device-frame="${frame}">`,
      `<rect x="${round(innerX)}" y="${round(innerY)}" width="${round(innerW)}" height="${round(innerH)}" rx="${frame === "phone" ? 18 : frame === "tablet" ? 12 : 6}" fill="#0b0b10" stroke="#4b5568" stroke-width="2"/>`,
    );
    if (frame === "phone") {
      parts.push(
        `<rect x="${round(innerX + innerW / 2 - 16)}" y="${round(innerY + 4)}" width="32" height="4" rx="2" fill="#4b5568"/>`,
      );
    } else if (frame === "desktop") {
      parts.push(
        `<circle cx="${round(innerX + 12)}" cy="${round(innerY + 8)}" r="2" fill="#6fc7e8"/>`,
        `<circle cx="${round(innerX + 20)}" cy="${round(innerY + 8)}" r="2" fill="#4b5568"/>`,
        `<circle cx="${round(innerX + 28)}" cy="${round(innerY + 8)}" r="2" fill="#4b5568"/>`,
      );
    }
    parts.push(
      `<rect x="${round(screenX)}" y="${round(screenY)}" width="${round(screenW)}" height="${round(screenH)}" rx="${frame === "phone" ? 12 : 4}" fill="#141a24" stroke="#2a3648" stroke-width="1"/>`,
    );
    const deviceLines = title
      ? wrapText(
          title,
          Math.max(6, Math.floor((screenW - 12) / 7.2)),
          Math.max(1, Math.floor((screenH - 8) / 17)),
        )
      : [];
    deviceLines.forEach((line, index) => {
      parts.push(
        `<text x="${round(screenX + 6)}" y="${round(screenY + 18 + index * 17)}" font-family="sans-serif" font-size="12" fill="#eef2f8">${escapeXml(line)}</text>`,
      );
    });
    parts.push("</g>");
    return parts.join("");
  }
  const lines = title
    ? wrapText(title, Math.max(6, Math.floor(innerW / 7.2)), Math.max(1, Math.floor(innerH / 17)))
    : [];
  if (lines.length > 0) {
    const fontSize = card.kind === "sticky" ? 14 : 13;
    lines.forEach((line, index) => {
      parts.push(
        `<text x="${round(innerX)}" y="${round(innerY + 14 + index * 17)}" font-family="sans-serif" font-size="${fontSize}" fill="#eef2f8">${escapeXml(line)}</text>`,
      );
    });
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

function gifBytesFor(assets: ReadonlyMap<string, RenderAsset>): Map<string, Uint8Array> {
  const bytesMap = new Map<string, Uint8Array>();
  for (const [assetId, asset] of assets) {
    if (asset.mime === "image/gif") bytesMap.set(assetId, asset.bytes);
  }
  return bytesMap;
}

interface BoardScene {
  width: number;
  height: number;
  body: string;
  decorations: RenderedBoardDecoration[];
}

function buildBoardScene(input: BoardRenderInput, prefix: string): BoardScene {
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

  const images = prepareGifFirstFrames(gifBytesFor(assets));

  const parts: string[] = [];
  parts.push(
    `<defs><marker id="${prefix}-arrow-end" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#5b6b82"/></marker><marker id="${prefix}-arrow-start" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 10 0 L 0 5 L 10 10 z" fill="#5b6b82"/></marker></defs>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${input.background ?? RENDER_BACKGROUND}"/>`,
  );

  const frames = shiftedCards.filter((card) => card.kind === "frame");
  const others = shiftedCards
    .filter((card) => card.kind !== "frame")
    .sort((left, right) => left.z - right.z || left.id.localeCompare(right.id));
  const cardGroup = (card: CardDto, markup: string): string => {
    const rotation =
      card.rot !== 0
        ? ` transform="rotate(${round(card.rot)} ${round(card.x + card.w / 2)} ${round(card.y + card.h / 2)})"`
        : "";
    return `<g data-card-id="${escapeXml(card.id)}" data-card-kind="${escapeXml(card.kind)}"${rotation}>${markup}</g>`;
  };
  for (const card of frames) {
    const markup = cardMarkup(
      card,
      card.x,
      card.y,
      card.w,
      card.h,
      images,
      assets,
      diagrams,
      input.boardTitles,
      prefix,
    );
    parts.push(
      `<g data-card-id="${escapeXml(card.id)}" data-card-kind="frame" data-frame-id="${escapeXml(card.id)}">${markup}</g>`,
    );
  }

  const shiftedById = new Map(shiftedCards.map((card) => [card.id, card]));
  for (const edge of input.edges ?? []) {
    const from = shiftedById.get(edge.from_id);
    const to = shiftedById.get(edge.to_id);
    if (!from || !to) continue;
    const x1 = from.x + from.w / 2;
    const y1 = from.y + from.h / 2;
    const x2 = to.x + to.w / 2;
    const y2 = to.y + to.h / 2;
    const arrow = edge.style?.arrow ?? "forward";
    const markerEnd =
      arrow === "forward" || arrow === "both" ? ` marker-end="url(#${prefix}-arrow-end)"` : "";
    const markerStart =
      arrow === "back" || arrow === "both" ? ` marker-start="url(#${prefix}-arrow-start)"` : "";
    const dash = edge.style?.line === "dashed" ? ' stroke-dasharray="7 6"' : "";
    parts.push(
      `<g data-edge-id="${escapeXml(edge.from_id)}-${escapeXml(edge.to_id)}"><line x1="${round(x1)}" y1="${round(y1)}" x2="${round(x2)}" y2="${round(y2)}" stroke="#5b6b82" stroke-width="2"${dash}${markerStart}${markerEnd}/>`,
    );
    if (edge.label) {
      const labelX = (x1 + x2) / 2;
      const labelY = (y1 + y2) / 2;
      const labelW = edge.label.length * 6.4 + 12;
      parts.push(
        `<rect x="${round(labelX - labelW / 2)}" y="${round(labelY - 19)}" width="${round(labelW)}" height="16" rx="4" fill="#0e0e12" opacity="0.9"/><text x="${round(labelX)}" y="${round(labelY - 7)}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#cfd8e6">${escapeXml(edge.label)}</text>`,
      );
    }
    parts.push(`</g>`);
  }

  for (const card of others) {
    const markup = cardMarkup(
      card,
      card.x,
      card.y,
      card.w,
      card.h,
      images,
      assets,
      diagrams,
      input.boardTitles,
      prefix,
    );
    parts.push(cardGroup(card, markup));
  }

  return {
    width,
    height,
    body: parts.join(""),
    decorations: collectBoardDecorations(diagrams),
  };
}

/** Render a Board's cards, Frames, edges and embedded diagrams to one static SVG. */
export function renderBoardSvg(input: BoardRenderInput): BoardSvgResult {
  const scene = buildBoardScene(input, "board");
  return {
    svg: svgDocument(scene.width, scene.height, scene.body),
    width: scene.width,
    height: scene.height,
    decorations: scene.decorations,
  };
}

/**
 * Render a whole Garden as one stacked SVG: every Board gets a title band followed
 * by its static Board scene. GIF Decorations show only their first frame.
 */
export function renderGardenSvg(input: GardenRenderInput): BoardSvgResult {
  const gap = GARDEN_BOARD_GAP;
  const padding = CARD_PADDING;
  const scenes = input.boards.map((board, index) => ({
    board,
    scene: buildBoardScene(
      {
        cards: board.cards,
        edges: board.edges,
        diagrams: board.diagrams,
        assets: board.assets,
        background: input.background,
        boardTitles: board.boardTitles,
      },
      `g${index}`,
    ),
  }));
  const contentWidth = Math.max(480, ...scenes.map((item) => item.scene.width));
  let height = padding * 2;
  for (const item of scenes) height += GARDEN_HEADER_HEIGHT + item.scene.height + gap;
  if (scenes.length === 0) height = Math.max(200, padding * 2 + 80);
  const width = contentWidth + padding * 2;
  const parts: string[] = [
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${input.background ?? RENDER_BACKGROUND}"/>`,
  ];
  if (scenes.length === 0) {
    parts.push(
      `<text x="${padding}" y="${padding + 32}" font-family="sans-serif" font-size="18" font-weight="700" fill="#9aa6b8">No boards</text>`,
    );
  }
  let cursorY = padding;
  for (const [index, item] of scenes.entries()) {
    const { board, scene } = item;
    const heading = board.space ? `${board.space.toUpperCase()} / ${board.title}` : board.title;
    parts.push(
      `<text data-board-id="${escapeXml(`board-${index}`)}" x="${padding}" y="${cursorY + 26}" font-family="sans-serif" font-size="20" font-weight="700" fill="#eef2f8">${escapeXml(heading)}</text>`,
      `<line x1="${padding}" x2="${width - padding}" y1="${cursorY + GARDEN_HEADER_HEIGHT - 10}" y2="${cursorY + GARDEN_HEADER_HEIGHT - 10}" stroke="#2a3648" stroke-width="1"/>`,
    );
    cursorY += GARDEN_HEADER_HEIGHT;
    parts.push(
      `<svg x="${padding}" y="${cursorY}" width="${scene.width}" height="${scene.height}" viewBox="0 0 ${scene.width} ${scene.height}">${scene.body}</svg>`,
    );
    cursorY += scene.height + gap;
  }
  const decorations = scenes.flatMap((item) => item.scene.decorations);
  return { svg: svgDocument(width, height, parts.join("")), width, height, decorations };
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
  const images = prepareGifFirstFrames(gifBytesFor(input.assets));
  const body = cardMarkup(
    input.card,
    CARD_BORDER_PAD,
    CARD_BORDER_PAD,
    input.card.w,
    input.card.h,
    images,
    input.assets,
    diagrams,
    undefined,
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
  input: BoardRenderInput & { scale?: number },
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

/** Render a whole Garden as one stacked PNG (GIF Decorations show only their first frame). */
export async function renderGardenPng(
  input: GardenRenderInput & { scale?: number },
): Promise<BoardPngResult> {
  const { svg, width, height, decorations } = renderGardenSvg(input);
  const scale = clampRenderScale(width, height, input.scale ?? 1.5);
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
