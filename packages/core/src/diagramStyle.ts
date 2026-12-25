/** Shared diagram style vocabulary: color presets, typeface moods and named style tokens. */

export const THEME_PRESETS = ["pastel", "bold", "outline"] as const;
export type ThemePreset = (typeof THEME_PRESETS)[number];

export const THEME_TYPEFACES = ["rough", "clean", "mono"] as const;
export type ThemeTypeface = (typeof THEME_TYPEFACES)[number];

export interface DiagramTheme {
  preset?: ThemePreset;
  typeface?: ThemeTypeface;
}

export const THEME_PRESET_COLORS: Record<
  ThemePreset,
  { fill: string; stroke: string; color: string }
> = {
  pastel: { fill: "#fce7f3", stroke: "#db2777", color: "#500724" },
  bold: { fill: "#bfdbfe", stroke: "#1d4ed8", color: "#0b1f3a" },
  outline: { fill: "#ffffff", stroke: "#0f172a", color: "#0f172a" },
};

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

/** Resolve a named style token or raw CSS color for SVG and Mermaid export. */
export function styleColorValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return STYLE_TOKEN_COLORS[trimmed] ?? trimmed;
}

export function themePresetColors(preset: ThemePreset): {
  fill: string;
  stroke: string;
  color: string;
} {
  return THEME_PRESET_COLORS[preset];
}

/** Full colour palette for one diagram theme; mirrors the canvas editor palettes. */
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

export function diagramPaletteFor(theme: DiagramTheme | undefined): DiagramPalette {
  if (theme?.preset === "pastel") return PASTEL_PALETTE;
  if (theme?.preset === "bold") return BOLD_PALETTE;
  if (theme?.preset === "outline") return OUTLINE_PALETTE;
  return DEFAULT_PALETTE;
}

/** Font stack used by static diagram renders for each typeface mood. */
export function diagramFontFamily(theme: DiagramTheme | undefined): string {
  if (theme?.typeface === "rough") {
    return '"Comic Sans MS", "Chalkboard SE", "Marker Felt", cursive';
  }
  if (theme?.typeface === "mono") {
    return '"SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace';
  }
  return "sans-serif";
}

/** Legend swatch order shared by the editor and static renders. */
export const LEGEND_SWATCH_TOKENS = ["teal", "blue", "violet", "amber", "rose", "slate"] as const;
