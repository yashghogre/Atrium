import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type CardStatus,
  cardStatusSchema,
  sourcePathsSchema,
  tagsSchema,
  verifiedCommitSchema,
} from "./cardProperties";
import { ASSET_ID_RE, readAssetMeta } from "./assets";
import {
  type ChartData,
  type ChartRow,
  type ChartType,
  chartDataSchema,
  DEFAULT_CHART_DATA,
} from "./charts";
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
export type TextCardKind = (typeof TEXT_CARD_KINDS)[number];

/** Frame Cards group Cards; the tracker Template creates them as status columns. */
export const FRAME_CARD_KIND = "frame" as const;

export const MEDIA_CARD_KINDS = ["image", "gif", "video", "file/pdf"] as const;
export type MediaCardKind = (typeof MEDIA_CARD_KINDS)[number];

/** Chart Cards hold inline bar, line or pie data in their body. */
export const CHART_CARD_KIND = "chart" as const;

export const CARD_KINDS = [...TEXT_CARD_KINDS, ...MEDIA_CARD_KINDS, CHART_CARD_KIND] as const;
export type CardKind =
  TextCardKind | MediaCardKind | typeof FRAME_CARD_KIND | typeof CHART_CARD_KIND;

export function isMediaCardKind(kind: string): kind is MediaCardKind {
  return (MEDIA_CARD_KINDS as readonly string[]).includes(kind);
}

export const CARD_DIMENSIONS: Record<
  TextCardKind | MediaCardKind | typeof CHART_CARD_KIND,
  { w: number; h: number }
> = {
  sticky: { w: 240, h: 170 },
  note: { w: 270, h: 180 },
  question: { w: 260, h: 160 },
  decision: { w: 260, h: 170 },
  source: { w: 280, h: 180 },
  link: { w: 270, h: 150 },
  heading: { w: 340, h: 90 },
  code: { w: 340, h: 200 },
  table: { w: 360, h: 200 },
  chart: { w: 360, h: 260 },
  image: { w: 320, h: 240 },
  gif: { w: 320, h: 240 },
  video: { w: 360, h: 240 },
  "file/pdf": { w: 300, h: 180 },
};

export interface CardBody {
  /** Text Cards and media captions. Chart Cards omit text and carry chart fields instead. */
  text?: string;
  /** SHA-256 Asset id for media Cards. */
  asset_id?: string;
  /** Original file name for media Cards. */
  filename?: string;
  /** Inline Chart data: chartType, columns and rows live directly on the body. */
  chartType?: ChartType;
  columns?: [string, string];
  rows?: ChartRow[];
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
  status: CardStatus | null;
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
  body?: CardBody;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rot?: number;
  style?: CardStyle;
  parent_id?: string | null;
  status?: CardStatus | null;
  tags?: string[];
  source_paths?: string[];
  verified_commit?: string | null;
}

