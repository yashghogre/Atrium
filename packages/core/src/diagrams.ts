import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { isAssetId, readAssetBytes, readAssetMeta } from "./assets";
import { boardExists, CARD_DIMENSIONS, type CardDto, CardError, getCard } from "./cards";
import {
  type DiagramTheme,
  THEME_PRESETS,
  THEME_TYPEFACES,
  type ThemePreset,
  type ThemeTypeface,
} from "./diagramStyle";
import { layoutDiagramGraph, LAYOUT_ALGORITHMS } from "./diagramLayout";
import type { EdgeArrow, EdgeLine } from "./edges";
import { assertGardenWritable } from "./gardenSettings";
import {
  decodeGifFirstFrame,
  gifDimensionsAllowed,
  MAX_GIF_HEIGHT,
  MAX_GIF_PIXELS,
  MAX_GIF_WIDTH,
  parseGifDimensions,
} from "./gifDecoder";
import {
  type Actor,
  type ChangeEventData,
  type ChangeRecord,
  entityItem,
  eventForChange,
  PERSON_ACTOR,
  recordChange,
  type RowSnapshot,
  snapshotCard,
  snapshotDiagram,
  updatedByFor,
} from "./history";
import { resolveIconReference } from "./icons";
import { generateMermaid } from "./mermaid";

export const NATIVE_DIAGRAM_TYPES = ["flowchart", "architecture", "freeform"] as const;
export type NativeDiagramType = (typeof NATIVE_DIAGRAM_TYPES)[number];
/** Mermaid import/render-only types: no native graph editing, source persisted as Mermaid. */
export const READ_ONLY_DIAGRAM_TYPES = ["sequence", "er", "bpmn", "class"] as const;
export type ReadOnlyDiagramType = (typeof READ_ONLY_DIAGRAM_TYPES)[number];
export type DiagramType = NativeDiagramType | ReadOnlyDiagramType;

export const NODE_SHAPES = ["box", "diamond", "pill", "cylinder", "document", "cloud"] as const;
export type NodeShape = (typeof NODE_SHAPES)[number];

/** Node kinds: basic shapes, icon tiles, nested group containers, legends and diagram notes. */
export const NODE_KINDS = ["shape", "icon", "group", "legend", "note"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

/** Edges may only connect shapes and icon nodes; groups, legends and notes are not connectable. */
export const CONNECTABLE_NODE_KINDS = ["shape", "icon"] as const;

export { THEME_PRESETS, THEME_TYPEFACES };
export type { DiagramTheme, ThemePreset, ThemeTypeface } from "./diagramStyle";
export { styleColorValue, themePresetColors } from "./diagramStyle";

export const EDGE_STYLES = ["solid", "dashed"] as const;
export const EDGE_ARROWS = ["forward", "back", "both", "none"] as const;
export const EDGE_ROUTINGS = ["elbow", "straight", "arc"] as const;
export type EdgeRouting = (typeof EDGE_ROUTINGS)[number];

/** Node GIF Decorations render as a small tile or as the node background behind the label. */
export const NODE_GIF_PLACEMENTS = ["tile", "background"] as const;
export type NodeGifPlacement = (typeof NODE_GIF_PLACEMENTS)[number];
export const DEFAULT_NODE_GIF_PLACEMENT: NodeGifPlacement = "tile";

/** Edge GIF Decorations render as a sticker at the midpoint or near the arrow head. */
export const EDGE_GIF_PLACEMENTS = ["midpoint", "head"] as const;
export type EdgeGifPlacement = (typeof EDGE_GIF_PLACEMENTS)[number];
export const DEFAULT_EDGE_GIF_PLACEMENT: EdgeGifPlacement = "midpoint";

/** Largest GIF Asset allowed as a diagram Decoration. */
export const MAX_DECORATION_GIF_BYTES = 2 * 1024 * 1024;

export interface DiagramNode {
  id: string;
  kind: NodeKind;
  label: string;
  /** Shape for `shape` nodes. */
  shape?: NodeShape;
  /** Iconify name or `custom:<id>` for `icon` nodes. */
  icon?: string;
  /** Annotation content for `note` nodes (and optional body for legends). */
  text?: string;
  /** Legend entries for `legend` nodes. */
  items?: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  /** Parent group id; groups may nest. */
  parentId?: string;
  style?: Record<string, unknown>;
  gifAssetId?: string;
  gifPlacement?: NodeGifPlacement;
}

export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  style: EdgeLine;
  arrow: EdgeArrow;
  routing: EdgeRouting;
  /** Per-edge visual style override (color, width, ...); the `style` line stays solid/dashed. */
  override?: Record<string, unknown>;
  gifAssetId?: string;
  gifPlacement?: EdgeGifPlacement;
}

