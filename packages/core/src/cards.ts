import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CardRow } from "./types";

export const TEXT_CARD_KINDS = [
  "sticky",
  "note",
  "question",
  "decision",
  "source",
  "link",
  "heading",
  "code",
  "table",
] as const;

/** Frames group Cards on one Board; Portals jump to another Board. */
export const EXTRA_CARD_KINDS = ["frame", "portal"] as const;

export const CARD_KINDS = [...TEXT_CARD_KINDS, ...EXTRA_CARD_KINDS] as const;
export type CardKind = (typeof CARD_KINDS)[number];
export type TextCardKind = CardKind;

export const CARD_DIMENSIONS: Record<CardKind, { w: number; h: number }> = {
  sticky: { w: 240, h: 170 },
  note: { w: 270, h: 180 },
  question: { w: 260, h: 160 },
  decision: { w: 260, h: 170 },
  source: { w: 280, h: 180 },
  link: { w: 270, h: 150 },
  heading: { w: 340, h: 90 },
  code: { w: 340, h: 200 },
  table: { w: 360, h: 200 },
  frame: { w: 420, h: 300 },
  portal: { w: 280, h: 120 },
};

export interface CardBody {
  text: string;
  target_board_id?: string | null;
}

export interface CardBodyInput {
  text?: string;
  target_board_id?: string | null;
}

export type CardStyle = Record<string, unknown>;

export interface CardDto {
  id: string;
  board_id: string;
  kind: CardKind;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  parent_id: string | null;
  body: CardBody;
  style: CardStyle;
  rev: number;
  source_paths: string[];
  verified_commit: string | null;
  status: string | null;
  tags: string[];
  updated_by: string | null;
  updated_at: string;
}

export interface Camera {
  x: number;
  y: number;
  z: number;
}

export const DEFAULT_CAMERA: Camera = { x: 0, y: 0, z: 1 };

export type CardErrorCode = "invalid" | "not_found" | "stale_rev";

export class CardError extends Error {
  readonly code: CardErrorCode;

  constructor(code: CardErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface CardCreateInput {
  kind: CardKind;
  body?: CardBodyInput;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rot?: number;
  style?: CardStyle;
  parent_id?: string | null;
}

export interface CardPatch {
  body?: CardBodyInput;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rot?: number;
  style?: CardStyle;
  parent_id?: string | null;
}

export interface CardUpdate {
  id: string;
  patch: CardPatch;
  expected_rev?: number;
}

export interface DeletedCard {
  id: string;
  rev: number;
}

const cardBodySchema = z
  .object({
    text: z.string().max(100_000).optional(),
    target_board_id: z.string().min(1).nullable().optional(),
  })
  .strict();

const cardBodyPatchSchema = cardBodySchema.refine(
  (body) => body.text !== undefined || body.target_board_id !== undefined,
  { message: "At least one body field is required." },
);

const styleSchema = z.record(z.string(), z.unknown());

const cardCreateSchema = z
  .object({
    kind: z.enum(CARD_KINDS),
    body: cardBodySchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    w: z.number().finite().min(60).max(2000).optional(),
    h: z.number().finite().min(40).max(2000).optional(),
    rot: z.number().finite().optional(),
    style: styleSchema.optional(),
    parent_id: z.string().min(1).nullable().optional(),
  })
  .strict();

const cardPatchSchema = z
  .object({
    body: cardBodyPatchSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    w: z.number().finite().min(60).max(2000).optional(),
    h: z.number().finite().min(40).max(2000).optional(),
    rot: z.number().finite().optional(),
    style: styleSchema.optional(),
    parent_id: z.string().min(1).nullable().optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "At least one field is required.",
  });

const cardCreateListSchema = z.array(cardCreateSchema).min(1).max(100);
const cardUpdateListSchema = z
  .array(
    z
      .object({
        id: z.string().min(1),
        patch: cardPatchSchema,
        expected_rev: z.number().int().min(1).optional(),
      })
      .strict(),
  )
  .min(1)
  .max(100);

const expectedRevSchema = z.number().int().min(1);
const cameraSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    z: z.number().finite().min(0.05).max(20),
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

function parseStringArray(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed))
      return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    // Stored JSON that cannot be parsed falls back to an empty list.
  }
  return [];
}

export function parseCamera(json: string): Camera {
  const parsed = parseJsonObject(json);
  const { x, y, z } = parsed;
  if (
    typeof x === "number" &&
    Number.isFinite(x) &&
    typeof y === "number" &&
    Number.isFinite(y) &&
    typeof z === "number" &&
    Number.isFinite(z) &&
    z > 0
  ) {
    return { x, y, z };
  }
  return { ...DEFAULT_CAMERA };
}

const NODE_COLUMNS = `id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
  rev, source_paths_json, verified_commit, status, tags_json, updated_by, updated_at`;