export interface CardPatch {
  body?: CardBody;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rot?: number;
  style?: CardStyle;
  parent_id?: string | null;
  status?: CardStatus | null;
  tags?: string[];
  source_paths?: string[];
  verified_commit?: string | null;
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

const textBodySchema = z
  .object({
    text: z.string().max(100_000),
  })
  .strict();

const mediaBodyCreateSchema = z
  .object({
    asset_id: z.string().regex(ASSET_ID_RE),
    text: z.string().max(10_000).optional(),
    filename: z.string().min(1).max(255).optional(),
  })
  .strict();

const mediaBodyPatchSchema = z
  .object({
    asset_id: z.string().regex(ASSET_ID_RE).optional(),
    text: z.string().max(10_000).optional(),
    filename: z.string().min(1).max(255).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one body field is required.",
  });

const styleSchema = z.record(z.string(), z.unknown());

const parentIdSchema = z.string().min(1).nullable();

const geometryFields = {
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  w: z.number().finite().min(60).max(2000).optional(),
  h: z.number().finite().min(40).max(2000).optional(),
  rot: z.number().finite().optional(),
  style: styleSchema.optional(),
};

const propertyFields = {
  parent_id: parentIdSchema.optional(),
  status: cardStatusSchema.nullable().optional(),
  tags: tagsSchema.optional(),
  source_paths: sourcePathsSchema.optional(),
  verified_commit: verifiedCommitSchema.nullable().optional(),
};

const textCardCreateSchema = z
  .object({
    kind: z.enum(TEXT_CARD_KINDS),
    body: textBodySchema.optional(),
    ...geometryFields,
    ...propertyFields,
  })
  .strict();

const mediaCardCreateSchema = z
  .object({
    kind: z.enum(MEDIA_CARD_KINDS),
    body: mediaBodyCreateSchema,
    ...geometryFields,
    ...propertyFields,
  })
  .strict();

const chartCardCreateSchema = z
  .object({
    kind: z.literal(CHART_CARD_KIND),
    body: chartDataSchema,
    ...geometryFields,
    ...propertyFields,
  })
  .strict();

const cardCreateSchema = z.union([
  textCardCreateSchema,
  mediaCardCreateSchema,
  chartCardCreateSchema,
]);

const cardPatchSchema = z
  .object({
    // Each Card kind validates its own body shape once the stored kind is known.
    body: z.unknown().optional(),
    ...geometryFields,
    ...propertyFields,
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
  const kind = row.kind as CardKind;
  let cardBody: CardBody;
  if (kind === CHART_CARD_KIND) {
    const parsed = chartDataSchema.safeParse(body);
    const chart: ChartData = parsed.success
      ? parsed.data
      : {
          chartType: DEFAULT_CHART_DATA.chartType,
          columns: [...DEFAULT_CHART_DATA.columns],
          rows: DEFAULT_CHART_DATA.rows.map((item) => ({ ...item })),
        };
    cardBody = { chartType: chart.chartType, columns: chart.columns, rows: chart.rows };
  } else {
    cardBody = { text: typeof body.text === "string" ? body.text : "" };
    if (isMediaCardKind(kind)) {
      if (typeof body.asset_id === "string") cardBody.asset_id = body.asset_id;
      if (typeof body.filename === "string") cardBody.filename = body.filename;
    }
  }
  return {
    id: row.id,
    board_id: row.board_id,
    kind,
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
    status: row.status as CardStatus | null,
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

/** A Card's Frame must be another Card of kind frame on the same Board. */
function validateParentFrame(
  db: Database,
  boardId: string,
  parentId: string,
  cardId: string | null,
): void {
  if (cardId !== null && parentId === cardId) {
    throw new CardError("invalid", "A card cannot belong to itself.");
  }
  const parent = db
    .query<{ board_id: string; kind: string }, [string]>(
      "SELECT board_id, kind FROM nodes WHERE id = ?",
    )
    .get(parentId);
  if (!parent || parent.board_id !== boardId) {
    throw new CardError("invalid", `Frame ${parentId} was not found on this board.`);
  }
  if (parent.kind !== FRAME_CARD_KIND) {
    throw new CardError("invalid", `Card ${parentId} is not a frame.`);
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
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    );
    const ids: string[] = [];
    for (const input of inputs) {
      const sourcePaths = input.source_paths ?? [];
      const verifiedCommit = input.verified_commit ?? null;
      if (verifiedCommit !== null && sourcePaths.length === 0) {
        throw new CardError("invalid", "verified_commit requires at least one source path.");
      }
      if (input.parent_id) validateParentFrame(db, boardId, input.parent_id, null);
      const id = randomUUID();
      const dimensions = CARD_DIMENSIONS[input.kind];
      nextZ += 1;
      let bodyJson: string;
      if (input.kind === CHART_CARD_KIND) {
        const chart = parseOrThrow(chartDataSchema, input.body, "body");
        bodyJson = JSON.stringify(chart);
      } else if (isMediaCardKind(input.kind)) {
        const body = input.body as { asset_id: string; text?: string; filename?: string };
        if (!readAssetMeta(db, body.asset_id)) {
          throw new CardError("not_found", `Asset ${body.asset_id} was not found.`);
        }
        bodyJson = JSON.stringify({
          asset_id: body.asset_id,
          text: body.text ?? "",
          ...(body.filename ? { filename: body.filename } : {}),
        });
      } else {
        bodyJson = JSON.stringify({
          text: (input.body as { text?: string } | undefined)?.text ?? "",
        });
      }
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
        input.parent_id ?? null,
        bodyJson,
        JSON.stringify(input.style ?? {}),
        JSON.stringify(sourcePaths),
        verifiedCommit,
        input.status ?? null,
        JSON.stringify(input.tags ?? []),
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
           parent_id = ?, status = ?, tags_json = ?, source_paths_json = ?, verified_commit = ?,
           rev = ?, updated_by = ?, updated_at = ?
       WHERE id = ?`,
    );
    const resultIds: string[] = [];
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
      let body: CardBody;
      if (item.patch.body !== undefined) {
        if (existing.kind === CHART_CARD_KIND) {
          body = parseOrThrow(chartDataSchema, item.patch.body, "body");
        } else if (isMediaCardKind(existing.kind)) {
          const patchBody = parseOrThrow(mediaBodyPatchSchema, item.patch.body, "body");
          const assetId = patchBody.asset_id ?? existing.body.asset_id;
          if (!assetId) {
            throw new CardError("invalid", `Media Card ${existing.id} has no Asset reference.`);
          }
          if (patchBody.asset_id !== undefined && !readAssetMeta(db, patchBody.asset_id)) {
            throw new CardError("not_found", `Asset ${patchBody.asset_id} was not found.`);
          }
          const filename = patchBody.filename ?? existing.body.filename;
          body = {
            text: patchBody.text ?? existing.body.text ?? "",
            asset_id: assetId,
            ...(filename !== undefined ? { filename } : {}),
          };
        } else {
          const patchBody = parseOrThrow(textBodySchema, item.patch.body, "body");
          body = { text: patchBody.text };
        }
      } else {
        body = existing.body;
      }
      const style = item.patch.style ? { ...existing.style, ...item.patch.style } : existing.style;
      const status = item.patch.status !== undefined ? item.patch.status : existing.status;
      const tags = item.patch.tags ?? existing.tags;
      const sourcePaths = item.patch.source_paths ?? existing.source_paths;
      const sourceChanged =
        item.patch.source_paths !== undefined &&
        (sourcePaths.length !== existing.source_paths.length ||
          sourcePaths.some((sourcePath, index) => sourcePath !== existing.source_paths[index]));
      // Changing the source path drops an old verification commit unless the patch sets a new one.
      const verifiedCommit =
        item.patch.verified_commit !== undefined
          ? item.patch.verified_commit
          : sourceChanged
            ? null
            : existing.verified_commit;
      if (verifiedCommit !== null && sourcePaths.length === 0) {
        throw new CardError("invalid", "verified_commit requires at least one source path.");
      }
      const parentId =
        item.patch.parent_id !== undefined ? item.patch.parent_id : existing.parent_id;
      if (item.patch.parent_id !== undefined && parentId !== null) {
        if (existing.kind === FRAME_CARD_KIND) {
          throw new CardError("invalid", "Frames cannot belong to another frame.");
        }
        validateParentFrame(db, row.board_id, parentId, item.id);
      }
      update.run(
        JSON.stringify(body),
        JSON.stringify(style),
        item.patch.x ?? existing.x,
        item.patch.y ?? existing.y,
        item.patch.w ?? existing.w,
        item.patch.h ?? existing.h,
        item.patch.rot ?? existing.rot,
        parentId,
        status,
        JSON.stringify(tags),
        JSON.stringify(sourcePaths),
        verifiedCommit,
        row.rev + 1,
        actor,
        now,
        item.id,
      );
      resultIds.push(item.id);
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