export interface DiagramGraph {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export interface DiagramDto {
  id: string;
  card_id: string;
  board_id: string;
  diagram_type: DiagramType;
  title: string;
  rev: number;
  /** True for Mermaid import/render-only types (sequence, er, bpmn, class). */
  read_only: boolean;
  graph: DiagramGraph;
  mermaid: string;
  source_text: string;
  source_lang: string;
  source_hash: string;
  theme: DiagramTheme;
  layout: { mode: "manual" };
}

export interface DiagramRow {
  id: string;
  node_id: string;
  diagram_type: string;
  source_lang: string;
  source_text: string;
  source_hash: string;
  graph_json: string;
  theme_json: string;
  rev: number;
}

const DIAGRAM_COLUMNS =
  "id, node_id, diagram_type, source_lang, source_text, source_hash, graph_json, theme_json, rev";

/** Default node sizes in logical diagram pixels. */
export const NODE_DEFAULTS: Record<NodeShape, { w: number; h: number }> = {
  box: { w: 140, h: 52 },
  diamond: { w: 150, h: 84 },
  pill: { w: 128, h: 46 },
  cylinder: { w: 132, h: 68 },
  document: { w: 140, h: 64 },
  cloud: { w: 156, h: 76 },
};

export const NODE_KIND_DEFAULTS: Record<Exclude<NodeKind, "shape">, { w: number; h: number }> = {
  icon: { w: 124, h: 104 },
  group: { w: 360, h: 240 },
  legend: { w: 220, h: 132 },
  note: { w: 220, h: 108 },
};

const DIAGRAM_CARD_DEFAULT_TITLE = "Untitled diagram";

export const ELEMENT_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export function isNodeKind(value: string): value is NodeKind {
  return (NODE_KINDS as readonly string[]).includes(value);
}

export function isNodeShape(value: string): value is NodeShape {
  return (NODE_SHAPES as readonly string[]).includes(value);
}

export function isNativeDiagramType(value: string): value is NativeDiagramType {
  return (NATIVE_DIAGRAM_TYPES as readonly string[]).includes(value);
}

function isThemePreset(value: unknown): value is ThemePreset {
  return typeof value === "string" && (THEME_PRESETS as readonly string[]).includes(value);
}

function isThemeTypeface(value: unknown): value is ThemeTypeface {
  return typeof value === "string" && (THEME_TYPEFACES as readonly string[]).includes(value);
}

function hashSource(source: string): string {
  return createHash("sha256").update(source).digest("hex");
}

function parseJsonObject(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Stored JSON that cannot be parsed falls back to an empty object.
  }
  return {};
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function storedShape(value: unknown): NodeShape {
  if (typeof value === "string" && isNodeShape(value)) {
    return value;
  }
  return "box";
}

function storedNodeGifPlacement(value: unknown): NodeGifPlacement {
  if (typeof value === "string" && (NODE_GIF_PLACEMENTS as readonly string[]).includes(value)) {
    return value as NodeGifPlacement;
  }
  return DEFAULT_NODE_GIF_PLACEMENT;
}

function storedEdgeGifPlacement(value: unknown): EdgeGifPlacement {
  if (typeof value === "string" && (EDGE_GIF_PLACEMENTS as readonly string[]).includes(value)) {
    return value as EdgeGifPlacement;
  }
  return DEFAULT_EDGE_GIF_PLACEMENT;
}

export function parseThemeObject(raw: Record<string, unknown>): DiagramTheme {
  const theme: DiagramTheme = {};
  if (isThemePreset(raw.preset)) theme.preset = raw.preset;
  if (isThemeTypeface(raw.typeface)) theme.typeface = raw.typeface;
  return theme;
}

export function parseStoredTheme(json: string): DiagramTheme {
  return parseThemeObject(parseJsonObject(json));
}

function defaultsForNode(kind: NodeKind, shape: NodeShape | undefined): { w: number; h: number } {
  if (kind === "shape") return NODE_DEFAULTS[shape ?? "box"];
  return NODE_KIND_DEFAULTS[kind];
}

function readStoredItems(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string");
  return items.length > 0 ? items : undefined;
}

/**
 * Read a stored graph defensively. Older or seeded rows may use `kind` for the
 * shape and omit edge defaults; reads normalize them without writing back.
 */
export function parseStoredGraph(json: string): DiagramGraph {
  const raw = parseJsonObject(json);
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  const nodes: DiagramNode[] = [];
  for (const item of rawNodes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const node = item as Record<string, unknown>;
    if (typeof node.id !== "string" || node.id.length === 0) continue;
    let kind: NodeKind = "shape";
    let shape: NodeShape | undefined;
    if (typeof node.kind === "string" && isNodeKind(node.kind)) {
      kind = node.kind;
      shape = kind === "shape" ? storedShape(node.shape) : undefined;
    } else if (typeof node.kind === "string" && isNodeShape(node.kind)) {
      shape = node.kind;
    } else if (typeof node.shape === "string" && isNodeShape(node.shape)) {
      shape = node.shape;
    } else if (typeof node.icon === "string") {
      kind = "icon";
    } else {
      shape = storedShape(node.shape ?? node.kind);
    }
    const defaults = defaultsForNode(kind, shape);
    const normalized: DiagramNode = {
      id: node.id,
      kind,
      label: typeof node.label === "string" ? node.label : "",
      x: isFiniteNumber(node.x) ? node.x : 0,
      y: isFiniteNumber(node.y) ? node.y : 0,
      w: isFiniteNumber(node.w) && node.w > 0 ? node.w : defaults.w,
      h: isFiniteNumber(node.h) && node.h > 0 ? node.h : defaults.h,
    };
    if (kind === "shape") normalized.shape = shape ?? "box";
    if (typeof node.icon === "string" && node.icon.length > 0) normalized.icon = node.icon;
    if (typeof node.text === "string") normalized.text = node.text;
    const items = readStoredItems(node.items);
    if (items) normalized.items = items;
    if (typeof node.parentId === "string" && node.parentId.length > 0) {
      normalized.parentId = node.parentId;
    }
    if (node.style && typeof node.style === "object" && !Array.isArray(node.style)) {
      const style = node.style as Record<string, unknown>;
      if (Object.keys(style).length > 0) normalized.style = style;
    }
    if (typeof node.gifAssetId === "string" && isAssetId(node.gifAssetId)) {
      normalized.gifAssetId = node.gifAssetId;
      normalized.gifPlacement = storedNodeGifPlacement(node.gifPlacement);
    }
    nodes.push(normalized);
  }
  const edges: DiagramEdge[] = [];
  for (const item of rawEdges) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const edge = item as Record<string, unknown>;
    if (typeof edge.id !== "string" || typeof edge.from !== "string" || typeof edge.to !== "string")
      continue;
    const normalized: DiagramEdge = {
      id: edge.id,
      from: edge.from,
      to: edge.to,
      label: typeof edge.label === "string" ? edge.label : "",
      style: edge.style === "dashed" ? "dashed" : "solid",
      arrow:
        edge.arrow === "back" || edge.arrow === "both" || edge.arrow === "none"
          ? edge.arrow
          : "forward",
      routing: edge.routing === "straight" || edge.routing === "arc" ? edge.routing : "elbow",
    };
    if (edge.override && typeof edge.override === "object" && !Array.isArray(edge.override)) {
      const override = edge.override as Record<string, unknown>;
      if (Object.keys(override).length > 0) normalized.override = override;
    }
    if (typeof edge.gifAssetId === "string" && isAssetId(edge.gifAssetId)) {
      normalized.gifAssetId = edge.gifAssetId;
      normalized.gifPlacement = storedEdgeGifPlacement(edge.gifPlacement);
    }
    edges.push(normalized);
  }
  return { nodes, edges };
}

const finiteSchema = z.number().finite();
const widthSchema = finiteSchema.min(40).max(4000);
const heightSchema = finiteSchema.min(30).max(4000);
const labelSchema = z.string().max(500);
const textSchema = z.string().max(4000);
const itemsSchema = z.array(z.string().max(200)).max(50);
const styleSchema = z.record(z.string(), z.unknown());
const expectedRevSchema = z.number().int().min(1);
const gifAssetIdSchema = z.union([z.string().min(1).max(128), z.null()]).optional();

const kindOrShapeValues = [...NODE_KINDS, ...NODE_SHAPES, "cyl", "doc"] as [string, ...string[]];
const nodeShapeInputValues = [...NODE_SHAPES, "cyl", "doc"] as [string, ...string[]];

/** Accept short Mermaid-style aliases (`cyl`, `doc`) as input and normalize them. */
function normalizeShape(value: string): NodeShape | null {
  if (isNodeShape(value)) return value;
  if (value === "cyl") return "cylinder";
  if (value === "doc") return "document";
  return null;
}

function elementIdSchema() {
  return z
    .string()
    .min(1)
    .max(64)
    .regex(ELEMENT_ID_RE, "must start with a letter and use only letters, digits and underscores")
    .refine((value) => value.toLowerCase() !== "end", {
      message: 'must not be the Mermaid keyword "end"',
    });
}

const createDiagramSchema = z
  .object({
    diagram_type: z.string().min(1),
    title: z.string().max(200).optional(),
    x: finiteSchema.optional(),
    y: finiteSchema.optional(),
    w: z.number().finite().min(200).max(2000).optional(),
    h: z.number().finite().min(150).max(2000).optional(),
  })
  .strict();

const nodeAddSchema = z
  .object({
    id: elementIdSchema().optional(),
    kind: z.enum(kindOrShapeValues).optional(),
    shape: z.enum(nodeShapeInputValues).optional(),
    icon: z.string().min(1).max(200).optional(),
    label: labelSchema.optional(),
    text: textSchema.optional(),
    content: textSchema.optional(),
    items: itemsSchema.optional(),
    x: finiteSchema.optional(),
    y: finiteSchema.optional(),
    w: widthSchema.optional(),
    h: heightSchema.optional(),
    parentId: z.string().min(1).max(64).nullable().optional(),
    style: styleSchema.optional(),
    gifAssetId: gifAssetIdSchema,
    gifPlacement: z.enum(NODE_GIF_PLACEMENTS).optional(),
  })
  .strict();

const addNodesBodySchema = z
  .object({
    nodes: z.array(nodeAddSchema).min(1).max(100),
    expected_rev: expectedRevSchema,
  })
  .strict();

const nodePatchSchema = z
  .object({
    label: labelSchema.optional(),
    kind: z.enum(kindOrShapeValues).optional(),
    shape: z.enum(nodeShapeInputValues).optional(),
    icon: z.string().min(1).max(200).optional(),
    text: textSchema.optional(),
    content: textSchema.optional(),
    items: itemsSchema.optional(),
    style: styleSchema.optional(),
    x: finiteSchema.optional(),
    y: finiteSchema.optional(),
    w: widthSchema.optional(),
    h: heightSchema.optional(),
    gifAssetId: gifAssetIdSchema,
    gifPlacement: z.enum(NODE_GIF_PLACEMENTS).optional(),
    parentId: z.string().min(1).max(64).nullable().optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "At least one field is required.",
  });

