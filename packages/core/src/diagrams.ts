import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { isAssetId, readAssetBytes, readAssetMeta } from "./assets";
import { boardExists, CARD_DIMENSIONS, type CardDto, CardError, getCard } from "./cards";
import { layoutDiagramGraph, LAYOUT_ALGORITHMS } from "./diagramLayout";
import type { EdgeArrow, EdgeLine } from "./edges";
import { assertGardenWritable } from "./gardenSettings";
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
import { generateMermaid } from "./mermaid";

export const NATIVE_DIAGRAM_TYPES = ["flowchart", "architecture", "freeform"] as const;
export type DiagramType = (typeof NATIVE_DIAGRAM_TYPES)[number];

export const NODE_SHAPES = ["box", "diamond", "pill"] as const;
export type NodeShape = (typeof NODE_SHAPES)[number];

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
  /** Node kind; basic shapes are `shape` nodes. */
  kind: "shape";
  shape: NodeShape;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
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
  graph: DiagramGraph;
  mermaid: string;
  source_text: string;
  source_lang: string;
  source_hash: string;
  theme: Record<string, unknown>;
  layout: { mode: "manual" };
}

interface DiagramRow {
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

/** Default basic-node sizes in logical diagram pixels. */
export const NODE_DEFAULTS: Record<NodeShape, { w: number; h: number }> = {
  box: { w: 140, h: 52 },
  diamond: { w: 150, h: 84 },
  pill: { w: 128, h: 46 },
};

const DIAGRAM_CARD_DEFAULT_TITLE = "Untitled diagram";

export const ELEMENT_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function isNativeDiagramType(value: string): value is DiagramType {
  return (NATIVE_DIAGRAM_TYPES as readonly string[]).includes(value);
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
  if (typeof value === "string" && (NODE_SHAPES as readonly string[]).includes(value)) {
    return value as NodeShape;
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
    const shape = storedShape(node.shape ?? node.kind);
    const defaults = NODE_DEFAULTS[shape];
    const normalized: DiagramNode = {
      id: node.id,
      kind: "shape",
      shape,
      label: typeof node.label === "string" ? node.label : "",
      x: isFiniteNumber(node.x) ? node.x : 0,
      y: isFiniteNumber(node.y) ? node.y : 0,
      w: isFiniteNumber(node.w) && node.w > 0 ? node.w : defaults.w,
      h: isFiniteNumber(node.h) && node.h > 0 ? node.h : defaults.h,
    };
    if (node.style && typeof node.style === "object" && !Array.isArray(node.style)) {
      normalized.style = node.style as Record<string, unknown>;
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
const styleSchema = z.record(z.string(), z.unknown());
const expectedRevSchema = z.number().int().min(1);
const gifAssetIdSchema = z.union([z.string().min(1).max(128), z.null()]).optional();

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
    shape: z.enum(NODE_SHAPES).optional(),
    kind: z.enum(NODE_SHAPES).optional(),
    label: labelSchema.optional(),
    x: finiteSchema.optional(),
    y: finiteSchema.optional(),
    w: widthSchema.optional(),
    h: heightSchema.optional(),
    style: styleSchema.optional(),
    gifAssetId: gifAssetIdSchema,
    gifPlacement: z.enum(NODE_GIF_PLACEMENTS).optional(),
  })
  .strict();

const addNodesBodySchema = z
  .object({
    nodes: z.array(nodeAddSchema).min(1).max(100),
    expected_rev: expectedRevSchema.optional(),
  })
  .strict();

const nodePatchSchema = z
  .object({
    label: labelSchema.optional(),
    shape: z.enum(NODE_SHAPES).optional(),
    kind: z.enum(NODE_SHAPES).optional(),
    style: styleSchema.optional(),
    x: finiteSchema.optional(),
    y: finiteSchema.optional(),
    w: widthSchema.optional(),
    h: heightSchema.optional(),
    gifAssetId: gifAssetIdSchema,
    gifPlacement: z.enum(NODE_GIF_PLACEMENTS).optional(),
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
  .strict();

const edgeAddSchema = z
  .object({
    id: elementIdSchema().optional(),
    from: z.string().min(1),
    to: z.string().min(1),
    label: labelSchema.optional(),
    style: z.enum(EDGE_STYLES).optional(),
    arrow: z.enum(EDGE_ARROWS).optional(),
    routing: z.enum(EDGE_ROUTINGS).optional(),
    gifAssetId: gifAssetIdSchema,
    gifPlacement: z.enum(EDGE_GIF_PLACEMENTS).optional(),
  })
  .strict();

const connectEdgesBodySchema = z
  .object({
    edges: z.array(edgeAddSchema).min(1).max(100),
    expected_rev: expectedRevSchema.optional(),
  })
  .strict();

const edgePatchSchema = z
  .object({
    label: labelSchema.optional(),
    style: z.enum(EDGE_STYLES).optional(),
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
  .strict();

const deleteElementsBodySchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(100),
    dry_run: z.boolean().optional(),
    expected_rev: expectedRevSchema.optional(),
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
    expected_rev: expectedRevSchema.optional(),
  })
  .strict();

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
  const stored = readAssetBytes(db, assetId);
  const magic =
    stored && stored.bytes.length >= 6 ? String.fromCharCode(...stored.bytes.subarray(0, 6)) : "";
  if (magic !== "GIF87a" && magic !== "GIF89a") {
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
  const graph = parseStoredGraph(row.graph_json);
  const mermaid = generateMermaid(graph);
  return {
    id: row.id,
    card_id: row.node_id,
    board_id: card.board_id,
    diagram_type: row.diagram_type as DiagramType,
    title: typeof body.text === "string" ? body.text : "",
    rev: row.rev,
    graph,
    mermaid,
    source_text: mermaid,
    source_lang: row.source_lang,
    source_hash: hashSource(mermaid),
    theme: parseJsonObject(row.theme_json),
    layout: { mode: "manual" },
  };
}

/** Read one diagram by diagram id or Diagram Card id. */
export function getDiagram(db: Database, diagramId: string): DiagramDto | null {
  const row = selectDiagramRow(db, diagramId);
  if (!row) return null;
  return toDiagramDto(db, row);
}

function loadNativeRow(db: Database, diagramId: string): DiagramRow {
  const row = selectDiagramRow(db, diagramId);
  if (!row) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
  if (!isNativeDiagramType(row.diagram_type)) {
    throw new CardError("invalid", `Diagram type "${row.diagram_type}" is not supported natively.`);
  }
  return row;
}

function assertExpectedRev(row: DiagramRow, expected: number | undefined): void {
  if (expected !== undefined && row.rev !== expected) {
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

function persistGraph(
  db: Database,
  row: DiagramRow,
  graph: DiagramGraph,
  nextRev: number,
): DiagramRow {
  const mermaid = generateMermaid(graph);
  const graphJson = JSON.stringify(graph);
  db.query(
    "UPDATE diagrams SET graph_json = ?, source_text = ?, source_hash = ?, rev = ? WHERE id = ?",
  ).run(graphJson, mermaid, hashSource(mermaid), nextRev, row.id);
  return {
    ...row,
    graph_json: graphJson,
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
    const mermaid = generateMermaid(graph);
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

/** Add basic nodes to a diagram in one transaction; ids are stable and Mermaid-safe. */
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
      if (input.shape !== undefined && input.kind !== undefined && input.shape !== input.kind) {
        throw new CardError("invalid", "shape and kind must match when both are given.");
      }
      const shape: NodeShape = input.shape ?? input.kind ?? "box";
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
      const defaults = NODE_DEFAULTS[shape];
      const w = input.w ?? defaults.w;
      const h = input.h ?? defaults.h;
      const position = autoPlace(graph, w);
      const node: DiagramNode = {
        id,
        kind: "shape",
        shape,
        label: input.label ?? "",
        x: input.x ?? position.x,
        y: input.y ?? position.y,
        w,
        h,
      };
      if (input.style !== undefined) node.style = input.style;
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

/** Edit labels, shapes, styles, positions and sizes of existing diagram nodes. */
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
    assertExpectedRev(row, body.expected_rev);
    for (const item of body.nodes) assertExpectedRev(row, item.expected_rev);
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
      if (patch.shape !== undefined && patch.kind !== undefined && patch.shape !== patch.kind) {
        throw new CardError("invalid", "shape and kind must match when both are given.");
      }
      const shape = patch.shape ?? patch.kind;
      if (shape !== undefined) node.shape = shape;
      if (patch.label !== undefined) node.label = patch.label;
      if (patch.style !== undefined) node.style = { ...(node.style ?? {}), ...patch.style };
      if (patch.x !== undefined) node.x = patch.x;
      if (patch.y !== undefined) node.y = patch.y;
      if (patch.w !== undefined) node.w = patch.w;
      if (patch.h !== undefined) node.h = patch.h;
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

/** Connect existing nodes with styled, routed, labelled edges. */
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
    const nodeIds = new Set(graph.nodes.map((node) => node.id));
    const used = collectElementIds(graph);
    const added: DiagramEdge[] = [];
    for (const input of body.edges) {
      if (input.from === input.to) {
        throw new CardError("invalid", "An edge cannot connect a node to itself.");
      }
      if (!nodeIds.has(input.from)) {
        throw new CardError(
          "not_found",
          `Node ${input.from} was not found in diagram ${diagramId}.`,
        );
      }
      if (!nodeIds.has(input.to)) {
        throw new CardError("not_found", `Node ${input.to} was not found in diagram ${diagramId}.`);
      }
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
          if (input.style !== undefined) existing.style = input.style;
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
        style: input.style ?? "solid",
        arrow: input.arrow ?? "forward",
        routing: input.routing ?? "elbow",
      };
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

/** Edit label, solid/dashed style, arrow direction and routing of diagram edges. */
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
    assertExpectedRev(row, body.expected_rev);
    for (const item of body.edges) assertExpectedRev(row, item.expected_rev);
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
      if (patch.style !== undefined) edge.style = patch.style;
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

/** Snapshot helper re-exported for callers that build diagram change patches. */
export type DiagramSnapshot = RowSnapshot;