/** Map one stored node row to the public Card DTO shared by HTTP and MCP. */
export function toCardDto(row: CardRow): CardDto {
  const body = parseJsonObject(row.body_json);
  const cardBody: CardBody = { text: typeof body.text === "string" ? body.text : "" };
  if (row.kind === "portal") {
    cardBody.target_board_id =
      typeof body.target_board_id === "string" ? body.target_board_id : null;
  }
  return {
    id: row.id,
    board_id: row.board_id,
    kind: row.kind as CardKind,
    x: row.x,
    y: row.y,
    w: row.w,
    h: row.h,
    rot: row.rot,
    z: row.z,
    parent_id: row.parent_id,
    body: cardBody,
    style: parseJsonObject(row.style_json),
    rev: row.rev,
    source_paths: parseStringArray(row.source_paths_json),
    verified_commit: row.verified_commit,
    status: row.status,
    tags: parseStringArray(row.tags_json),
    updated_by: row.updated_by,
    updated_at: row.updated_at,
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

export function boardExists(db: Database, boardId: string): boolean {
  const row = db
    .query<{ found: number }, [string]>("SELECT 1 AS found FROM boards WHERE id = ?")
    .get(boardId);
  return row !== null;
}

function validatePortalTarget(
  db: Database,
  boardId: string,
  targetBoardId: string | null | undefined,
): string {
  if (!targetBoardId) {
    throw new CardError("invalid", "A Portal needs a target_board_id.");
  }
  if (targetBoardId === boardId) {
    throw new CardError("invalid", "A Portal cannot target its own Board.");
  }
  if (!boardExists(db, targetBoardId)) {
    throw new CardError("not_found", `Target Board ${targetBoardId} was not found in this Garden.`);
  }
  return targetBoardId;
}

function validateParent(
  db: Database,
  boardId: string,
  kind: string,
  parentId: string | null,
  selfId?: string,
): void {
  if (parentId === null) return;
  if (kind === "frame") {
    throw new CardError("invalid", "Frames cannot be nested inside another Frame.");
  }
  if (selfId !== undefined && parentId === selfId) {
    throw new CardError("invalid", "A Card cannot be its own Frame.");
  }
  const parent = db
    .query<{ board_id: string; kind: string }, [string]>(
      "SELECT board_id, kind FROM nodes WHERE id = ?",
    )
    .get(parentId);
  if (!parent) throw new CardError("not_found", `Frame ${parentId} was not found.`);
  if (parent.board_id !== boardId) {
    throw new CardError("invalid", `Frame ${parentId} must belong to the same Board.`);
  }
  if (parent.kind !== "frame") {
    throw new CardError("invalid", `Card ${parentId} is not a Frame.`);
  }
}

export function listCards(db: Database, boardId: string): CardDto[] {
  const rows = db
    .query<CardRow, [string]>(
      `SELECT ${NODE_COLUMNS} FROM nodes WHERE board_id = ? ORDER BY z ASC, id ASC`,
    )
    .all(boardId);
  return rows.map(toCardDto);
}

export function getCard(db: Database, cardId: string): CardDto | null {
  const row = db
    .query<CardRow, [string]>(`SELECT ${NODE_COLUMNS} FROM nodes WHERE id = ?`)
    .get(cardId);
  return row ? toCardDto(row) : null;
}

export function createCards(
  db: Database,
  boardId: string,
  rawCards: unknown,
  actor = "you",
): CardDto[] {
  const inputs = parseOrThrow(cardCreateListSchema, rawCards, "cards");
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
    let nextZ = maxRow?.max_z ?? 0;
    const insert = db.query(
      `INSERT INTO nodes (
        id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
        rev, source_paths_json, verified_commit, status, tags_json, updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '[]', NULL, NULL, '[]', ?, ?)`,
    );
    const ids: string[] = [];
    for (const input of inputs) {
      const id = randomUUID();
      const dimensions = CARD_DIMENSIONS[input.kind];
      let body: CardBody;
      if (input.kind === "portal") {
        const target = validatePortalTarget(db, boardId, input.body?.target_board_id);
        body = { text: input.body?.text ?? "", target_board_id: target };
      } else {
        if (input.body?.target_board_id !== undefined) {
          throw new CardError("invalid", "Only Portal cards can set target_board_id.");
        }
        body = { text: input.body?.text ?? "" };
      }
      const parentId = input.parent_id ?? null;
      validateParent(db, boardId, input.kind, parentId);
      nextZ += 1;
      insert.run(
        id,
        boardId,
        input.kind,
        input.x ?? 0,
        input.y ?? 0,
        input.w ?? dimensions.w,
        input.h ?? dimensions.h,
        input.rot ?? 0,
        nextZ,
        parentId,
        JSON.stringify(body),
        JSON.stringify(input.style ?? {}),
        actor,
        now,
      );
      ids.push(id);
    }
    const select = db.query<CardRow, [string]>(`SELECT ${NODE_COLUMNS} FROM nodes WHERE id = ?`);
    return ids.map((id) => toCardDto(select.get(id) as CardRow));
  });
}