const updateNodesBodySchema = z
  .object({
    nodes: z
      .array(
        z
          .object({
            id: z.string().min(1),
            patch: nodePatchSchema,
            expected_rev: expectedRevSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    expected_rev: expectedRevSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.expected_rev !== undefined ||
      value.nodes.every((item) => item.expected_rev !== undefined),
    { message: "expected_rev is required on the call or on every node update." },
  );

const edgeStyleInputSchema = z.union([z.enum(EDGE_STYLES), styleSchema]);

const edgeAddSchema = z
  .object({
    id: elementIdSchema().optional(),
    from: z.string().min(1),
    to: z.string().min(1),
    label: labelSchema.optional(),
    style: edgeStyleInputSchema.optional(),
    override: styleSchema.optional(),
    arrow: z.enum(EDGE_ARROWS).optional(),
    routing: z.enum(EDGE_ROUTINGS).optional(),
    gifAssetId: gifAssetIdSchema,
    gifPlacement: z.enum(EDGE_GIF_PLACEMENTS).optional(),
  })
  .strict();

const connectEdgesBodySchema = z
  .object({
    edges: z.array(edgeAddSchema).min(1).max(100),
    expected_rev: expectedRevSchema,
  })
  .strict();

const edgePatchSchema = z
  .object({
    label: labelSchema.optional(),
    style: edgeStyleInputSchema.optional(),
    override: styleSchema.optional(),
    arrow: z.enum(EDGE_ARROWS).optional(),
    routing: z.enum(EDGE_ROUTINGS).optional(),
    gifAssetId: gifAssetIdSchema,
    gifPlacement: z.enum(EDGE_GIF_PLACEMENTS).optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "At least one field is required.",
  });

const updateEdgesBodySchema = z
  .object({
    edges: z
      .array(
        z
          .object({
            id: z.string().min(1),
            patch: edgePatchSchema,
            expected_rev: expectedRevSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    expected_rev: expectedRevSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.expected_rev !== undefined ||
      value.edges.every((item) => item.expected_rev !== undefined),
    { message: "expected_rev is required on the call or on every edge update." },
  );

const deleteElementsBodySchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(100),
    dry_run: z.boolean().optional(),
    expected_rev: expectedRevSchema,
  })
  .strict();

const layoutBodySchema = z
  .object({
    algorithm: z.string().optional(),
    direction: z.enum(["TB", "TD", "LR", "BT", "RL"]).optional(),
    scope: z
      .union([
        z.array(z.string().min(1)).min(1).max(500),
        z.object({ node_ids: z.array(z.string().min(1)).min(1).max(500) }).strict(),
      ])
      .optional(),
    expected_rev: expectedRevSchema,
  })
  .strict();

const themeBodySchema = z
  .object({
    preset: z.enum(THEME_PRESETS).optional(),
    typeface: z.enum(THEME_TYPEFACES).optional(),
    expected_rev: expectedRevSchema,
  })
  .strict()
  .refine((value) => value.preset !== undefined || value.typeface !== undefined, {
    message: "At least one of preset or typeface is required.",
  });

function parseOrThrow<T>(schema: z.ZodType<T>, raw: unknown, label: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
      .join("; ");
    throw new CardError("invalid", `${label} is invalid (${detail}).`);
  }
  return result.data;
}

function validateDecorationGif(db: Database, assetId: string): void {
  if (!isAssetId(assetId)) {
    throw new CardError(
      "invalid",
      "gifAssetId must be a 64-character lowercase SHA-256 Asset id from this Garden.",
    );
  }
  const meta = readAssetMeta(db, assetId);
  if (!meta) {
    throw new CardError("not_found", `GIF Asset ${assetId} was not found in this Garden.`);
  }
  if (meta.mime !== "image/gif") {
    throw new CardError("invalid", `Asset ${assetId} is ${meta.mime}, not a GIF (image/gif).`);
  }
  if (meta.size > MAX_DECORATION_GIF_BYTES) {
    throw new CardError(
      "invalid",
      `GIF Asset ${assetId} is ${meta.size} bytes; decoration GIFs are capped at 2 MB (${MAX_DECORATION_GIF_BYTES} bytes).`,
    );
  }
  const found = readAssetBytes(db, assetId);
  const bytes = found?.bytes ?? new Uint8Array();
  const magic = bytes.length >= 6 ? String.fromCharCode(...bytes.subarray(0, 6)) : "";
  if (magic !== "GIF87a" && magic !== "GIF89a") {
    throw new CardError("invalid", `Asset ${assetId} is not a valid GIF.`);
  }
  const dims = parseGifDimensions(bytes);
  if (
    !gifDimensionsAllowed(dims.width, dims.height) ||
    dims.width > MAX_GIF_WIDTH ||
    dims.height > MAX_GIF_HEIGHT ||
    dims.width * dims.height > MAX_GIF_PIXELS
  ) {
    throw new CardError(
      "invalid",
      `GIF Asset ${assetId} has invalid or oversized dimensions (${dims.width}x${dims.height}).`,
    );
  }
  if (decodeGifFirstFrame(bytes) === null) {
    throw new CardError("invalid", `Asset ${assetId} is not a valid GIF.`);
  }
}

/**
 * Apply a GIF Decoration patch to a node or edge in place. `gifAssetId: null` removes
 * the decoration; omitting gifAssetId keeps the current one. Returns true when touched.
 */
function applyDecoration<P extends string>(
  db: Database,
  target: { gifAssetId?: string; gifPlacement?: P },
  patch: { gifAssetId?: string | null; gifPlacement?: P },
  defaultPlacement: P,
  elementLabel: string,
): boolean {
  const hasAssetField = patch.gifAssetId !== undefined;
  const hasPlacementField = patch.gifPlacement !== undefined;
  if (!hasAssetField && !hasPlacementField) return false;
  if (hasAssetField && patch.gifAssetId === null) {
    if (hasPlacementField) {
      throw new CardError(
        "invalid",
        `Cannot set gifPlacement on ${elementLabel} without a gifAssetId.`,
      );
    }
    const hadDecoration = target.gifAssetId !== undefined;
    delete target.gifAssetId;
    delete target.gifPlacement;
    return hadDecoration;
  }
  if (hasAssetField && typeof patch.gifAssetId === "string") {
    validateDecorationGif(db, patch.gifAssetId);
    target.gifAssetId = patch.gifAssetId;
  }
  if (hasPlacementField) {
    if (target.gifAssetId === undefined) {
      throw new CardError("invalid", `gifPlacement requires a gifAssetId on ${elementLabel}.`);
    }
    target.gifPlacement = patch.gifPlacement as P;
  }
  if (target.gifAssetId !== undefined && target.gifPlacement === undefined) {
    target.gifPlacement = defaultPlacement;
  }
  return true;
}

function inTransaction<T>(db: Database, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function selectRowById(db: Database, id: string): DiagramRow | null {
  return db
    .query<DiagramRow, [string]>(`SELECT ${DIAGRAM_COLUMNS} FROM diagrams WHERE id = ?`)
    .get(id);
}

/** Diagrams are addressable by their own id or by their Diagram Card id. */
function selectDiagramRow(db: Database, idOrCardId: string): DiagramRow | null {
  return db
    .query<DiagramRow, [string, string, string]>(
      `SELECT ${DIAGRAM_COLUMNS} FROM diagrams
        WHERE id = ? OR node_id = ?
        ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END
        LIMIT 1`,
    )
    .get(idOrCardId, idOrCardId, idOrCardId);
}

export function diagramExists(db: Database, idOrCardId: string): boolean {
  const row = db
    .query<{ found: number }, [string, string]>(
      "SELECT 1 AS found FROM diagrams WHERE id = ? OR node_id = ? LIMIT 1",
    )
    .get(idOrCardId, idOrCardId);
  return row !== null;
}

interface CardInfo {
  board_id: string;
  body_json: string;
}

function cardInfoFor(db: Database, cardId: string): CardInfo | null {
  return db
    .query<CardInfo, [string]>("SELECT board_id, body_json FROM nodes WHERE id = ?")
    .get(cardId);
}

function toDiagramDto(db: Database, row: DiagramRow): DiagramDto | null {
  const card = cardInfoFor(db, row.node_id);
  if (!card) return null;
  const body = parseJsonObject(card.body_json);
  const readOnly = !isNativeDiagramType(row.diagram_type);
  const graph = readOnly ? { nodes: [], edges: [] } : parseStoredGraph(row.graph_json);
  const theme = parseStoredTheme(row.theme_json);
  const source = readOnly ? row.source_text : generateMermaid(graph, theme);
  return {
    id: row.id,
    card_id: row.node_id,
    board_id: card.board_id,
    diagram_type: row.diagram_type as DiagramType,
    title: typeof body.text === "string" ? body.text : "",
    rev: row.rev,
    read_only: readOnly,
    graph,
    mermaid: source,
    source_text: source,
    source_lang: row.source_lang,
    source_hash: hashSource(source),
    theme,
    layout: { mode: "manual" },
  };
}

/** Read one diagram by diagram id or Diagram Card id. */
export function getDiagram(db: Database, diagramId: string): DiagramDto | null {
  const row = selectDiagramRow(db, diagramId);
  if (!row) return null;
  return toDiagramDto(db, row);
}

export function loadNativeRow(db: Database, diagramId: string): DiagramRow {
  const row = selectDiagramRow(db, diagramId);
  if (!row) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
  if (!isNativeDiagramType(row.diagram_type)) {
    throw new CardError(
      "invalid",
      `Diagram type "${row.diagram_type}" is read-only (Mermaid import/render only) and cannot be edited natively.`,
    );
  }
  return row;
}

function assertExpectedRev(row: DiagramRow, expected: number | undefined): void {
  if (expected === undefined) {
    throw new CardError("invalid", "expected_rev is required.");
  }
  if (row.rev !== expected) {
    throw new CardError(
      "stale_rev",
      `Diagram ${row.id} is at revision ${row.rev}; expected ${expected}.`,
    );
  }
}

function collectElementIds(graph: DiagramGraph): Set<string> {
  const ids = new Set<string>();
  for (const node of graph.nodes) ids.add(node.id);
  for (const edge of graph.edges) ids.add(edge.id);
  return ids;
}

function nextElementId(prefix: string, used: Set<string>): string {
  let index = 1;
  while (used.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

function autoPlace(graph: DiagramGraph, w: number): { x: number; y: number } {
  if (graph.nodes.length === 0) return { x: 40, y: 40 };
  const maxBottom = Math.max(...graph.nodes.map((node) => node.y + node.h));
  const column = graph.nodes.length % 4;
  return {
    x: 40 + column * Math.max(160, Math.round(w) + 40),
    y: Math.round(maxBottom + 48),
  };
}

export function persistGraph(
  db: Database,
  row: DiagramRow,
  graph: DiagramGraph,
  nextRev: number,
  theme: DiagramTheme = parseStoredTheme(row.theme_json),
): DiagramRow {
  const mermaid = generateMermaid(graph, theme);
  const graphJson = JSON.stringify(graph);
  const themeJson = JSON.stringify(theme);
  db.query(
    "UPDATE diagrams SET graph_json = ?, theme_json = ?, source_text = ?, source_hash = ?, rev = ? WHERE id = ?",
  ).run(graphJson, themeJson, mermaid, hashSource(mermaid), nextRev, row.id);
  return {
    ...row,
    graph_json: graphJson,
    theme_json: themeJson,
    source_text: mermaid,
    source_hash: hashSource(mermaid),
    rev: nextRev,
  };
}

function recordDiagramChange(
  db: Database,
  input: {
    actor: Actor;
    op: string;
    boardId: string;
    cardId: string;
    summary: string;
    items: Array<ReturnType<typeof entityItem>>;
    createdAt: string;
  },
): { change: ChangeRecord; event: ChangeEventData } {
  const change = recordChange(db, {
    actor: input.actor,
    op: input.op,
    board_id: input.boardId,
    node_id: input.cardId,
    patch: {
      summary: input.summary,
      items: input.items.filter((item): item is NonNullable<typeof item> => item !== null),
      orders: [],
    },
    createdAt: input.createdAt,
  });
  return { change, event: eventForChange(change) };
}

function validateOverrideRecord(
  raw: Record<string, unknown>,
  label: string,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "line" || key === "dashed") continue;
    if (value === null) {
      result[key] = null;
      continue;
    }
    if (typeof value === "string" || typeof value === "boolean") {
      result[key] = value;
      continue;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value < 0) {
        throw new CardError("invalid", `${label} value for "${key}" must be a positive number.`);
      }
      result[key] = value;
      continue;
    }
    throw new CardError(
      "invalid",
      `${label} value for "${key}" must be a string, number, boolean or null.`,
    );
  }
  return result;
}

function mergeStyle(
  existing: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
  label: string,
): Record<string, unknown> | undefined {
  const merged: Record<string, unknown> = { ...(existing ?? {}) };
  const validated = validateOverrideRecord(patch, label);
  for (const [key, value] of Object.entries(validated)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function parseEdgeStyleInput(
  style: EdgeLine | Record<string, unknown> | undefined,
  overrideInput: Record<string, unknown> | undefined,
): { line?: EdgeLine; override?: Record<string, unknown> } | { error: string } {
  let line: EdgeLine | undefined;
  let override: Record<string, unknown> | undefined;
  if (typeof style === "string") {
    line = style;
  } else if (style) {
    const rest = validateOverrideRecord(style, "Edge style");
    const rawLine = (style as Record<string, unknown>).line;
    if (rawLine !== undefined) {
      if (rawLine !== "solid" && rawLine !== "dashed") {
        return { error: 'Edge style line must be "solid" or "dashed".' };
      }
      line = rawLine;
    }
    const rawDashed = (style as Record<string, unknown>).dashed;
    if (rawDashed !== undefined) {
      if (typeof rawDashed !== "boolean") {
        return { error: "Edge style dashed must be a boolean." };
      }
      if (line === undefined) line = rawDashed ? "dashed" : "solid";
    }
    delete rest.line;
    delete rest.dashed;
    if (Object.keys(rest).length > 0) override = rest;
  }
  if (overrideInput) {
    const extra = validateOverrideRecord(overrideInput, "Edge override");
    override = { ...(override ?? {}), ...extra };
  }
  if (override && Object.keys(override).length === 0) override = undefined;
  return { line, override };
}

export function validateNodeContent(db: Database, node: DiagramNode): void {
  if (node.kind === "shape") {
    if (node.shape === undefined || !isNodeShape(node.shape)) {
      node.shape = "box";
    }
    if (node.icon !== undefined) {
      throw new CardError("invalid", "Shape nodes cannot carry an icon; use kind icon.");
    }
    if (node.text !== undefined || node.items !== undefined) {
      throw new CardError("invalid", "text and items are only valid on note and legend nodes.");
    }
  } else if (node.kind === "icon") {
    if (typeof node.icon !== "string" || node.icon.trim().length === 0) {
      throw new CardError(
        "invalid",
        "Icon nodes require an icon name (for example logos:postgres).",
      );
    }
    node.icon = node.icon.trim();
    if (!resolveIconReference(db, node.icon)) {
      throw new CardError(
        "invalid",
        `Icon "${node.icon}" is not a valid Iconify name or uploaded custom icon. Use search_icons.`,
      );
    }
    if (node.shape !== undefined) {
      throw new CardError("invalid", "Icon nodes cannot carry a shape.");
    }
    if (node.text !== undefined || node.items !== undefined) {
      throw new CardError("invalid", "text and items are only valid on note and legend nodes.");
    }
  } else if (node.kind === "group") {
    if (node.shape !== undefined || node.icon !== undefined) {
      throw new CardError("invalid", "Group nodes cannot carry a shape or icon.");
    }
    if (node.text !== undefined || node.items !== undefined) {
      throw new CardError("invalid", "text and items are only valid on note and legend nodes.");
    }
  } else if (node.kind === "legend") {
    if (node.shape !== undefined || node.icon !== undefined) {
      throw new CardError("invalid", "Legend nodes cannot carry a shape or icon.");
    }
    if (node.text !== undefined && typeof node.text !== "string") {
      throw new CardError("invalid", "Legend text must be a string.");
    }
  } else if (node.kind === "note") {
    if (node.shape !== undefined || node.icon !== undefined) {
      throw new CardError("invalid", "Note nodes cannot carry a shape or icon.");
    }
    if (node.items !== undefined) {
      throw new CardError("invalid", "Legend items are only valid on legend nodes.");
    }
  }
}

function resolveAddKind(input: { kind?: string; shape?: string; icon?: string }): {
  kind: NodeKind;
  shape?: NodeShape;
} {
  if (input.kind !== undefined && input.shape !== undefined) {
    const shapeFromKind = normalizeShape(input.kind);
    const shapeFromField = normalizeShape(input.shape);
    if (shapeFromKind !== null) {
      if (shapeFromKind !== shapeFromField) {
        throw new CardError("invalid", "shape and kind must match when both are given.");
      }
      return { kind: "shape", shape: shapeFromKind };
    }
    if (input.kind === "shape") {
      if (shapeFromField === null) {
        throw new CardError("invalid", `Unsupported shape "${input.shape}".`);
      }
      return { kind: "shape", shape: shapeFromField };
    }
    throw new CardError("invalid", `shape cannot be combined with kind ${input.kind}.`);
  }
  if (input.kind !== undefined) {
    const shapeFromKind = normalizeShape(input.kind);
    if (shapeFromKind !== null) return { kind: "shape", shape: shapeFromKind };
    if (input.kind === "shape") return { kind: "shape", shape: "box" };
    if (isNodeKind(input.kind)) return { kind: input.kind };
    throw new CardError("invalid", `Unsupported node kind "${input.kind}".`);
  }
  if (input.shape !== undefined) {
    const shape = normalizeShape(input.shape);
    if (shape === null) throw new CardError("invalid", `Unsupported shape "${input.shape}".`);
    return { kind: "shape", shape };
  }
  if (input.icon !== undefined) return { kind: "icon" };
  return { kind: "shape", shape: "box" };
}

function nodeLabelForErrors(node: DiagramNode): string {
  return node.label ? `"${node.label}"` : node.id;
}

export function validateParentLink(graph: DiagramGraph, node: DiagramNode): void {
  if (node.parentId === undefined) return;
  if (node.parentId === node.id) {
    throw new CardError("invalid", `Node ${node.id} cannot be its own parent.`);
  }
  const parent = graph.nodes.find((item) => item.id === node.parentId);
  if (!parent) {
    throw new CardError("not_found", `Parent group ${node.parentId} was not found in the diagram.`);
  }
  if (parent.kind !== "group") {
    throw new CardError(
      "invalid",
      `Node ${node.id} cannot be placed inside ${nodeLabelForErrors(parent)} because it is not a group.`,
    );
  }
  const seen = new Set<string>([node.id]);
  let cursor: DiagramNode | undefined = parent;
  while (cursor) {
    if (seen.has(cursor.id)) {
      throw new CardError(
        "invalid",
        `Placing node ${node.id} inside group ${node.parentId} would create a group cycle.`,
      );
    }
    seen.add(cursor.id);
    cursor = cursor.parentId ? graph.nodes.find((item) => item.id === cursor?.parentId) : undefined;
  }
}

function descendantIds(graph: DiagramGraph, rootId: string): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (!node.parentId) continue;
    const list = childrenByParent.get(node.parentId) ?? [];
    list.push(node.id);
    childrenByParent.set(node.parentId, list);
  }
  const result: string[] = [];
  const stack = [...(childrenByParent.get(rootId) ?? [])];
  const seen = new Set<string>([rootId]);
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    for (const child of childrenByParent.get(id) ?? []) stack.push(child);
  }
  return result;
}

function shiftDescendants(graph: DiagramGraph, groupId: string, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  const ids = new Set(descendantIds(graph, groupId));
  for (const node of graph.nodes) {
    if (!ids.has(node.id)) continue;
    node.x += dx;
    node.y += dy;
  }
}

function connectableNode(
  graph: DiagramGraph,
  nodeId: string,
  diagramId: string,
  role: "source" | "target",
): DiagramNode {
  const node = graph.nodes.find((item) => item.id === nodeId);
  if (!node) {
    throw new CardError(
      "not_found",
      `${role === "source" ? "Node" : "Target node"} ${nodeId} was not found in diagram ${diagramId}.`,
    );
  }
  if (!(CONNECTABLE_NODE_KINDS as readonly string[]).includes(node.kind)) {
    throw new CardError(
      "invalid",
      `Node ${nodeId} is a ${node.kind} and cannot be connected; edges connect shapes and icons only.`,
    );
  }
  return node;
}

export interface CreateDiagramInput {
  diagram_type: string;
  title?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface CreateDiagramResult {
  diagram: DiagramDto;
  card: CardDto;
  change: ChangeRecord;
  event: ChangeEventData;
}

/** Create a Diagram Card and its native diagram row in one change-logged transaction. */
export function createDiagram(
  db: Database,
  boardId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): CreateDiagramResult {
  assertGardenWritable(db);
  const input = parseOrThrow(createDiagramSchema, rawInput, "diagram");
  if (!isNativeDiagramType(input.diagram_type)) {
    throw new CardError(
      "invalid",
      `Diagram type "${input.diagram_type}" is not supported natively (use flowchart, architecture or freeform).`,
    );
  }
  const diagramType = input.diagram_type;
  const title = (input.title ?? DIAGRAM_CARD_DEFAULT_TITLE).trim() || DIAGRAM_CARD_DEFAULT_TITLE;
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    if (!boardExists(db, boardId)) {
      throw new CardError("not_found", `Board ${boardId} was not found.`);
    }
    const maxRow = db
      .query<{ max_z: number }, [string]>(
        "SELECT COALESCE(MAX(z), 0) AS max_z FROM nodes WHERE board_id = ?",
      )
      .get(boardId);
    const dimensions = CARD_DIMENSIONS.diagram;
    const cardId = randomUUID();
    const diagramId = randomUUID();
    db.query(
      `INSERT INTO nodes (
         id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
         rev, source_paths_json, verified_commit, status, tags_json, updated_by, updated_at
       ) VALUES (?, ?, 'diagram', ?, ?, ?, ?, 0, ?, NULL, ?, '{}', 1, '[]', NULL, NULL, '[]', ?, ?)`,
    ).run(
      cardId,
      boardId,
      input.x ?? 0,
      input.y ?? 0,
      input.w ?? dimensions.w,
      input.h ?? dimensions.h,
      (maxRow?.max_z ?? 0) + 1,
      JSON.stringify({ text: title, diagram_type: diagramType }),
      updatedByFor(actor),
      now,
    );
    const graph: DiagramGraph = { nodes: [], edges: [] };
    const mermaid = generateMermaid(graph, {});
    db.query(
      `INSERT INTO diagrams (
         id, node_id, diagram_type, source_lang, source_text, source_hash, graph_json, theme_json, rev
       ) VALUES (?, ?, ?, 'mermaid', ?, ?, ?, '{}', 1)`,
    ).run(diagramId, cardId, diagramType, mermaid, hashSource(mermaid), JSON.stringify(graph));
    const items = [
      entityItem("card", cardId, null, snapshotCard(db, cardId)),
      entityItem("diagram", diagramId, null, snapshotDiagram(db, diagramId)),
    ];
    const { change, event } = recordDiagramChange(db, {
      actor,
      op: "diagrams.create",
      boardId,
      cardId,
      summary: `Created ${diagramType} diagram "${title}".`,
      items,
      createdAt: now,
    });
    const row = selectRowById(db, diagramId);
    const diagram = row ? toDiagramDto(db, row) : null;
    const card = getCard(db, cardId);
    if (!row || !diagram || !card) {
      throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    }
    return { diagram, card, change, event };
  });
}

export interface AddDiagramNodesResult {
  diagram: DiagramDto;
  nodes: DiagramNode[];
  change: ChangeRecord;
  event: ChangeEventData;
}

/** Add shapes, icons, groups, legends or notes in one transaction; ids are stable and Mermaid-safe. */
export function addDiagramNodes(
  db: Database,
  diagramId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): AddDiagramNodesResult {
  assertGardenWritable(db);
  const body = parseOrThrow(addNodesBodySchema, rawInput, "diagram nodes");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const row = loadNativeRow(db, diagramId);
    assertExpectedRev(row, body.expected_rev);
    const card = cardInfoFor(db, row.node_id);
    if (!card) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    const graph = parseStoredGraph(row.graph_json);
    const used = collectElementIds(graph);
    const added: DiagramNode[] = [];
    for (const input of body.nodes) {
      const { kind, shape } = resolveAddKind(input);
      let id: string;
      if (input.id !== undefined) {
        if (used.has(input.id)) {
          throw new CardError("invalid", `Element id ${input.id} already exists in this diagram.`);
        }
        id = input.id;
      } else {
        id = nextElementId("n", used);
      }
      used.add(id);
      const defaults = defaultsForNode(kind, shape);
      const w = input.w ?? defaults.w;
      const h = input.h ?? defaults.h;
      const position = autoPlace(graph, w);
      const node: DiagramNode = {
        id,
        kind,
        label: input.label ?? "",
        x: input.x ?? position.x,
        y: input.y ?? position.y,
        w,
        h,
      };
      if (kind === "shape") node.shape = shape ?? "box";
      if (input.icon !== undefined) node.icon = input.icon;
      const text = input.text ?? input.content;
      if (text !== undefined) node.text = text;
      if (input.items !== undefined) node.items = [...input.items];
      if (input.parentId !== undefined && input.parentId !== null) node.parentId = input.parentId;
      if (input.style !== undefined) {
        const style = mergeStyle(undefined, input.style, "Node style");
        if (style) node.style = style;
      }
      validateNodeContent(db, node);
      applyDecoration(
        db,
        node,
        { gifAssetId: input.gifAssetId, gifPlacement: input.gifPlacement },
        DEFAULT_NODE_GIF_PLACEMENT,
        `node ${node.id}`,
      );
      graph.nodes.push(node);
      added.push(node);
    }
    for (const node of added) validateParentLink(graph, node);
    const before = snapshotDiagram(db, row.id);
    const updated = persistGraph(db, row, graph, row.rev + 1);
    const after = snapshotDiagram(db, row.id);
    const count = added.length;
    const { change, event } = recordDiagramChange(db, {
      actor,
      op: "diagrams.nodes.add",
      boardId: card.board_id,
      cardId: row.node_id,
      summary: `Added ${count} node${count === 1 ? "" : "s"} to the diagram.`,
      items: [entityItem("diagram", row.id, before, after)],
      createdAt: now,
    });
    const diagram = toDiagramDto(db, updated);
    if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    return { diagram, nodes: added, change, event };
  });
}

export interface UpdateDiagramNodesResult {
  diagram: DiagramDto;
  nodes: DiagramNode[];
  change: ChangeRecord;
  event: ChangeEventData;
}

function applyNodeKindPatch(node: DiagramNode, patch: { kind?: string; shape?: string }): void {
  if (patch.kind === undefined && patch.shape === undefined) return;
  const patchShape = patch.shape === undefined ? null : normalizeShape(patch.shape);
  if (patch.shape !== undefined && patchShape === null) {
    throw new CardError("invalid", `Unsupported shape "${patch.shape}".`);
  }
  let requestedShape: NodeShape | null = patchShape;
  if (patch.kind !== undefined) {
    const shapeFromKind = normalizeShape(patch.kind);
    if (shapeFromKind !== null) {
      if (patchShape !== null && patchShape !== shapeFromKind) {
        throw new CardError("invalid", "shape and kind must match when both are given.");
      }
      requestedShape = shapeFromKind;
    } else if (patch.kind === "shape") {
      if (node.kind !== "shape") {
        throw new CardError("invalid", "Node kind cannot be changed after creation.");
      }
    } else if (isNodeKind(patch.kind)) {
      if (patch.shape !== undefined) {
        throw new CardError("invalid", `shape cannot be combined with kind ${patch.kind}.`);
      }
      if (patch.kind !== node.kind) {
        throw new CardError("invalid", "Node kind cannot be changed after creation.");
      }
    } else {
      throw new CardError("invalid", `Unsupported node kind "${patch.kind}".`);
    }
  }
  if (requestedShape !== null) {
    if (node.kind !== "shape") {
      throw new CardError("invalid", "shape can only be set on shape nodes.");
    }
    node.shape = requestedShape;
  }
}

/** Edit labels, icons, shapes, style overrides, positions, sizes and group membership of nodes. */
export function updateDiagramNodes(
  db: Database,
  diagramId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): UpdateDiagramNodesResult {
  assertGardenWritable(db);
  const body = parseOrThrow(updateNodesBodySchema, rawInput, "diagram node updates");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const row = loadNativeRow(db, diagramId);
    if (body.expected_rev !== undefined) assertExpectedRev(row, body.expected_rev);
    for (const item of body.nodes) {
      assertExpectedRev(row, item.expected_rev ?? body.expected_rev);
      if (body.expected_rev !== undefined && item.expected_rev !== undefined) {
        assertExpectedRev(row, item.expected_rev);
      }
    }
    const card = cardInfoFor(db, row.node_id);
    if (!card) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    const graph = parseStoredGraph(row.graph_json);
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const updatedNodes: DiagramNode[] = [];
    for (const item of body.nodes) {
      const node = byId.get(item.id);
      if (!node) {
        throw new CardError("not_found", `Node ${item.id} was not found in diagram ${diagramId}.`);
      }
      const patch = item.patch;
      applyNodeKindPatch(node, patch);
      if (patch.label !== undefined) node.label = patch.label;
      if (patch.icon !== undefined) {
        if (node.kind !== "icon") {
          throw new CardError("invalid", "icon can only be set on icon nodes.");
        }
        node.icon = patch.icon;
      }
      const text = patch.text ?? patch.content;
      if (text !== undefined) {
        if (node.kind !== "note" && node.kind !== "legend") {
          throw new CardError("invalid", "text can only be set on note and legend nodes.");
        }
        node.text = text;
      }
      if (patch.items !== undefined) {
        if (node.kind !== "legend") {
          throw new CardError("invalid", "items can only be set on legend nodes.");
        }
        node.items = [...patch.items];
      }
      if (patch.style !== undefined) {
        const style = mergeStyle(node.style, patch.style, "Node style");
        if (style === undefined) delete node.style;
        else node.style = style;
      }
      const nextX = patch.x !== undefined ? patch.x : node.x;
      const nextY = patch.y !== undefined ? patch.y : node.y;
      if (node.kind === "group" && (patch.x !== undefined || patch.y !== undefined)) {
        const dx = nextX - node.x;
        const dy = nextY - node.y;
        shiftDescendants(graph, node.id, dx, dy);
      }
      if (patch.x !== undefined) node.x = patch.x;
      if (patch.y !== undefined) node.y = patch.y;
      if (patch.w !== undefined) node.w = patch.w;
      if (patch.h !== undefined) node.h = patch.h;
      if (patch.parentId !== undefined) {
        if (patch.parentId === null) delete node.parentId;
        else node.parentId = patch.parentId;
        validateParentLink(graph, node);
      }
      validateNodeContent(db, node);
      applyDecoration(
        db,
        node,
        { gifAssetId: patch.gifAssetId, gifPlacement: patch.gifPlacement },
        DEFAULT_NODE_GIF_PLACEMENT,
        `node ${node.id}`,
      );
      updatedNodes.push(node);
    }
    const before = snapshotDiagram(db, row.id);
    const updated = persistGraph(db, row, graph, row.rev + 1);
    const after = snapshotDiagram(db, row.id);
    const count = updatedNodes.length;
    const { change, event } = recordDiagramChange(db, {
      actor,
      op: "diagrams.nodes.update",
      boardId: card.board_id,
      cardId: row.node_id,
      summary: `Updated ${count} node${count === 1 ? "" : "s"} in the diagram.`,
      items: [entityItem("diagram", row.id, before, after)],
      createdAt: now,
    });
    const diagram = toDiagramDto(db, updated);
    if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    return { diagram, nodes: updatedNodes, change, event };
  });
}

