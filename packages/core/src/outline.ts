import type { Database } from "bun:sqlite";
import type { CardStatus } from "./cardProperties";
import { getBoard } from "./boards";
import { type CardDto, getCard, type CardKind } from "./cards";
import { type CardGraph, type EdgeStyle, getCardGraph, listEdges } from "./edges";
import type { GardenStore } from "./store";
import type { BoardDetail, BoardSummary, BoardType, Space } from "./types";

export const OUTLINE_TITLE_MAX_LENGTH = 80;
export const OUTLINE_SNIPPET_MAX_LENGTH = 160;
export const SUBGRAPH_DEFAULT_DEPTH = 1;
export const SUBGRAPH_MAX_DEPTH = 2;

export type UnderstandingErrorCode = "invalid" | "not_found";

/** Structured error for compact Board reads; the daemon maps the code to an HTTP status. */
export class UnderstandingError extends Error {
  readonly code: UnderstandingErrorCode;

  constructor(code: UnderstandingErrorCode, message: string) {
    super(message);
    this.name = "UnderstandingError";
    this.code = code;
  }
}

export interface CardSummary {
  title: string;
  snippet: string;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Compact title and snippet for one Card. Never returns the full body. */
export function summarizeCard(card: CardDto): CardSummary {
  if (card.kind === "chart") {
    const label = card.body.columns?.[0];
    const value = card.body.columns?.[1];
    const title = label && value ? `${label} / ${value}` : "chart";
    const rows = card.body.rows ?? [];
    const leading = rows
      .slice(0, 3)
      .map((row) => `${row.label}: ${row.value}`)
      .join(", ");
    const suffix = rows.length > 3 ? ", …" : "";
    const detail = leading ? ` · ${leading}${suffix}` : "";
    return {
      title: truncate(collapseWhitespace(title), OUTLINE_TITLE_MAX_LENGTH),
      snippet: truncate(
        collapseWhitespace(`${rows.length} rows${detail}`),
        OUTLINE_SNIPPET_MAX_LENGTH,
      ),
    };
  }
  const text = card.body.text ?? "";
  const collapsed = collapseWhitespace(text);
  const firstLine = collapseWhitespace(text.split(/\r?\n/).find((line) => line.trim()) ?? "");
  const filename = collapseWhitespace(card.body.filename ?? "");
  let title = firstLine || filename;
  if (!title)
    title = card.kind === "portal" ? "Portal" : card.kind === "frame" ? "Frame" : card.kind;
  let snippet = collapsed;
  if (!snippet && filename) snippet = filename;
  return {
    title: truncate(title, OUTLINE_TITLE_MAX_LENGTH),
    snippet: truncate(snippet, OUTLINE_SNIPPET_MAX_LENGTH),
  };
}

interface DiagramRow {
  id: string;
  node_id: string;
  diagram_type: string;
  source_lang: string;
  source_text: string;
  graph_json: string;
  theme_json: string;
  rev: number;
}

const DIAGRAM_COLUMNS =
  "id, node_id, diagram_type, source_lang, source_text, graph_json, theme_json, rev";

function parseJsonObject(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Malformed stored graph JSON falls back to an empty object.
  }
  return {};
}

function graphLists(graphJson: string): { nodes: unknown[]; edges: unknown[] } {
  const graph = parseJsonObject(graphJson);
  return {
    nodes: Array.isArray(graph.nodes) ? graph.nodes : [],
    edges: Array.isArray(graph.edges) ? graph.edges : [],
  };
}

export interface DiagramSummary {
  id: string;
  node_id: string;
  diagram_type: string;
  source_lang: string;
  node_count: number;
  edge_count: number;
  rev: number;
}

export interface DiagramDetail {
  id: string;
  diagram_type: string;
  source_lang: string;
  source_text: string;
  graph: Record<string, unknown>;
  theme: Record<string, unknown>;
  rev: number;
}

function diagramRowsForBoard(db: Database, boardId: string): DiagramRow[] {
  return db
    .query<DiagramRow, [string]>(
      `SELECT d.id, d.node_id, d.diagram_type, d.source_lang, d.source_text, d.graph_json,
              d.theme_json, d.rev
         FROM diagrams d
         JOIN nodes n ON n.id = d.node_id
        WHERE n.board_id = ?
        ORDER BY d.rowid ASC`,
    )
    .all(boardId);
}

