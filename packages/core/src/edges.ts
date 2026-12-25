import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { boardExists, CardError, type CardDto, getCard } from "./cards";
import { assertGardenWritable } from "./gardenSettings";
import {
  type Actor,
  type ChangeEventData,
  type ChangeRecord,
  type EntitySnapshot,
  entityItem,
  eventForChange,
  PERSON_ACTOR,
  recordChange,
  type RowSnapshot,
  snapshotEdge,
} from "./history";

export type EdgeLine = "solid" | "dashed";
export type EdgeArrow = "forward" | "back" | "both" | "none";

export interface EdgeStyle {
  line: EdgeLine;
  arrow: EdgeArrow;
}

export interface EdgeDto {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  style: EdgeStyle;
  meta: Record<string, unknown>;
  rev: number;
}

interface EdgeRow {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  style_json: string;
  meta_json: string;
  rev: number;
}

export interface CardGraph {
  card: CardDto;
  edges: EdgeDto[];
  backlinks: EdgeDto[];
  neighbours: CardDto[];
}

const EDGE_COLUMNS = "id, board_id, from_id, to_id, label, style_json, meta_json, rev";

const edgeStyleSchema = z
  .object({
    line: z.enum(["solid", "dashed"]).optional(),
    arrow: z.enum(["forward", "back", "both", "none"]).optional(),
  })
  .strict();

const edgeCreateSchema = z
  .object({
    from_id: z.string().min(1),
    to_id: z.string().min(1),
    label: z.string().max(200).nullable().optional(),
    style: edgeStyleSchema.optional(),
  })
  .strict();

const edgeCreateListSchema = z.array(edgeCreateSchema).min(1).max(100);
const edgeDeleteListSchema = z
  .array(
    z
      .object({
        id: z.string().min(1),
        expected_rev: z.number().int().min(1),
      })
      .strict(),
  )
  .min(1)
  .max(100);

export interface EdgeCreateResult {
  edges: EdgeDto[];
  change: ChangeRecord;
  event: ChangeEventData;
}

export interface EdgeDeleteResult {
  ids: string[];
  summary: string;
  change: ChangeRecord;
  event: ChangeEventData;
}

export interface EdgeDeleteTarget {
  id: string;
  expected_rev: number;
}

export interface EdgeDeletePreview {
  targets: EdgeDeleteTarget[];
  edges: Array<{
    id: string;
    board_id: string;
    from_id: string;
    to_id: string;
    label: string | null;
    rev: number;
  }>;
  counts: { edges: number };
  summary: string;
}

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