export interface ConnectDiagramNodesResult {
  diagram: DiagramDto;
  edges: DiagramEdge[];
  change: ChangeRecord;
  event: ChangeEventData;
}

/** Connect existing connectable nodes with styled, routed, labelled edges. */
export function connectDiagramNodes(
  db: Database,
  diagramId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): ConnectDiagramNodesResult {
  assertGardenWritable(db);
  const body = parseOrThrow(connectEdgesBodySchema, rawInput, "diagram edges");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const row = loadNativeRow(db, diagramId);
    assertExpectedRev(row, body.expected_rev);
    const card = cardInfoFor(db, row.node_id);
    if (!card) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    const graph = parseStoredGraph(row.graph_json);
    const used = collectElementIds(graph);
    const added: DiagramEdge[] = [];
    for (const input of body.edges) {
      if (input.from === input.to) {
        throw new CardError("invalid", "An edge cannot connect a node to itself.");
      }
      connectableNode(graph, input.from, diagramId, "source");
      connectableNode(graph, input.to, diagramId, "target");
      const parsedStyle = parseEdgeStyleInput(input.style, input.override);
      if ("error" in parsedStyle) throw new CardError("invalid", parsedStyle.error);
      let id: string;
      if (input.id !== undefined) {
        const existing = graph.edges.find((edge) => edge.id === input.id);
        if (existing) {
          if (existing.from !== input.from || existing.to !== input.to) {
            throw new CardError(
              "invalid",
              `Edge ${input.id} already connects ${existing.from} to ${existing.to}; omit its id to add another edge.`,
            );
          }
          if (input.label !== undefined) existing.label = input.label;
          if (parsedStyle.line !== undefined) existing.style = parsedStyle.line;
          if (parsedStyle.override !== undefined) {
            const merged = mergeStyle(existing.override, parsedStyle.override, "Edge override");
            if (merged === undefined) delete existing.override;
            else existing.override = merged;
          }
          if (input.arrow !== undefined) existing.arrow = input.arrow;
          if (input.routing !== undefined) existing.routing = input.routing;
          applyDecoration(
            db,
            existing,
            { gifAssetId: input.gifAssetId, gifPlacement: input.gifPlacement },
            DEFAULT_EDGE_GIF_PLACEMENT,
            `edge ${existing.id}`,
          );
          added.push(existing);
          continue;
        }
        if (used.has(input.id)) {
          throw new CardError("invalid", `Element id ${input.id} already exists in this diagram.`);
        }
        id = input.id;
      } else {
        id = nextElementId("e", used);
      }
      used.add(id);
      const edge: DiagramEdge = {
        id,
        from: input.from,
        to: input.to,
        label: input.label ?? "",
        style: parsedStyle.line ?? "solid",
        arrow: input.arrow ?? "forward",
        routing: input.routing ?? "elbow",
      };
      if (parsedStyle.override) {
        const override: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(parsedStyle.override)) {
          if (value !== null) override[key] = value;
        }
        if (Object.keys(override).length > 0) edge.override = override;
      }
      applyDecoration(
        db,
        edge,
        { gifAssetId: input.gifAssetId, gifPlacement: input.gifPlacement },
        DEFAULT_EDGE_GIF_PLACEMENT,
        `edge ${edge.id}`,
      );
      graph.edges.push(edge);
      added.push(edge);
    }
    const before = snapshotDiagram(db, row.id);
    const updated = persistGraph(db, row, graph, row.rev + 1);
    const after = snapshotDiagram(db, row.id);
    const count = added.length;
    const { change, event } = recordDiagramChange(db, {
      actor,
      op: "diagrams.edges.connect",
      boardId: card.board_id,
      cardId: row.node_id,
      summary: `Connected ${count} edge${count === 1 ? "" : "s"} in the diagram.`,
      items: [entityItem("diagram", row.id, before, after)],
      createdAt: now,
    });
    const diagram = toDiagramDto(db, updated);
    if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    return { diagram, edges: added, change, event };
  });
}

