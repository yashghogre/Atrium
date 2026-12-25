import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { boardExists, CardError, type CardDto, getCard } from "./cards";
import {
  type Actor,
  type ChangeEventData,
  type ChangeRecord,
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
  change: ChangeRecord;
  event: ChangeEventData;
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
export function createEdges(
  db: Database,
  boardId: string,
  rawEdges: unknown,
  actor: Actor = PERSON_ACTOR,
): EdgeCreateResult {
  const inputs = parseOrThrow(edgeCreateListSchema, rawEdges, "edges");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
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
      insert.run(
        id,
        boardId,
        input.from_id,
        input.to_id,
        input.label ?? null,
        JSON.stringify(style),
      );
      ids.push(id);
    }
    const select = db.query<EdgeRow, [string]>(`SELECT ${EDGE_COLUMNS} FROM edges WHERE id = ?`);
    const items = ids.flatMap((id) => {
      const after = snapshotEdge(db, id);
      const item = entityItem("edge", id, null, after);
      return item ? [item] : [];
    });
    const change = recordChange(db, {
      actor,
      op: "edges.create",
      board_id: boardId,
      node_id: ids[0] ?? null,
      patch: {
        summary: `Created ${ids.length} edge${ids.length === 1 ? "" : "s"}.`,
        items,
        orders: [],
      },
      createdAt: now,
    });
    return {
      edges: ids.map((id) => toEdgeDto(select.get(id) as EdgeRow)),
      change,
      event: eventForChange(change),
    };
  });
}

/** Delete edges atomically; every id must exist at its expected revision or nothing is removed. */
export function deleteEdges(
  db: Database,
  rawEdges: unknown,
  actor: Actor = PERSON_ACTOR,
): EdgeDeleteResult {
  const inputs = parseOrThrow(edgeDeleteListSchema, rawEdges, "edges");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const select = db.query<EdgeRow, [string]>(`SELECT ${EDGE_COLUMNS} FROM edges WHERE id = ?`);
    const snapshots: Array<{ id: string; boardId: string; before: RowSnapshot }> = [];
    for (const input of inputs) {
      const row = select.get(input.id);
      if (!row) throw new CardError("not_found", `Edge ${input.id} was not found.`);
      if (row.rev !== input.expected_rev) {
        throw new CardError(
          "stale_rev",
          `Edge ${input.id} is at revision ${row.rev}; expected ${input.expected_rev}.`,
        );
      }
      const before = snapshotEdge(db, input.id);
      if (before) snapshots.push({ id: input.id, boardId: row.board_id, before });
    }
    const remove = db.query("DELETE FROM edges WHERE id = ?");
    for (const input of inputs) remove.run(input.id);
    const items = snapshots.flatMap((entry) => {
      const item = entityItem("edge", entry.id, entry.before, null);
      return item ? [item] : [];
    });
    const ids = inputs.map((input) => input.id);
    const boards = new Set(snapshots.map((entry) => entry.boardId));
    const change = recordChange(db, {
      actor,
      op: "edges.delete",
      board_id: boards.size === 1 ? ([...boards][0] as string) : null,
      node_id: ids[0] ?? null,
      patch: {
        summary: `Deleted ${ids.length} edge${ids.length === 1 ? "" : "s"}.`,
        items,
        orders: [],
      },
      createdAt: now,
    });
    return { ids, change, event: eventForChange(change) };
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