/** Read the existing diagrams table generically: id, type and graph counts per diagram row. */
export function listDiagramSummaries(db: Database, boardId: string): DiagramSummary[] {
  return diagramRowsForBoard(db, boardId).map((row) => {
    const lists = graphLists(row.graph_json);
    return {
      id: row.id,
      node_id: row.node_id,
      diagram_type: row.diagram_type,
      source_lang: row.source_lang,
      node_count: lists.nodes.length,
      edge_count: lists.edges.length,
      rev: row.rev,
    };
  });
}

export interface OutlineBoard {
  id: string;
  space: Space;
  type: BoardType;
  title: string;
  status: "active" | "archived";
  temporary: boolean;
  temp_until: string | null;
  sort_order: number;
  rev: number;
  card_count: number;
  updated_at: string;
}

export interface OutlineCard {
  id: string;
  board_id: string;
  kind: CardKind;
  title: string;
  snippet: string;
  status: CardStatus | null;
  tags: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  parent_id: string | null;
  rev: number;
  edge_count: { outgoing: number; incoming: number; total: number };
  diagram_id: string | null;
}

export interface OutlineFrame {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  card_ids: string[];
}

export interface BoardOutline {
  board: OutlineBoard;
  frames: OutlineFrame[];
  cards: OutlineCard[];
  diagrams: DiagramSummary[];
  edge_count: number;
  counts: { cards: number; frames: number; edges: number; diagrams: number };
}

function outlineBoard(board: BoardSummary): OutlineBoard {
  return {
    id: board.id,
    space: board.space,
    type: board.type,
    title: board.title,
    status: board.status,
    temporary: board.temporary,
    temp_until: board.temp_until,
    sort_order: board.sort_order,
    rev: board.rev,
    card_count: board.card_count,
    updated_at: board.updated_at,
  };
}

/** Compact Board map: Frames, Card summaries with counts, diagram summaries, no full bodies. */
export function buildBoardOutline(detail: BoardDetail, db: Database): BoardOutline {
  const edgeCounts = new Map<string, { outgoing: number; incoming: number; total: number }>();
  const ensure = (id: string) => {
    let counts = edgeCounts.get(id);
    if (!counts) {
      counts = { outgoing: 0, incoming: 0, total: 0 };
      edgeCounts.set(id, counts);
    }
    return counts;
  };
  for (const card of detail.cards) ensure(card.id);
  for (const edge of detail.edges) {
    ensure(edge.from_id).outgoing += 1;
    ensure(edge.from_id).total += 1;
    ensure(edge.to_id).incoming += 1;
    ensure(edge.to_id).total += 1;
  }

  const diagrams = listDiagramSummaries(db, detail.board.id);
  const diagramIdByNode = new Map<string, string>();
  for (const diagram of diagrams) {
    if (!diagramIdByNode.has(diagram.node_id)) {
      diagramIdByNode.set(diagram.node_id, diagram.id);
    }
  }

  const cards: OutlineCard[] = detail.cards.map((card) => {
    const { title, snippet } = summarizeCard(card);
    return {
      id: card.id,
      board_id: card.board_id,
      kind: card.kind,
      title,
      snippet,
      status: card.status,
      tags: [...card.tags],
      x: card.x,
      y: card.y,
      w: card.w,
      h: card.h,
      rot: card.rot,
      parent_id: card.parent_id,
      rev: card.rev,
      edge_count: { ...(edgeCounts.get(card.id) ?? { outgoing: 0, incoming: 0, total: 0 }) },
      diagram_id: diagramIdByNode.get(card.id) ?? null,
    };
  });

  const frames: OutlineFrame[] = detail.cards
    .filter((card) => card.kind === "frame")
    .map((frame) => ({
      id: frame.id,
      title: summarizeCard(frame).title,
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
      card_ids: detail.cards.filter((card) => card.parent_id === frame.id).map((card) => card.id),
    }));

  return {
    board: outlineBoard(detail.board),
    frames,
    cards,
    diagrams,
    edge_count: detail.edges.length,
    counts: {
      cards: cards.length,
      frames: frames.length,
      edges: detail.edges.length,
      diagrams: diagrams.length,
    },
  };
}

export function getBoardOutline(
  store: GardenStore,
  gardenId: string,
  boardId: string,
): BoardOutline | null {
  const detail = getBoard(store, gardenId, boardId, { touch: false });
  if (!detail) return null;
  return buildBoardOutline(detail, store.database);
}

export interface CardDetail extends CardGraph {
  diagram: DiagramDetail | null;
}