export interface UpdateDiagramEdgesResult {
  diagram: DiagramDto;
  edges: DiagramEdge[];
  change: ChangeRecord;
  event: ChangeEventData;
}

/** Edit label, solid/dashed style, style override, arrow direction and routing of diagram edges. */
export function updateDiagramEdges(
  db: Database,
  diagramId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): UpdateDiagramEdgesResult {
  assertGardenWritable(db);
  const body = parseOrThrow(updateEdgesBodySchema, rawInput, "diagram edge updates");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const row = loadNativeRow(db, diagramId);
    if (body.expected_rev !== undefined) assertExpectedRev(row, body.expected_rev);
    for (const item of body.edges) {
      assertExpectedRev(row, item.expected_rev ?? body.expected_rev);
      if (body.expected_rev !== undefined && item.expected_rev !== undefined) {
        assertExpectedRev(row, item.expected_rev);
      }
    }
    const card = cardInfoFor(db, row.node_id);
    if (!card) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    const graph = parseStoredGraph(row.graph_json);
    const byId = new Map(graph.edges.map((edge) => [edge.id, edge]));
    const updatedEdges: DiagramEdge[] = [];
    for (const item of body.edges) {
      const edge = byId.get(item.id);
      if (!edge) {
        throw new CardError("not_found", `Edge ${item.id} was not found in diagram ${diagramId}.`);
      }
      const patch = item.patch;
      if (patch.label !== undefined) edge.label = patch.label;
      if (patch.style !== undefined || patch.override !== undefined) {
        const parsedStyle = parseEdgeStyleInput(patch.style, patch.override);
        if ("error" in parsedStyle) throw new CardError("invalid", parsedStyle.error);
        if (parsedStyle.line !== undefined) edge.style = parsedStyle.line;
        if (
          patch.override !== undefined ||
          (typeof patch.style === "object" && patch.style !== null)
        ) {
          const merged = mergeStyle(edge.override, parsedStyle.override ?? {}, "Edge override");
          if (merged === undefined) delete edge.override;
          else edge.override = merged;
        }
      }
      if (patch.arrow !== undefined) edge.arrow = patch.arrow;
      if (patch.routing !== undefined) edge.routing = patch.routing;
      applyDecoration(
        db,
        edge,
        { gifAssetId: patch.gifAssetId, gifPlacement: patch.gifPlacement },
        DEFAULT_EDGE_GIF_PLACEMENT,
        `edge ${edge.id}`,
      );
      updatedEdges.push(edge);
    }
    const before = snapshotDiagram(db, row.id);
    const updated = persistGraph(db, row, graph, row.rev + 1);
    const after = snapshotDiagram(db, row.id);
    const count = updatedEdges.length;
    const { change, event } = recordDiagramChange(db, {
      actor,
      op: "diagrams.edges.update",
      boardId: card.board_id,
      cardId: row.node_id,
      summary: `Updated ${count} edge${count === 1 ? "" : "s"} in the diagram.`,
      items: [entityItem("diagram", row.id, before, after)],
      createdAt: now,
    });
    const diagram = toDiagramDto(db, updated);
    if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    return { diagram, edges: updatedEdges, change, event };
  });
}