export function updateCards(db: Database, rawUpdates: unknown, actor = "you"): CardDto[] {
  const updates = parseOrThrow(cardUpdateListSchema, rawUpdates, "updates");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const select = db.query<CardRow, [string]>(`SELECT ${NODE_COLUMNS} FROM nodes WHERE id = ?`);
    const update = db.query(
      `UPDATE nodes
       SET body_json = ?, style_json = ?, x = ?, y = ?, w = ?, h = ?, rot = ?,
           parent_id = ?, rev = ?, updated_by = ?, updated_at = ?
       WHERE id = ?`,
    );
    const moveMember = db.query(
      `UPDATE nodes
       SET x = x + ?, y = y + ?, rev = rev + 1, updated_by = ?, updated_at = ?
       WHERE parent_id = ?`,
    );
    const memberIdsQuery = db.query<{ id: string }, [string]>(
      "SELECT id FROM nodes WHERE parent_id = ? ORDER BY z ASC, id ASC",
    );
    const resultIds: string[] = [];
    const addId = (id: string) => {
      if (!resultIds.includes(id)) resultIds.push(id);
    };
    for (const item of updates) {
      const row = select.get(item.id);
      if (!row) throw new CardError("not_found", `Card ${item.id} was not found.`);
      if (item.expected_rev !== undefined && row.rev !== item.expected_rev) {
        throw new CardError(
          "stale_rev",
          `Card ${item.id} is at revision ${row.rev}; expected ${item.expected_rev}.`,
        );
      }
      const existing = toCardDto(row);
      const nextParentId =
        item.patch.parent_id !== undefined ? item.patch.parent_id : existing.parent_id;
      validateParent(db, row.board_id, row.kind, nextParentId, item.id);
      let body: CardBody;
      if (row.kind === "portal") {
        const currentTarget = existing.body.target_board_id ?? null;
        const nextTarget =
          item.patch.body?.target_board_id !== undefined
            ? item.patch.body.target_board_id
            : currentTarget;
        const target = validatePortalTarget(db, row.board_id, nextTarget);
        body = {
          text: item.patch.body?.text ?? existing.body.text,
          target_board_id: target,
        };
      } else {
        if (item.patch.body?.target_board_id !== undefined) {
          throw new CardError("invalid", "Only Portal cards can set target_board_id.");
        }
        body = { text: item.patch.body?.text ?? existing.body.text };
      }
      const style = item.patch.style ? { ...existing.style, ...item.patch.style } : existing.style;
      const x = item.patch.x ?? existing.x;
      const y = item.patch.y ?? existing.y;
      update.run(
        JSON.stringify(body),
        JSON.stringify(style),
        x,
        y,
        item.patch.w ?? existing.w,
        item.patch.h ?? existing.h,
        item.patch.rot ?? existing.rot,
        nextParentId,
        row.rev + 1,
        actor,
        now,
        item.id,
      );
      addId(item.id);
      if (row.kind === "frame" && (x !== existing.x || y !== existing.y)) {
        const dx = x - existing.x;
        const dy = y - existing.y;
        moveMember.run(dx, dy, actor, now, item.id);
        for (const member of memberIdsQuery.all(item.id)) addId(member.id);
      }
    }
    return resultIds.map((id) => toCardDto(select.get(id) as CardRow));
  });
}

export function deleteCard(db: Database, cardId: string, expectedRev?: number): DeletedCard {
  const expected =
    expectedRev === undefined
      ? undefined
      : parseOrThrow(expectedRevSchema, expectedRev, "expected_rev");
  return inTransaction(db, () => {
    const row = db
      .query<CardRow, [string]>(`SELECT ${NODE_COLUMNS} FROM nodes WHERE id = ?`)
      .get(cardId);
    if (!row) throw new CardError("not_found", `Card ${cardId} was not found.`);
    if (expected !== undefined && row.rev !== expected) {
      throw new CardError(
        "stale_rev",
        `Card ${cardId} is at revision ${row.rev}; expected ${expected}.`,
      );
    }
    db.query("DELETE FROM nodes WHERE id = ?").run(cardId);
    return { id: cardId, rev: row.rev };
  });
}

export function updateBoardCamera(
  db: Database,
  boardId: string,
  rawCamera: unknown,
  rawExpectedRev?: unknown,
): { camera: Camera; rev: number } {
  const camera = parseOrThrow(cameraSchema, rawCamera, "camera");
  const expectedRev =
    rawExpectedRev === undefined
      ? undefined
      : parseOrThrow(expectedRevSchema, rawExpectedRev, "expected_rev");
  return inTransaction(db, () => {
    const board = db
      .query<{ rev: number }, [string]>("SELECT rev FROM boards WHERE id = ?")
      .get(boardId);
    if (!board) throw new CardError("not_found", `Board ${boardId} was not found.`);
    if (expectedRev !== undefined && board.rev !== expectedRev) {
      throw new CardError(
        "stale_rev",
        `Board ${boardId} is at revision ${board.rev}; expected ${expectedRev}.`,
      );
    }
    const nextRev = board.rev + 1;
    db.query("UPDATE boards SET camera_json = ?, rev = ? WHERE id = ?").run(
      JSON.stringify(camera),
      nextRev,
      boardId,
    );
    return { camera, rev: nextRev };
  });
}
