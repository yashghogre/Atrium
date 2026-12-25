import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { boardExists, CARD_DIMENSIONS, type CardDto, CardError, getCard } from "./cards";
import { layoutDiagramGraph } from "./diagramLayout";
import { type DiagramTheme, styleColorValue } from "./diagramStyle";
import {
  CONNECTABLE_NODE_KINDS,
  type DiagramDto,
  type DiagramEdge,
  type DiagramGraph,
  type DiagramNode,
  type DiagramRow,
  type DiagramType,
  EDGE_GIF_PLACEMENTS,
  ELEMENT_ID_RE,
  getDiagram,
  loadNativeRow,
  NODE_DEFAULTS,
  NODE_GIF_PLACEMENTS,
  NODE_KIND_DEFAULTS,
  type NodeShape,
  parseStoredGraph,
  parseStoredTheme,
  persistGraph,
  validateNodeContent,
  validateParentLink,
} from "./diagrams";
import { assertGardenWritable } from "./gardenSettings";
import {
  type Actor,
  type ChangeEventData,
  type ChangeRecord,
  entityItem,
  eventForChange,
  PERSON_ACTOR,
  recordChange,
  snapshotCard,
  snapshotDiagram,
  updatedByFor,
} from "./history";
import { generateMermaid, projectedNodeLabel } from "./mermaid";
import {
  classifyMermaidSource,
  MermaidParseError,
  type ParsedEdgeOverride,
  type ParsedMermaidEdge,
  type ParsedMermaidFlowchart,
  type ParsedMermaidNode,
  parseNativeMermaid,
  validateReadOnlyMermaid,
} from "./mermaidParse";

const applyBodySchema = z
  .object({
    source: z.string().min(1).max(100_000),
    expected_rev: z.number().int().min(1),
  })
  .strict();

const importBodySchema = z
  .object({
    source: z.string().min(1).max(100_000),
    title: z.string().max(200).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
  })
  .strict();

const DEFAULT_DIAGRAM_TITLE = "Untitled diagram";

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