export interface DeleteDiagramElementsResult {
  dry_run: boolean;
  deleted: { nodes: string[]; edges: string[] };
  diagram: DiagramDto;
  summary: string;
  change: ChangeRecord | null;
  event: ChangeEventData | null;
}

/** Remove nodes and edges; removing a node also removes its incident edges. */
export function deleteDiagramElements(
  db: Database,
  diagramId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): DeleteDiagramElementsResult {
  const body = parseOrThrow(deleteElementsBodySchema, rawInput, "diagram element delete");
  if (!body.dry_run) assertGardenWritable(db);
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const row = loadNativeRow(db, diagramId);
    assertExpectedRev(row, body.expected_rev);
    const card = cardInfoFor(db, row.node_id);
    if (!card) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    const graph = parseStoredGraph(row.graph_json);
    const nodeIds = new Set(graph.nodes.map((node) => node.id));
    const edgeIds = new Set(graph.edges.map((edge) => edge.id));
    const nodesToDelete = new Set<string>();
    const edgesToDelete = new Set<string>();
    for (const id of body.ids) {
      if (nodeIds.has(id)) nodesToDelete.add(id);
      else if (edgeIds.has(id)) edgesToDelete.add(id);
      else {
        throw new CardError("not_found", `Element ${id} was not found in diagram ${diagramId}.`);
      }
    }
    for (const edge of graph.edges) {
      if (nodesToDelete.has(edge.from) || nodesToDelete.has(edge.to)) edgesToDelete.add(edge.id);
    }
    const deletedNodes = graph.nodes
      .filter((node) => nodesToDelete.has(node.id))
      .map((node) => node.id);
    const deletedEdges = graph.edges
      .filter((edge) => edgesToDelete.has(edge.id))
      .map((edge) => edge.id);
    const nodeCount = deletedNodes.length;
    const edgeCount = deletedEdges.length;
    const verb = body.dry_run ? "Would delete" : "Deleted";
    const summary = `${verb} ${nodeCount} node${nodeCount === 1 ? "" : "s"} and ${edgeCount} edge${
      edgeCount === 1 ? "" : "s"
    } from the diagram.`;
    if (body.dry_run) {
      const diagram = toDiagramDto(db, row);
      if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
      return {
        dry_run: true,
        deleted: { nodes: deletedNodes, edges: deletedEdges },
        diagram,
        summary,
        change: null,
        event: null,
      };
    }
    graph.nodes = graph.nodes.filter((node) => !nodesToDelete.has(node.id));
    for (const node of graph.nodes) {
      if (node.parentId && nodesToDelete.has(node.parentId)) delete node.parentId;
    }
    graph.edges = graph.edges.filter((edge) => !edgesToDelete.has(edge.id));
    const before = snapshotDiagram(db, row.id);
    const updated = persistGraph(db, row, graph, row.rev + 1);
    const after = snapshotDiagram(db, row.id);
    const { change, event } = recordDiagramChange(db, {
      actor,
      op: "diagrams.elements.delete",
      boardId: card.board_id,
      cardId: row.node_id,
      summary,
      items: [entityItem("diagram", row.id, before, after)],
      createdAt: now,
    });
    const diagram = toDiagramDto(db, updated);
    if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    return {
      dry_run: false,
      deleted: { nodes: deletedNodes, edges: deletedEdges },
      diagram,
      summary,
      change,
      event,
    };
  });
}