function parseObject(json: string): Record<string, unknown> {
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

function parseStyle(json: string): EdgeStyle {
  const raw = parseObject(json);
  const line = raw.line === "dashed" ? "dashed" : "solid";
  const arrow =
    raw.arrow === "back" || raw.arrow === "both" || raw.arrow === "none" ? raw.arrow : "forward";
  return { line, arrow };
}

function toEdgeDto(row: EdgeRow): EdgeDto {
  return {
    id: row.id,
    board_id: row.board_id,
    from_id: row.from_id,
    to_id: row.to_id,
    label: row.label,
    style: parseStyle(row.style_json),
    meta: parseObject(row.meta_json),
    rev: row.rev,
  };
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

export function listEdges(db: Database, boardId: string): EdgeDto[] {
  return db
    .query<EdgeRow, [string]>(
      `SELECT ${EDGE_COLUMNS} FROM edges WHERE board_id = ? ORDER BY rowid ASC`,
    )
    .all(boardId)
    .map(toEdgeDto);
}

export function getEdge(db: Database, edgeId: string): EdgeDto | null {
  const row = db
    .query<EdgeRow, [string]>(`SELECT ${EDGE_COLUMNS} FROM edges WHERE id = ?`)
    .get(edgeId);
  return row ? toEdgeDto(row) : null;
}

/** Create labelled Card-to-Card edges on one Board. All endpoints must be Cards on that Board. */
export interface EdgeCreatePart {
  edges: EdgeDto[];
  items: EntitySnapshot[];
  summary: string;
}

/** Create edges inside the caller's immediate transaction without recording a change row. */
export function createEdgesInTransaction(
  db: Database,
  boardId: string,
  rawEdges: unknown,
): EdgeCreatePart {
  const inputs = parseOrThrow(edgeCreateListSchema, rawEdges, "edges");
  if (!boardExists(db, boardId)) {
    throw new CardError("not_found", `Board ${boardId} was not found.`);
  }
  const nodeBoard = db.query<{ board_id: string }, [string]>(
    "SELECT board_id FROM nodes WHERE id = ?",
  );
  const insert = db.query(
    `INSERT INTO edges (id, board_id, from_id, to_id, label, style_json, meta_json, rev)
     VALUES (?, ?, ?, ?, ?, ?, '{}', 1)`,
  );
  const ids: string[] = [];
  for (const input of inputs) {
    if (input.from_id === input.to_id) {
      throw new CardError("invalid", "An edge cannot connect a Card to itself.");
    }
    const from = nodeBoard.get(input.from_id);
    if (!from) throw new CardError("not_found", `Card ${input.from_id} was not found.`);
    const to = nodeBoard.get(input.to_id);
    if (!to) throw new CardError("not_found", `Card ${input.to_id} was not found.`);
    if (from.board_id !== boardId || to.board_id !== boardId) {
      throw new CardError("invalid", `Edge endpoints must be Cards on Board ${boardId}.`);
    }
    const style: EdgeStyle = {
      line: input.style?.line ?? "solid",
      arrow: input.style?.arrow ?? "forward",
    };
    const id = randomUUID();
    insert.run(id, boardId, input.from_id, input.to_id, input.label ?? null, JSON.stringify(style));
    ids.push(id);
  }
  const select = db.query<EdgeRow, [string]>(`SELECT ${EDGE_COLUMNS} FROM edges WHERE id = ?`);
  const items: EntitySnapshot[] = ids.flatMap((id) => {
    const after = snapshotEdge(db, id);
    const item = entityItem("edge", id, null, after);
    return item ? [item] : [];
  });
  return {
    edges: ids.map((id) => toEdgeDto(select.get(id) as EdgeRow)),
    items,
    summary: `Created ${ids.length} edge${ids.length === 1 ? "" : "s"}.`,
  };
}

/** Create labelled Card-to-Card edges on one Board. All endpoints must be Cards on that Board. */
export function createEdges(
  db: Database,
  boardId: string,
  rawEdges: unknown,
  actor: Actor = PERSON_ACTOR,
): EdgeCreateResult {
  assertGardenWritable(db);
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const part = createEdgesInTransaction(db, boardId, rawEdges);
    const ids = part.edges.map((edge) => edge.id);
    const change = recordChange(db, {
      actor,
      op: "edges.create",
      board_id: boardId,
      node_id: ids[0] ?? null,
      patch: {
        summary: part.summary,
        items: part.items,
        orders: [],
      },
      createdAt: now,
    });
    return { edges: part.edges, change, event: eventForChange(change) };
  });
}

export function parseEdgeDeleteTargets(rawEdges: unknown): EdgeDeleteTarget[] {
  return parseOrThrow(edgeDeleteListSchema, rawEdges, "edges");
}

function pluralEdges(count: number): string {
  return `${count} edge${count === 1 ? "" : "s"}`;
}

interface EdgeDeletePlan {
  targets: EdgeDeleteTarget[];
  rows: EdgeRow[];
  snapshots: RowSnapshot[];
  preview: EdgeDeletePreview;
  boardId: string | null;
}

