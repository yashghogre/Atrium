import type { DiagramTheme, DiagramThemePreset } from "./api";

export interface DiagramPalette {
  nodeFill: string;
  nodeStroke: string;
  text: string;
  edge: string;
  edgeLabelBg: string;
  edgeLabelText: string;
  groupFill: string;
  groupStroke: string;
  groupText: string;
  legendFill: string;
  legendStroke: string;
  legendText: string;
  noteFill: string;
  noteStroke: string;
  noteText: string;
  iconTile: string;
  canvas: string;
}

export const STYLE_TOKENS = ["teal", "blue", "violet", "amber", "rose", "slate"] as const;
export type StyleToken = (typeof STYLE_TOKENS)[number];

export const STYLE_TOKEN_COLORS: Record<string, string> = {
  teal: "#2dd4bf",
  blue: "#60a5fa",
  violet: "#a78bfa",
  amber: "#fbbf24",
  rose: "#fb7185",
  slate: "#94a3b8",
  green: "#4ade80",
  pink: "#f472b6",
  purple: "#c084fc",
  red: "#f87171",
};

const DEFAULT_PALETTE: DiagramPalette = {
  nodeFill: "#1b2330",
  nodeStroke: "#5b6b82",
  text: "#eef2f8",
  edge: "#9fb3c8",
  edgeLabelBg: "#101016",
  edgeLabelText: "#d6d6e2",
  groupFill: "rgba(91, 107, 130, 0.12)",
  groupStroke: "#3a4a61",
  groupText: "#cfd8e6",
  legendFill: "#141b25",
  legendStroke: "#3a4a61",
  legendText: "#dbe4f0",
  noteFill: "#1e1b12",
  noteStroke: "#6b5a2a",
  noteText: "#f3e7c4",
  iconTile: "#0f172a",
  canvas: "transparent",
};

const PASTEL_PALETTE: DiagramPalette = {
  nodeFill: "#fce7f3",
  nodeStroke: "#db2777",
  text: "#500724",
  edge: "#a855f7",
  edgeLabelBg: "#fdf2f8",
  edgeLabelText: "#701a75",
  groupFill: "rgba(244, 114, 182, 0.16)",
  groupStroke: "#f472b6",
  groupText: "#831843",
  legendFill: "#fdf2f8",
  legendStroke: "#f9a8d4",
  legendText: "#831843",
  noteFill: "#fff7ed",
  noteStroke: "#fdba74",
  noteText: "#7c2d12",
  iconTile: "#ffffff",
  canvas: "#fdf2f8",
};

const BOLD_PALETTE: DiagramPalette = {
  nodeFill: "#1d4ed8",
  nodeStroke: "#bfdbfe",
  text: "#ffffff",
  edge: "#93c5fd",
  edgeLabelBg: "#0b1220",
  edgeLabelText: "#e0f2fe",
  groupFill: "rgba(59, 130, 246, 0.22)",
  groupStroke: "#60a5fa",
  groupText: "#dbeafe",
  legendFill: "#172554",
  legendStroke: "#60a5fa",
  legendText: "#dbeafe",
  noteFill: "#3b2f0b",
  noteStroke: "#facc15",
  noteText: "#fef9c3",
  iconTile: "#1e3a8a",
  canvas: "#0b1220",
};

const OUTLINE_PALETTE: DiagramPalette = {
  nodeFill: "#0e131a",
  nodeStroke: "#e2e8f0",
  text: "#f8fafc",
  edge: "#e2e8f0",
  edgeLabelBg: "#0e131a",
  edgeLabelText: "#f8fafc",
  groupFill: "rgba(226, 232, 240, 0.04)",
  groupStroke: "#94a3b8",
  groupText: "#e2e8f0",
  legendFill: "#0e131a",
  legendStroke: "#94a3b8",
  legendText: "#f8fafc",
  noteFill: "#0e131a",
  noteStroke: "#94a3b8",
  noteText: "#f8fafc",
  iconTile: "#0b1220",
  canvas: "#0b0f14",
};

export function paletteFor(theme: DiagramTheme | undefined): DiagramPalette {
  const preset: DiagramThemePreset | undefined = theme?.preset;
  if (preset === "pastel") return PASTEL_PALETTE;
  if (preset === "bold") return BOLD_PALETTE;
  if (preset === "outline") return OUTLINE_PALETTE;
  return DEFAULT_PALETTE;
}

export function styleColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return STYLE_TOKEN_COLORS[trimmed] ?? trimmed;
}

export function fontFamilyFor(theme: DiagramTheme | undefined): string {
  if (theme?.typeface === "rough") {
    return '"Comic Sans MS", "Chalkboard SE", "Marker Felt", cursive';
  }
  if (theme?.typeface === "mono") {
    return '"SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace';
  }
  return "inherit";
}

export function isRough(theme: DiagramTheme | undefined): boolean {
  return theme?.typeface === "rough";
}

export interface ParsedViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function parseViewBox(raw: string | undefined): ParsedViewBox {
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

export function wrapDiagramText(text: string, maxChars: number, maxLines: number): string[] {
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
      for (let index = 0; index < word.length; index += limit)
        pieces.push(word.slice(index, index + limit));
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