/** Full Card read for one Garden: graph plus its diagram row when the stored data has one. */
export function getCardDetail(db: Database, cardId: string): CardDetail | null {
  const graph = getCardGraph(db, cardId);
  if (!graph) return null;
  const row = db
    .query<DiagramRow, [string]>(
      `SELECT ${DIAGRAM_COLUMNS} FROM diagrams WHERE node_id = ? ORDER BY rowid ASC LIMIT 1`,
    )
    .get(cardId);
  const diagram: DiagramDetail | null = row
    ? {
        id: row.id,
        diagram_type: row.diagram_type,
        source_lang: row.source_lang,
        source_text: row.source_text,
        graph: parseJsonObject(row.graph_json),
        theme: parseJsonObject(row.theme_json),
        rev: row.rev,
      }
    : null;
  return { ...graph, diagram };
}

export interface SubgraphNode {
  id: string;
  board_id: string;
  kind: CardKind;
  title: string;
  snippet: string;
  status: CardStatus | null;
  tags: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  parent_id: string | null;
  rev: number;
}

export interface SubgraphEdge {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  style: EdgeStyle;
  rev: number;
}

export interface SubgraphDiagram {
  id: string;
  node_id: string;
  diagram_type: string;
  source_lang: string;
  nodes: unknown[];
  edges: unknown[];
  rev: number;
}

export interface CardSubgraph {
  start_id: string;
  depth: number;
  nodes: SubgraphNode[];
  edges: SubgraphEdge[];
  diagrams: SubgraphDiagram[];
  counts: { nodes: number; edges: number; diagrams: number };
}

function parseDepth(raw: unknown): number {
  if (raw === undefined || raw === null) return SUBGRAPH_DEFAULT_DEPTH;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > SUBGRAPH_MAX_DEPTH) {
    throw new UnderstandingError("invalid", "depth must be 1 or 2.");
  }
  return raw;
}

/** Connected Cards and induced edges within `depth` hops. Diagram Cards include their graph. */
export function getCardSubgraph(
  db: Database,
  cardId: string,
  rawDepth?: unknown,
): CardSubgraph | null {
  const depth = parseDepth(rawDepth);
  const start = getCard(db, cardId);
  if (!start) return null;
  const boardId = start.board_id;
  const boardEdges = listEdges(db, boardId);
  const adjacency = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    const list = adjacency.get(from);
    if (!list) adjacency.set(from, [to]);
    else if (!list.includes(to)) list.push(to);
  };
  for (const edge of boardEdges) {
    link(edge.from_id, edge.to_id);
    link(edge.to_id, edge.from_id);
  }

  const visited = new Set<string>([cardId]);
  const order: string[] = [cardId];
  let frontier: string[] = [cardId];
  for (let hop = 0; hop < depth; hop += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const neighbour of adjacency.get(id) ?? []) {
        if (visited.has(neighbour)) continue;
        visited.add(neighbour);
        order.push(neighbour);
        next.push(neighbour);
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }

  const nodes: SubgraphNode[] = [];
  for (const id of order) {
    const card = getCard(db, id);
    if (!card) continue;
    const { title, snippet } = summarizeCard(card);
    nodes.push({
      id: card.id,
      board_id: card.board_id,
      kind: card.kind,
      title,
      snippet,
      status: card.status,
      tags: [...card.tags],
      x: card.x,
      y: card.y,
      w: card.w,
      h: card.h,
      rot: card.rot,
      parent_id: card.parent_id,
      rev: card.rev,
    });
  }

  const edges: SubgraphEdge[] = boardEdges
    .filter((edge) => visited.has(edge.from_id) && visited.has(edge.to_id))
    .map((edge) => ({
      id: edge.id,
      board_id: edge.board_id,
      from_id: edge.from_id,
      to_id: edge.to_id,
      label: edge.label,
      style: edge.style,
      rev: edge.rev,
    }));

  const diagrams: SubgraphDiagram[] = diagramRowsForBoard(db, boardId)
    .filter((row) => visited.has(row.node_id))
    .map((row) => {
      const lists = graphLists(row.graph_json);
      return {
        id: row.id,
        node_id: row.node_id,
        diagram_type: row.diagram_type,
        source_lang: row.source_lang,
        nodes: lists.nodes,
        edges: lists.edges,
        rev: row.rev,
      };
    });

  return {
    start_id: cardId,
    depth,
    nodes,
    edges,
    diagrams,
    counts: { nodes: nodes.length, edges: edges.length, diagrams: diagrams.length },
  };
}