export interface LayoutDiagramResult {
  diagram: DiagramDto;
  positions: Array<{ id: string; x: number; y: number }>;
  change: ChangeRecord;
  event: ChangeEventData;
}

/** Run Tidy auto-layout on the whole diagram or a selection. Manual placement stays default. */
export function layoutDiagram(
  db: Database,
  diagramId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): LayoutDiagramResult {
  assertGardenWritable(db);
  const body = parseOrThrow(layoutBodySchema, rawInput ?? {}, "diagram layout");
  const now = new Date().toISOString();
  if (
    body.algorithm !== undefined &&
    !(LAYOUT_ALGORITHMS as readonly string[]).includes(body.algorithm)
  ) {
    throw new CardError(
      "invalid",
      `Unsupported layout algorithm "${body.algorithm}"; only "dagre" is supported.`,
    );
  }
  const scopeIds = Array.isArray(body.scope) ? body.scope : body.scope?.node_ids;
  return inTransaction(db, () => {
    const row = loadNativeRow(db, diagramId);
    assertExpectedRev(row, body.expected_rev);
    const card = cardInfoFor(db, row.node_id);
    if (!card) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    const graph = parseStoredGraph(row.graph_json);
    const nodeIds = new Set(graph.nodes.map((node) => node.id));
    if (scopeIds) {
      for (const id of scopeIds) {
        if (!nodeIds.has(id)) {
          throw new CardError("not_found", `Node ${id} was not found in diagram ${diagramId}.`);
        }
      }
    }
    const positions = layoutDiagramGraph(graph, {
      direction: body.direction,
      scopeNodeIds: scopeIds,
    });
    const byId = new Map(positions.map((position) => [position.id, position]));
    for (const node of graph.nodes) {
      const position = byId.get(node.id);
      if (!position) continue;
      node.x = position.x;
      node.y = position.y;
      if (position.w !== undefined) node.w = position.w;
      if (position.h !== undefined) node.h = position.h;
    }
    const before = snapshotDiagram(db, row.id);
    const updated = persistGraph(db, row, graph, row.rev + 1);
    const after = snapshotDiagram(db, row.id);
    const { change, event } = recordDiagramChange(db, {
      actor,
      op: "diagrams.layout",
      boardId: card.board_id,
      cardId: row.node_id,
      summary: `Laid out ${positions.length} node${positions.length === 1 ? "" : "s"} with dagre.`,
      items: [entityItem("diagram", row.id, before, after)],
      createdAt: now,
    });
    const diagram = toDiagramDto(db, updated);
    if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    return {
      diagram,
      positions: graph.nodes
        .filter((node) => byId.has(node.id))
        .map((node) => ({ id: node.id, x: node.x, y: node.y })),
      change,
      event,
    };
  });
}