function buildEdgeDeletePlan(db: Database, rawEdges: unknown): EdgeDeletePlan {
  const inputs = parseOrThrow(edgeDeleteListSchema, rawEdges, "edges");
  const seen = new Set<string>();
  for (const input of inputs) {
    if (seen.has(input.id)) {
      throw new CardError("invalid", `Edge ${input.id} is listed more than once.`);
    }
    seen.add(input.id);
  }
  const select = db.query<EdgeRow, [string]>(`SELECT ${EDGE_COLUMNS} FROM edges WHERE id = ?`);
  const rows: EdgeRow[] = [];
  const snapshots: RowSnapshot[] = [];
  const boards = new Set<string>();
  for (const input of inputs) {
    const row = select.get(input.id);
    if (!row) throw new CardError("not_found", `Edge ${input.id} was not found.`);
    if (row.rev !== input.expected_rev) {
      throw new CardError(
        "stale_rev",
        `Edge ${input.id} is at revision ${row.rev}; expected ${input.expected_rev}.`,
      );
    }
    rows.push(row);
    snapshots.push(snapshotEdge(db, input.id) as RowSnapshot);
    boards.add(row.board_id);
  }
  const preview: EdgeDeletePreview = {
    targets: inputs,
    edges: rows.map((row) => ({
      id: row.id,
      board_id: row.board_id,
      from_id: row.from_id,
      to_id: row.to_id,
      label: row.label,
      rev: row.rev,
    })),
    counts: { edges: rows.length },
    summary: `Would delete ${pluralEdges(rows.length)}.`,
  };
  return {
    targets: inputs,
    rows,
    snapshots,
    preview,
    boardId: boards.size === 1 ? ([...boards][0] as string) : null,
  };
}

/** Validate targets and revisions and describe what deleting these edges would remove. */
export function previewEdgeDeletes(db: Database, rawEdges: unknown): EdgeDeletePreview {
  return buildEdgeDeletePlan(db, rawEdges).preview;
}

export interface EdgeDeletePart {
  ids: string[];
  items: EntitySnapshot[];
  summary: string;
  boardId: string | null;
}

/** Delete edges inside the caller's immediate transaction without recording a change row. */
export function deleteEdgesInTransaction(db: Database, rawEdges: unknown): EdgeDeletePart {
  const plan = buildEdgeDeletePlan(db, rawEdges);
  const remove = db.query("DELETE FROM edges WHERE id = ?");
  for (const row of plan.rows) remove.run(row.id);
  const items = plan.rows.flatMap((row, index) => {
    const item = entityItem("edge", row.id, plan.snapshots[index] ?? null, null);
    return item ? [item] : [];
  });
  return {
    ids: plan.rows.map((row) => row.id),
    items,
    summary: `Deleted ${pluralEdges(plan.rows.length)}.`,
    boardId: plan.boardId,
  };
}

/** Delete edges atomically; every id must exist at its expected revision or nothing is removed. */
export function deleteEdges(
  db: Database,
  rawEdges: unknown,
  actor: Actor = PERSON_ACTOR,
): EdgeDeleteResult {
  assertGardenWritable(db);
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const part = deleteEdgesInTransaction(db, rawEdges);
    const change = recordChange(db, {
      actor,
      op: "edges.delete",
      board_id: part.boardId,
      node_id: part.ids[0] ?? null,
      patch: {
        summary: part.summary,
        items: part.items,
        orders: [],
      },
      createdAt: now,
    });
    return { ids: part.ids, summary: part.summary, change, event: eventForChange(change) };
  });
}

/** Card read shape: outgoing edges, incoming backlinks and distinct neighbouring Cards. */
export function getCardGraph(db: Database, cardId: string): CardGraph | null {
  const card = getCard(db, cardId);
  if (!card) return null;
  const edges = db
    .query<EdgeRow, [string]>(
      `SELECT ${EDGE_COLUMNS} FROM edges WHERE from_id = ? ORDER BY rowid ASC`,
    )
    .all(cardId)
    .map(toEdgeDto);
  const backlinks = db
    .query<EdgeRow, [string]>(
      `SELECT ${EDGE_COLUMNS} FROM edges WHERE to_id = ? ORDER BY rowid ASC`,
    )
    .all(cardId)
    .map(toEdgeDto);
  const neighbourIds: string[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    if (!seen.has(edge.to_id)) {
      seen.add(edge.to_id);
      neighbourIds.push(edge.to_id);
    }
  }
  for (const edge of backlinks) {
    if (!seen.has(edge.from_id)) {
      seen.add(edge.from_id);
      neighbourIds.push(edge.from_id);
    }
  }
  const neighbours = neighbourIds
    .map((id) => getCard(db, id))
    .filter((item): item is CardDto => item !== null);
  return { card, edges, backlinks, neighbours };
}
