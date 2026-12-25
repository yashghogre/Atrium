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