export interface SetDiagramThemeResult {
  diagram: DiagramDto;
  theme: DiagramTheme;
  summary: string;
  change: ChangeRecord;
  event: ChangeEventData;
}

/** Set the per-diagram color preset and/or typeface mood with revision checks and undo. */
export function setDiagramTheme(
  db: Database,
  diagramId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): SetDiagramThemeResult {
  assertGardenWritable(db);
  const body = parseOrThrow(themeBodySchema, rawInput, "diagram theme");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const row = loadNativeRow(db, diagramId);
    assertExpectedRev(row, body.expected_rev);
    const card = cardInfoFor(db, row.node_id);
    if (!card) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    const graph = parseStoredGraph(row.graph_json);
    const theme: DiagramTheme = { ...parseStoredTheme(row.theme_json) };
    if (body.preset !== undefined) theme.preset = body.preset;
    if (body.typeface !== undefined) theme.typeface = body.typeface;
    const before = snapshotDiagram(db, row.id);
    const updated = persistGraph(db, row, graph, row.rev + 1, theme);
    const after = snapshotDiagram(db, row.id);
    const parts: string[] = [];
    if (theme.preset) parts.push(theme.preset);
    if (theme.typeface) parts.push(theme.typeface);
    const summary = `Set diagram theme to ${parts.join(" / ")}.`;
    const { change, event } = recordDiagramChange(db, {
      actor,
      op: "diagrams.theme.set",
      boardId: card.board_id,
      cardId: row.node_id,
      summary,
      items: [entityItem("diagram", row.id, before, after)],
      createdAt: now,
    });
    const diagram = toDiagramDto(db, updated);
    if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    return { diagram, theme, summary, change, event };
  });
}

/** Snapshot helper re-exported for callers that build diagram change patches. */
export type DiagramSnapshot = RowSnapshot;
