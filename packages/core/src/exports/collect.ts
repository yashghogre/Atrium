import type { Database } from "bun:sqlite";
import { type AssetMetaDto, readAssetMeta } from "../assets";
import { type CardDto, listCards } from "../cards";
import { type DiagramGraph, getDiagram, type DiagramType } from "../diagrams";
import type { DiagramTheme } from "../diagramStyle";
import { type EdgeDto, listEdges } from "../edges";
import { iconDataForNames } from "../icons";
import type { BoardType, Space } from "../types";
import type { IconGlyphData } from "../diagramRender";

/** Read-only Board header used by exporters; never touches Temporary Board expiry. */
export interface ExportBoardInfo {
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
  created_at: string;
  updated_at: string;
}

export interface ExportDiagram {
  id: string;
  card_id: string;
  diagram_type: DiagramType;
  title: string;
  read_only: boolean;
  graph: DiagramGraph;
  mermaid: string;
  theme: DiagramTheme;
  icons: Record<string, IconGlyphData>;
}

export interface ExportBoard {
  info: ExportBoardInfo;
  cards: CardDto[];
  edges: EdgeDto[];
  diagrams: ExportDiagram[];
  /** Metadata for every Asset referenced by a Card or diagram Decoration on this Board. */
  assets: Map<string, AssetMetaDto>;
}

export interface ExportGardenSnapshot {
  /** Absent when a Board is exported without its Garden registry record. */
  garden: { id: string; name: string } | null;
  boards: ExportBoard[];
  assetIds: string[];
  boardTitles: Map<string, string>;
}

interface BoardRow {
  id: string;
  space: string;
  type: string;
  title: string;
  status: string;
  temp_until: string | null;
  sort_order: number;
  rev: number;
  card_count: number;
  created_at: string;
  updated_at: string;
}

const BOARD_COLUMNS = `b.id, b.space, b.type, b.title, b.status, b.temp_until, b.sort_order,
       b.rev, b.created_at, b.updated_at,
       (SELECT COUNT(*) FROM nodes n WHERE n.board_id = b.id) AS card_count`;

const SPACE_ORDER = `CASE b.space
    WHEN 'map' THEN 0 WHEN 'brain' THEN 1 WHEN 'work' THEN 2
    WHEN 'inbox' THEN 3 ELSE 4 END`;

function toBoardInfo(row: BoardRow): ExportBoardInfo {
  return {
    id: row.id,
    space: row.space as Space,
    type: row.type as BoardType,
    title: row.title,
    status: row.status === "archived" ? "archived" : "active",
    temporary: row.temp_until !== null,
    temp_until: row.temp_until,
    sort_order: row.sort_order,
    rev: row.rev,
    card_count: row.card_count,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** List Boards straight from SQLite in sidebar order; expired Temporary Boards are not swept. */
export function readExportBoards(db: Database, boardId?: string): ExportBoardInfo[] {
  if (boardId !== undefined) {
    const row = db
      .query<BoardRow, [string]>(`SELECT ${BOARD_COLUMNS} FROM boards b WHERE b.id = ?`)
      .get(boardId);
    return row ? [toBoardInfo(row)] : [];
  }
  const rows = db
    .query<BoardRow, []>(
      `SELECT ${BOARD_COLUMNS} FROM boards b ORDER BY ${SPACE_ORDER}, b.sort_order ASC, b.created_at ASC, b.id ASC`,
    )
    .all();
  return rows.map(toBoardInfo);
}

export function readBoardTitles(db: Database): Map<string, string> {
  const rows = db.query<{ id: string; title: string }, []>("SELECT id, title FROM boards").all();
  return new Map(rows.map((row) => [row.id, row.title]));
}

function diagramIdsForBoard(db: Database, boardId: string): string[] {
  return db
    .query<{ id: string }, [string]>(
      `SELECT d.id AS id FROM diagrams d
         JOIN nodes n ON n.id = d.node_id
        WHERE n.board_id = ?
        ORDER BY n.z ASC, n.id ASC`,
    )
    .all(boardId)
    .map((row) => row.id);
}

function referencedAssetIds(cards: CardDto[], diagrams: ExportDiagram[]): string[] {
  const ids = new Set<string>();
  for (const card of cards) {
    if (typeof card.body.asset_id === "string" && card.body.asset_id.length > 0) {
      ids.add(card.body.asset_id);
    }
  }
  for (const diagram of diagrams) {
    for (const node of diagram.graph.nodes) {
      if (node.gifAssetId) ids.add(node.gifAssetId);
    }
    for (const edge of diagram.graph.edges) {
      if (edge.gifAssetId) ids.add(edge.gifAssetId);
    }
  }
  return [...ids].sort();
}

function collectBoard(db: Database, info: ExportBoardInfo): ExportBoard {
  const cards = listCards(db, info.id);
  const edges = listEdges(db, info.id);
  const diagrams: ExportDiagram[] = [];
  for (const diagramId of diagramIdsForBoard(db, info.id)) {
    const diagram = getDiagram(db, diagramId);
    if (!diagram) continue;
    const iconNames = diagram.graph.nodes
      .map((node) => node.icon)
      .filter((icon): icon is string => typeof icon === "string" && icon.length > 0);
    diagrams.push({
      id: diagram.id,
      card_id: diagram.card_id,
      diagram_type: diagram.diagram_type,
      title: diagram.title,
      read_only: diagram.read_only,
      graph: diagram.graph,
      mermaid: diagram.mermaid,
      theme: diagram.theme,
      icons: iconDataForNames(db, iconNames),
    });
  }
  const assets = new Map<string, AssetMetaDto>();
  for (const assetId of referencedAssetIds(cards, diagrams)) {
    const meta = readAssetMeta(db, assetId);
    if (meta) assets.set(assetId, meta);
  }
  return { info, cards, edges, diagrams, assets };
}

/**
 * Collect a read-only snapshot of one Board or a whole Garden for static exports.
 * Performs SELECTs only: no Board touch, no Temporary expiry, no revisions, no change rows.
 */
export function collectExportSnapshot(
  db: Database,
  garden: { id: string; name: string } | null,
  options: { boardId?: string } = {},
): ExportGardenSnapshot | null {
  const infos = readExportBoards(db, options.boardId);
  if (options.boardId !== undefined && infos.length === 0) return null;
  const boards = infos.map((info) => collectBoard(db, info));
  const assetSet = new Set<string>();
  for (const board of boards) {
    for (const assetId of board.assets.keys()) assetSet.add(assetId);
  }
  return {
    garden,
    boards,
    assetIds: [...assetSet].sort(),
    boardTitles: readBoardTitles(db),
  };
}