function hashSource(source: string): string {
  return createHash("sha256").update(source).digest("hex");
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

function nextElementId(prefix: string, used: Set<string>): string {
  let index = 1;
  while (used.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  const leftKeys = Object.keys(left as Record<string, unknown>);
  const rightKeys = Object.keys(right as Record<string, unknown>);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.hasOwn(right, key) &&
      deepEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
  );
}

function sameColor(existing: unknown, parsed: string): boolean {
  if (typeof existing !== "string") return false;
  const left = styleColorValue(existing) ?? existing.trim();
  const right = styleColorValue(parsed) ?? parsed.trim();
  return left.toLowerCase() === right.toLowerCase();
}

const NODE_STYLE_KEYS = ["fill", "stroke", "text", "color", "dashed"] as const;
const EDGE_OVERRIDE_KEYS = ["color", "stroke", "width"] as const;

/** Merge Mermaid-representable node style keys, preserving untouched tokens and unknown keys. */
function mergeNodeStyle(
  existing: Record<string, unknown> | undefined,
  parsed: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const result: Record<string, unknown> = {};
  if (existing) {
    for (const [key, value] of Object.entries(existing)) {
      if (!(NODE_STYLE_KEYS as readonly string[]).includes(key)) result[key] = value;
    }
  }
  const next = parsed ?? {};
  if (typeof next.fill === "string") {
    result.fill = sameColor(existing?.fill, next.fill) ? existing?.fill : next.fill;
  }
  if (typeof next.stroke === "string") {
    result.stroke = sameColor(existing?.stroke, next.stroke) ? existing?.stroke : next.stroke;
  }
  if (typeof next.color === "string") {
    if (sameColor(existing?.text ?? existing?.color, next.color)) {
      if (typeof existing?.text === "string") result.text = existing.text;
      else if (typeof existing?.color === "string") result.color = existing.color;
      else result.color = next.color;
    } else {
      result.color = next.color;
    }
  }
  if (next.dashed === true) {
    result.dashed = existing?.dashed === true ? existing.dashed : true;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Merge Mermaid linkStyle overrides, preserving untouched color tokens and unknown keys. */
function mergeEdgeOverride(
  existing: Record<string, unknown> | undefined,
  parsed: ParsedEdgeOverride | undefined,
): Record<string, unknown> | undefined {
  const result: Record<string, unknown> = {};
  if (existing) {
    for (const [key, value] of Object.entries(existing)) {
      if (!(EDGE_OVERRIDE_KEYS as readonly string[]).includes(key)) result[key] = value;
    }
  }
  if (parsed?.stroke !== undefined) {
    const existingKey =
      existing && typeof existing.stroke === "string"
        ? "stroke"
        : existing && typeof existing.color === "string"
          ? "color"
          : "color";
    const existingValue = existing?.[existingKey];
    result[existingKey] = sameColor(existingValue, parsed.stroke) ? existingValue : parsed.stroke;
  }
  if (parsed?.width !== undefined) {
    result.width = existing?.width === parsed.width ? existing.width : parsed.width;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function defaultSizeFor(
  kind: ParsedMermaidNode["kind"],
  shape: NodeShape | undefined,
  iconHeight: number | undefined,
): { w: number; h: number } {
  if (kind === "group") return NODE_KIND_DEFAULTS.group;
  if (kind === "icon") {
    return {
      w: NODE_KIND_DEFAULTS.icon.w,
      h: iconHeight ?? NODE_KIND_DEFAULTS.icon.h,
    };
  }
  return NODE_DEFAULTS[shape ?? "box"];
}

function buildNewNode(parsed: ParsedMermaidNode): DiagramNode {
  const size = defaultSizeFor(parsed.kind, parsed.shape, parsed.iconHeight);
  const node: DiagramNode = {
    id: parsed.id,
    kind: parsed.kind,
    label: parsed.label,
    x: 40,
    y: 40,
    w: size.w,
    h: size.h,
  };
  if (parsed.kind === "shape") node.shape = parsed.shape ?? "box";
  if (parsed.kind === "icon") node.icon = parsed.icon ?? "";
  if (parsed.parentId !== undefined) node.parentId = parsed.parentId;
  if (parsed.style && Object.keys(parsed.style).length > 0) node.style = { ...parsed.style };
  return node;
}

/** Merge a parsed Mermaid node onto an existing node, keeping positions and non-Mermaid data. */
function mergeNode(existing: DiagramNode, parsed: ParsedMermaidNode): DiagramNode {
  const next: DiagramNode = { ...existing };
  if (parsed.kind === "group") {
    if (existing.kind === "group") {
      if (parsed.label !== existing.label) next.label = parsed.label;
    } else {
      const size = defaultSizeFor("group", undefined, undefined);
      next.kind = "group";
      next.label = parsed.label;
      next.w = size.w;
      next.h = size.h;
      delete next.shape;
      delete next.icon;
      delete next.text;
      delete next.items;
    }
  } else if (existing.kind === "group") {
    const size = defaultSizeFor(parsed.kind, parsed.shape, parsed.iconHeight);
    next.kind = parsed.kind;
    next.label = parsed.label;
    next.w = size.w;
    next.h = size.h;
    if (parsed.kind === "icon") {
      next.icon = parsed.icon ?? "";
      delete next.shape;
    } else {
      next.shape = parsed.shape ?? "box";
      delete next.icon;
    }
    delete next.text;
    delete next.items;
  } else if (existing.kind === "note" || existing.kind === "legend") {
    if (parsed.label !== projectedNodeLabel(existing)) {
      next.label = parsed.label;
      delete next.text;
      delete next.items;
    }
  } else {
    if (parsed.kind === "icon") {
      if (existing.kind !== "icon") {
        next.kind = "icon";
        delete next.shape;
      }
      next.icon = parsed.icon ?? existing.icon ?? "";
    } else {
      if (existing.kind === "icon") {
        next.kind = "shape";
        delete next.icon;
      }
      const shape = parsed.shape ?? "box";
      if (next.shape !== shape) next.shape = shape;
    }
    if (parsed.label !== existing.label) next.label = parsed.label;
    if (parsed.kind === "icon" && parsed.iconHeight !== undefined) {
      if (Math.round(next.h) !== Math.round(parsed.iconHeight)) next.h = parsed.iconHeight;
    } else if (parsed.kind === "icon" && existing.kind !== "icon") {
      next.h = NODE_KIND_DEFAULTS.icon.h;
    }
  }
  if (parsed.parentId !== undefined) next.parentId = parsed.parentId;
  else delete next.parentId;
  const style = mergeNodeStyle(existing.style, parsed.style);
  if (style === undefined) delete next.style;
  else next.style = style;
  return next;
}

function mergeEdge(
  existing: DiagramEdge,
  parsed: ParsedMermaidEdge,
  override: ParsedEdgeOverride | undefined,
): DiagramEdge {
  const next: DiagramEdge = { ...existing };
  if (parsed.from !== existing.from) next.from = parsed.from;
  if (parsed.to !== existing.to) next.to = parsed.to;
  if (parsed.label !== existing.label) next.label = parsed.label;
  if (parsed.style !== existing.style) next.style = parsed.style;
  if (parsed.arrow !== existing.arrow) next.arrow = parsed.arrow;
  const mergedOverride = mergeEdgeOverride(existing.override, override);
  if (mergedOverride === undefined) delete next.override;
  else next.override = mergedOverride;
  return next;
}

function autoPlaceNewNodes(
  nodes: DiagramNode[],
  existing: DiagramNode[],
  newIds: Set<string>,
): void {
  if (newIds.size === 0) return;
  const existingBottom = existing.reduce(
    (max, node) => Math.max(max, node.y + node.h),
    Number.NEGATIVE_INFINITY,
  );
  let cursorX = 40;
  let cursorY = existing.length > 0 ? Math.round(existingBottom + 48) : 40;
  let rowHeight = 0;
  const inside = new Map<string, { x: number; y: number; rowHeight: number }>();
  for (const node of nodes) {
    if (!newIds.has(node.id)) continue;
    if (node.parentId) {
      const parent = nodes.find((item) => item.id === node.parentId);
      if (parent) {
        let cursor = inside.get(parent.id);
        if (!cursor) {
          cursor = { x: parent.x + 24, y: parent.y + 44, rowHeight: 0 };
          inside.set(parent.id, cursor);
        }
        if (cursor.x > parent.x + 24 && cursor.x + node.w > parent.x + parent.w - 12) {
          cursor.x = parent.x + 24;
          cursor.y += cursor.rowHeight + 20;
          cursor.rowHeight = 0;
        }
        node.x = Math.round(cursor.x);
        node.y = Math.round(cursor.y);
        cursor.x += node.w + 24;
        cursor.rowHeight = Math.max(cursor.rowHeight, node.h);
        continue;
      }
    }
    if (cursorX > 40 && cursorX + node.w > 760) {
      cursorX = 40;
      cursorY += rowHeight + 32;
      rowHeight = 0;
    }
    node.x = Math.round(cursorX);
    node.y = Math.round(cursorY);
    cursorX += node.w + 40;
    rowHeight = Math.max(rowHeight, node.h);
  }
}

export interface GraphDiff {
  added_nodes: string[];
  removed_nodes: string[];
  updated_nodes: string[];
  added_edges: string[];
  removed_edges: string[];
  updated_edges: string[];
}

interface ApplyBuildResult {
  graph: DiagramGraph;
  theme: DiagramTheme;
  changed: boolean;
  diff: GraphDiff;
}

const EMPTY_DIFF: GraphDiff = {
  added_nodes: [],
  removed_nodes: [],
  updated_nodes: [],
  added_edges: [],
  removed_edges: [],
  updated_edges: [],
};

function validateEdgeEndpoints(nodesById: Map<string, DiagramNode>, edge: DiagramEdge): void {
  if (edge.from === edge.to) {
    throw new CardError("invalid", "An edge cannot connect a node to itself.");
  }
  for (const [role, id] of [
    ["source", edge.from],
    ["target", edge.to],
  ] as const) {
    const node = nodesById.get(id);
    if (!node) {
      throw new CardError(
        "not_found",
        `${role === "source" ? "Node" : "Target node"} ${id} was not found.`,
      );
    }
    if (!(CONNECTABLE_NODE_KINDS as readonly string[]).includes(node.kind)) {
      throw new CardError(
        "invalid",
        `Node ${id} is a ${node.kind} and cannot be connected; edges connect shapes and icons only.`,
      );
    }
  }
}

function buildAppliedGraph(
  db: Database,
  existingGraph: DiagramGraph,
  existingTheme: DiagramTheme,
  parsed: ParsedMermaidFlowchart,
): ApplyBuildResult {
  const existingNodesById = new Map(existingGraph.nodes.map((node) => [node.id, node]));
  const parsedNodeIds = new Set(parsed.nodes.map((node) => node.id));
  const nodes: DiagramNode[] = [];
  const addedNodeIds: string[] = [];
  const updatedNodeIds: string[] = [];
  const removedNodeIds = existingGraph.nodes
    .filter((node) => !parsedNodeIds.has(node.id))
    .map((node) => node.id);

  for (const parsedNode of parsed.nodes) {
    const existing = existingNodesById.get(parsedNode.id);
    if (existing) {
      const merged = mergeNode(existing, parsedNode);
      if (!deepEqual(merged, existing)) updatedNodeIds.push(merged.id);
      nodes.push(merged);
    } else {
      nodes.push(buildNewNode(parsedNode));
      addedNodeIds.push(parsedNode.id);
    }
  }
  const graphForParents: DiagramGraph = { nodes, edges: [] };
  for (const node of nodes) {
    try {
      validateNodeContent(db, node);
      validateParentLink(graphForParents, node);
    } catch (error) {
      if (error instanceof CardError) {
        throw new CardError(error.code, `Node ${node.id}: ${error.message}`);
      }
      throw error;
    }
  }
  const nodesById = new Map(nodes.map((node) => [node.id, node]));

  const existingEdgesById = new Map(existingGraph.edges.map((edge) => [edge.id, edge]));
  const usedExistingEdgeIds = new Set<string>();
  interface EdgeMatch {
    existing?: DiagramEdge;
    newId?: string;
    parsed: ParsedMermaidEdge;
    index: number;
  }
  const matches: EdgeMatch[] = new Array(parsed.edges.length);
  const explicitNewIds = new Set<string>();
  for (let index = 0; index < parsed.edges.length; index += 1) {
    const edge = parsed.edges[index] as ParsedMermaidEdge;
    if (!edge.explicitId) continue;
    if (nodesById.has(edge.explicitId)) {
      throw new CardError(
        "invalid",
        `Line ${edge.line}: edge id "${edge.explicitId}" conflicts with a node id.`,
      );
    }
    const existing = existingEdgesById.get(edge.explicitId);
    if (existing) {
      usedExistingEdgeIds.add(existing.id);
      matches[index] = { existing, parsed: edge, index };
    } else {
      explicitNewIds.add(edge.explicitId);
      matches[index] = { newId: edge.explicitId, parsed: edge, index };
    }
  }
  for (let index = 0; index < parsed.edges.length; index += 1) {
    const edge = parsed.edges[index] as ParsedMermaidEdge;
    if (edge.explicitId) continue;
    const candidates = existingGraph.edges.filter(
      (item) => !usedExistingEdgeIds.has(item.id) && item.from === edge.from && item.to === edge.to,
    );
    const exact =
      candidates.find(
        (item) =>
          item.label === edge.label && item.style === edge.style && item.arrow === edge.arrow,
      ) ?? candidates[0];
    if (exact) {
      usedExistingEdgeIds.add(exact.id);
      matches[index] = { existing: exact, parsed: edge, index };
    } else {
      matches[index] = { parsed: edge, index };
    }
  }

  const usedElementIds = new Set<string>([
    ...nodesById.keys(),
    ...usedExistingEdgeIds,
    ...explicitNewIds,
  ]);
  const edges: DiagramEdge[] = [];
  const addedEdgeIds: string[] = [];
  const updatedEdgeIds: string[] = [];
  for (let index = 0; index < parsed.edges.length; index += 1) {
    const match = matches[index] as EdgeMatch;
    const parsedEdge = match.parsed;
    const override = parsed.linkStyles.get(index);
    if (match.existing) {
      const merged = mergeEdge(match.existing, parsedEdge, override);
      try {
        validateEdgeEndpoints(nodesById, merged);
      } catch (error) {
        if (error instanceof CardError) {
          throw new CardError(error.code, `Line ${parsedEdge.line}: ${error.message}`);
        }
        throw error;
      }
      if (!deepEqual(merged, match.existing)) updatedEdgeIds.push(merged.id);
      edges.push(merged);
      continue;
    }
    let id = match.newId;
    if (!id) {
      id = nextElementId("e", usedElementIds);
      usedElementIds.add(id);
    }
    if (!ELEMENT_ID_RE.test(id)) {
      throw new CardError("invalid", `Line ${parsedEdge.line}: invalid edge id "${id}".`);
    }
    const edge: DiagramEdge = {
      id,
      from: parsedEdge.from,
      to: parsedEdge.to,
      label: parsedEdge.label,
      style: parsedEdge.style,
      arrow: parsedEdge.arrow,
      routing: "elbow",
    };
    const mergedOverride = mergeEdgeOverride(undefined, override);
    if (mergedOverride) edge.override = mergedOverride;
    try {
      validateEdgeEndpoints(nodesById, edge);
    } catch (error) {
      if (error instanceof CardError) {
        throw new CardError(error.code, `Line ${parsedEdge.line}: ${error.message}`);
      }
      throw error;
    }
    edges.push(edge);
    addedEdgeIds.push(edge.id);
  }
  const finalEdgeIds = new Set(edges.map((edge) => edge.id));
  const removedEdgeIds = existingGraph.edges
    .filter((edge) => !finalEdgeIds.has(edge.id))
    .map((edge) => edge.id);
  const edgesById = new Map(edges.map((edge) => [edge.id, edge]));

  for (const [id, placement] of parsed.gifPlacements) {
    const node = nodesById.get(id);
    if (node?.gifAssetId && (NODE_GIF_PLACEMENTS as readonly string[]).includes(placement)) {
      node.gifPlacement = placement as DiagramNode["gifPlacement"];
      continue;
    }
    const edge = edgesById.get(id);
    if (edge?.gifAssetId && (EDGE_GIF_PLACEMENTS as readonly string[]).includes(placement)) {
      edge.gifPlacement = placement as DiagramEdge["gifPlacement"];
    }
  }

  const newIds = new Set(addedNodeIds);
  autoPlaceNewNodes(nodes, existingGraph.nodes, newIds);

  const theme: DiagramTheme = {};
  if (parsed.theme.preset !== undefined) theme.preset = parsed.theme.preset;
  if (parsed.theme.typeface !== undefined) theme.typeface = parsed.theme.typeface;
  const graph: DiagramGraph = { nodes, edges };
  const changed = !deepEqual(graph, existingGraph) || !deepEqual(theme, existingTheme);
  return {
    graph,
    theme,
    changed,
    diff: {
      added_nodes: addedNodeIds,
      removed_nodes: removedNodeIds,
      updated_nodes: updatedNodeIds,
      added_edges: addedEdgeIds,
      removed_edges: removedEdgeIds,
      updated_edges: updatedEdgeIds,
    },
  };
}

function buildImportedNativeGraph(
  db: Database,
  parsed: ParsedMermaidFlowchart,
): { graph: DiagramGraph; theme: DiagramTheme } {
  const nodes = parsed.nodes.map((node) => buildNewNode(node));
  const graph: DiagramGraph = { nodes, edges: [] };
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    validateNodeContent(db, node);
    validateParentLink(graph, node);
  }
  const used = new Set(nodes.map((node) => node.id));
  const edges: DiagramEdge[] = [];
  for (let index = 0; index < parsed.edges.length; index += 1) {
    const parsedEdge = parsed.edges[index] as ParsedMermaidEdge;
    let id: string;
    if (parsedEdge.explicitId !== undefined) {
      if (used.has(parsedEdge.explicitId)) {
        throw new CardError(
          "invalid",
          `Line ${parsedEdge.line}: edge id "${parsedEdge.explicitId}" is already used.`,
        );
      }
      id = parsedEdge.explicitId;
    } else {
      id = nextElementId("e", used);
    }
    used.add(id);
    const edge: DiagramEdge = {
      id,
      from: parsedEdge.from,
      to: parsedEdge.to,
      label: parsedEdge.label,
      style: parsedEdge.style,
      arrow: parsedEdge.arrow,
      routing: "elbow",
    };
    const override = mergeEdgeOverride(undefined, parsed.linkStyles.get(index));
    if (override) edge.override = override;
    try {
      validateEdgeEndpoints(nodesById, edge);
    } catch (error) {
      if (error instanceof CardError) {
        throw new CardError(error.code, `Line ${parsedEdge.line}: ${error.message}`);
      }
      throw error;
    }
    edges.push(edge);
  }
  graph.edges = edges;
  const positions = layoutDiagramGraph(graph, { direction: "TB" });
  const byId = new Map(positions.map((position) => [position.id, position]));
  for (const node of graph.nodes) {
    const position = byId.get(node.id);
    if (!position) continue;
    node.x = position.x;
    node.y = position.y;
    if (position.w !== undefined) node.w = position.w;
    if (position.h !== undefined) node.h = position.h;
  }
  const theme: DiagramTheme = {};
  if (parsed.theme.preset !== undefined) theme.preset = parsed.theme.preset;
  if (parsed.theme.typeface !== undefined) theme.typeface = parsed.theme.typeface;
  return { graph, theme };
}

function stripMarkerLine(source: string): string {
  const lines = source.split("\n");
  return lines.filter((line) => !/^%%\s*bpmn\b/i.test(line.trim())).join("\n");
}

function parseOrCardError(parse: () => ParsedMermaidFlowchart): ParsedMermaidFlowchart {
  try {
    return parse();
  } catch (error) {
    if (error instanceof MermaidParseError) throw new CardError("invalid", error.message);
    throw error;
  }
}

export interface ApplyMermaidResult {
  diagram: DiagramDto;
  changed: boolean;
  diff: GraphDiff;
  summary: string;
  change: ChangeRecord | null;
  event: ChangeEventData | null;
}

/**
 * Parse Mermaid, diff by stable node/edge IDs and apply as one change-logged
 * transaction. Untouched node positions and non-Mermaid edge data are kept.
 */
export function applyMermaid(
  db: Database,
  diagramId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): ApplyMermaidResult {
  assertGardenWritable(db);
  const body = parseOrThrow(applyBodySchema, rawInput, "Mermaid apply");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const row = loadNativeRow(db, diagramId);
    assertExpectedRev(row, body.expected_rev);
    const card = db
      .query<{ board_id: string }, [string]>("SELECT board_id FROM nodes WHERE id = ?")
      .get(row.node_id);
    if (!card) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    const source = body.source.replace(/\r\n?/g, "\n").trim();
    if (source.length === 0) throw new CardError("invalid", "Mermaid source is empty.");
    const parsed = parseOrCardError(() => parseNativeMermaid(source));
    const existingGraph = parseStoredGraph(row.graph_json);
    const existingTheme = parseStoredTheme(row.theme_json);
    const built = buildAppliedGraph(db, existingGraph, existingTheme, parsed);
    if (!built.changed) {
      const diagram = getDiagram(db, row.id);
      if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
      return {
        diagram,
        changed: false,
        diff: EMPTY_DIFF,
        summary: "No diagram changes.",
        change: null,
        event: null,
      };
    }
    const before = snapshotDiagram(db, row.id);
    const updatedRow = persistGraph(db, row, built.graph, row.rev + 1, built.theme);
    const after = snapshotDiagram(db, row.id);
    const parts: string[] = [];
    if (built.diff.added_nodes.length > 0)
      parts.push(
        `added ${built.diff.added_nodes.length} node${built.diff.added_nodes.length === 1 ? "" : "s"}`,
      );
    if (built.diff.removed_nodes.length > 0)
      parts.push(
        `removed ${built.diff.removed_nodes.length} node${built.diff.removed_nodes.length === 1 ? "" : "s"}`,
      );
    if (built.diff.updated_nodes.length > 0)
      parts.push(
        `updated ${built.diff.updated_nodes.length} node${built.diff.updated_nodes.length === 1 ? "" : "s"}`,
      );
    if (built.diff.added_edges.length > 0)
      parts.push(
        `added ${built.diff.added_edges.length} edge${built.diff.added_edges.length === 1 ? "" : "s"}`,
      );
    if (built.diff.removed_edges.length > 0)
      parts.push(
        `removed ${built.diff.removed_edges.length} edge${built.diff.removed_edges.length === 1 ? "" : "s"}`,
      );
    if (built.diff.updated_edges.length > 0)
      parts.push(
        `updated ${built.diff.updated_edges.length} edge${built.diff.updated_edges.length === 1 ? "" : "s"}`,
      );
    const summary = `Applied Mermaid changes${parts.length > 0 ? `: ${parts.join(", ")}` : ""}.`;
    const item = entityItem("diagram", row.id, before, after);
    const change = recordChange(db, {
      actor,
      op: "diagrams.mermaid.apply",
      board_id: card.board_id,
      node_id: row.node_id,
      patch: {
        summary,
        items: item ? [item] : [],
        orders: [],
      },
      createdAt: now,
    });
    const event = eventForChange(change);
    const diagram = getDiagram(db, updatedRow.id);
    if (!diagram) throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    return { diagram, changed: true, diff: built.diff, summary, change, event };
  });
}

export interface ImportMermaidResult {
  diagram: DiagramDto;
  card: CardDto;
  change: ChangeRecord;
  event: ChangeEventData;
  summary: string;
}

/**
 * Import Mermaid as a new Diagram Card. flowchart/graph, architecture-beta and
 * %% freeform become editable native diagrams; sequence/er/class/%% bpmn persist
 * the source as read-only Mermaid.
 */
export function importMermaid(
  db: Database,
  boardId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): ImportMermaidResult {
  assertGardenWritable(db);
  const body = parseOrThrow(importBodySchema, rawInput, "Mermaid import");
  let source: string;
  let classified: ReturnType<typeof classifyMermaidSource>;
  try {
    source = body.source.replace(/\r\n?/g, "\n").trim();
    if (source.length === 0) throw new MermaidParseError("Source is empty.", 1);
    classified = classifyMermaidSource(source);
  } catch (error) {
    if (error instanceof MermaidParseError) throw new CardError("invalid", error.message);
    throw error;
  }
  let diagramType: DiagramType;
  let graph: DiagramGraph = { nodes: [], edges: [] };
  let theme: DiagramTheme = {};
  let storedSource = source;
  if (classified.type === "sequence" || classified.type === "er" || classified.type === "class") {
    try {
      validateReadOnlyMermaid(source, classified);
    } catch (error) {
      if (error instanceof MermaidParseError) throw new CardError("invalid", error.message);
      throw error;
    }
    diagramType = classified.type;
  } else if (classified.type === "bpmn") {
    const parsed = parseOrCardError(() => parseNativeMermaid(stripMarkerLine(source)));
    if (parsed.nodes.length === 0) {
      throw new CardError(
        "invalid",
        "BPMN Mermaid source must describe at least one flowchart node.",
      );
    }
    diagramType = "bpmn";
  } else {
    const parsed = parseOrCardError(() => parseNativeMermaid(source));
    diagramType = parsed.diagramType;
    const built = buildImportedNativeGraph(db, parsed);
    graph = built.graph;
    theme = built.theme;
    storedSource = generateMermaid(graph, theme);
  }
  const title = (body.title ?? DEFAULT_DIAGRAM_TITLE).trim() || DEFAULT_DIAGRAM_TITLE;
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
      body.x ?? 0,
      body.y ?? 0,
      dimensions.w,
      dimensions.h,
      (maxRow?.max_z ?? 0) + 1,
      JSON.stringify({ text: title, diagram_type: diagramType }),
      updatedByFor(actor),
      now,
    );
    db.query(
      `INSERT INTO diagrams (
         id, node_id, diagram_type, source_lang, source_text, source_hash, graph_json, theme_json, rev
       ) VALUES (?, ?, ?, 'mermaid', ?, ?, ?, ?, 1)`,
    ).run(
      diagramId,
      cardId,
      diagramType,
      storedSource,
      hashSource(storedSource),
      JSON.stringify(graph),
      JSON.stringify(theme),
    );
    const items = [
      entityItem("card", cardId, null, snapshotCard(db, cardId)),
      entityItem("diagram", diagramId, null, snapshotDiagram(db, diagramId)),
    ].filter((item): item is NonNullable<typeof item> => item !== null);
    const summary = `Imported ${diagramType} Mermaid diagram "${title}".`;
    const change = recordChange(db, {
      actor,
      op: "diagrams.import",
      board_id: boardId,
      node_id: cardId,
      patch: { summary, items, orders: [] },
      createdAt: now,
    });
    const event = eventForChange(change);
    const diagram = getDiagram(db, diagramId);
    const card = getCard(db, cardId);
    if (!diagram || !card) {
      throw new CardError("not_found", `Diagram ${diagramId} was not found.`);
    }
    return { diagram, card, change, event, summary };
  });
}
