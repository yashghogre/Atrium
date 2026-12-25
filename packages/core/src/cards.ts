import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ASSET_ID_RE, readAssetMeta } from "./assets";
import {
  type CardStatus,
  cardStatusSchema,
  sourcePathsSchema,
  tagsSchema,
  verifiedCommitSchema,
} from "./cardProperties";
import {
  type ChartData,
  type ChartRow,
  type ChartType,
  chartDataSchema,
  DEFAULT_CHART_DATA,
} from "./charts";
import {
  type Actor,
  boardEvent,
  type ChangeEventData,
  type ChangeRecord,
  eventForChange,
  PERSON_ACTOR,
  recordChange,
  type RowSnapshot,
  snapshotCard,
  snapshotDiagram,
  snapshotEdge,
  updatedByFor,
} from "./history";
import type { DiagramType } from "./diagrams";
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

export const MEDIA_CARD_KINDS = ["image", "gif", "voice", "video", "file/pdf"] as const;
export type MediaCardKind = (typeof MEDIA_CARD_KINDS)[number];

/** Frames group Cards on one Board; Portals jump to another Board. */
export const EXTRA_CARD_KINDS = ["frame", "portal"] as const;

/** Chart Cards hold inline bar, line or pie data in their body. */
export const CHART_CARD_KIND = "chart" as const;

/** Diagram Cards pair a `diagrams` row with a native typed graph. */
export const DIAGRAM_CARD_KIND = "diagram" as const;

export const CARD_KINDS = [
  ...TEXT_CARD_KINDS,
  ...MEDIA_CARD_KINDS,
  ...EXTRA_CARD_KINDS,
  CHART_CARD_KIND,
  DIAGRAM_CARD_KIND,
] as const;
export type CardKind = (typeof CARD_KINDS)[number];

const NON_MEDIA_CARD_KINDS = [...TEXT_CARD_KINDS, ...EXTRA_CARD_KINDS] as const;

export function isMediaCardKind(kind: string): kind is MediaCardKind {
  return (MEDIA_CARD_KINDS as readonly string[]).includes(kind);
}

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
  chart: { w: 360, h: 260 },
  image: { w: 320, h: 240 },
  gif: { w: 320, h: 240 },
  voice: { w: 320, h: 150 },
  video: { w: 360, h: 240 },
  "file/pdf": { w: 300, h: 180 },
  frame: { w: 420, h: 300 },
  portal: { w: 280, h: 120 },
  diagram: { w: 640, h: 420 },
};

export interface CardBody {
  /** Text Cards and media captions. Chart Cards omit text and carry chart fields instead. */
  text?: string;
  /** SHA-256 Asset id for media Cards. */
  asset_id?: string;
  /** Original file name for media Cards. */
  filename?: string;
  /** Target Board id for Portal Cards. */
  target_board_id?: string | null;
  /** Inline Chart data: chartType, columns and rows live directly on the body. */
  chartType?: ChartType;
  columns?: [string, string];
  rows?: ChartRow[];
  /** Native diagram type for Diagram Cards (the graph itself lives in the diagrams table). */
  diagram_type?: DiagramType;
}

export interface CardBodyInput {
  text?: string;
  target_board_id?: string | null;
  asset_id?: string;
  filename?: string;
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
  body?: CardBodyInput;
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
  body?: CardBodyInput;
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
  expected_rev: number;
}

export interface DeletedCard {
  id: string;
  rev: number;
}

export interface CardCreateResult {
  cards: CardDto[];
  change: ChangeRecord;
  event: ChangeEventData;
}

export interface CardUpdateResult {
  cards: CardDto[];
  change: ChangeRecord;
  event: ChangeEventData;
}

export interface CardDeleteResult {
  deleted: DeletedCard;
  change: ChangeRecord;
  event: ChangeEventData;
}

export interface CameraUpdateResult {
  camera: Camera;
  rev: number;
  event: ChangeEventData;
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
    kind: z.enum(NON_MEDIA_CARD_KINDS),
    body: cardBodySchema.optional(),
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
        expected_rev: z.number().int().min(1),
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
  if (kind === "portal") {
    cardBody.target_board_id =
      typeof body.target_board_id === "string" ? body.target_board_id : null;
  }
  if (kind === DIAGRAM_CARD_KIND) {
    cardBody.diagram_type =
      typeof body.diagram_type === "string" ? (body.diagram_type as DiagramType) : "flowchart";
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

/** A Card's Frame must be a frame Card on the same Board; Frames cannot be nested. */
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
  if (parent.kind !== FRAME_CARD_KIND) {
    throw new CardError("invalid", `Frame ${parentId} is not a Frame.`);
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
  actor: Actor = PERSON_ACTOR,
): CardCreateResult {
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
      const parentId = input.parent_id ?? null;
      validateParent(db, boardId, input.kind, parentId);
      const bodyInput = input.body as CardBodyInput | undefined;
      let body: CardBody;
      if (input.kind === CHART_CARD_KIND) {
        const chart = parseOrThrow(chartDataSchema, input.body, "body");
        body = { chartType: chart.chartType, columns: chart.columns, rows: chart.rows };
      } else if (input.kind === "portal") {
        const target = validatePortalTarget(db, boardId, bodyInput?.target_board_id);
        body = { text: bodyInput?.text ?? "", target_board_id: target };
      } else if (isMediaCardKind(input.kind)) {
        const mediaBody = bodyInput as { asset_id: string; text?: string; filename?: string };
        if (!readAssetMeta(db, mediaBody.asset_id)) {
          throw new CardError("not_found", `Asset ${mediaBody.asset_id} was not found.`);
        }
        body = {
          text: mediaBody.text ?? "",
          asset_id: mediaBody.asset_id,
          ...(mediaBody.filename ? { filename: mediaBody.filename } : {}),
        };
      } else {
        if (bodyInput?.target_board_id !== undefined) {
          throw new CardError("invalid", "Only Portal cards can set target_board_id.");
        }
        body = { text: bodyInput?.text ?? "" };
      }
      const id = randomUUID();
      const dimensions = CARD_DIMENSIONS[input.kind];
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
        JSON.stringify(sourcePaths),
        verifiedCommit,
        input.status ?? null,
        JSON.stringify(input.tags ?? []),
        updatedByFor(actor),
        now,
      );
      ids.push(id);
    }
    const select = db.query<CardRow, [string]>(`SELECT ${NODE_COLUMNS} FROM nodes WHERE id = ?`);
    const items = ids.flatMap((id) => {
      const after = snapshotCard(db, id);
      return after ? [{ type: "card" as const, id, before: null, after }] : [];
    });
    const change = recordChange(db, {
      actor,
      op: "cards.create",
      board_id: boardId,
      node_id: ids[0] ?? null,
      patch: {
        summary: `Created ${ids.length} card${ids.length === 1 ? "" : "s"}.`,
        items,
        orders: [],
      },
      createdAt: now,
    });
    const cards = ids.map((id) => toCardDto(select.get(id) as CardRow));
    return { cards, change, event: eventForChange(change) };
  });
}

export function updateCards(
  db: Database,
  rawUpdates: unknown,
  actor: Actor = PERSON_ACTOR,
): CardUpdateResult {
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
    const touched = new Map<string, { before: RowSnapshot | null; after: RowSnapshot | null }>();
    const rememberBefore = (id: string) => {
      const existing = touched.get(id);
      if (existing) return;
      touched.set(id, { before: snapshotCard(db, id), after: null });
    };
    const rememberAfter = (id: string) => {
      const existing = touched.get(id) ?? { before: null, after: null };
      touched.set(id, { ...existing, after: snapshotCard(db, id) });
    };
    let firstBoardId: string | null = null;
    for (const item of updates) {
      const row = select.get(item.id);
      if (!row) throw new CardError("not_found", `Card ${item.id} was not found.`);
      if (row.rev !== item.expected_rev) {
        throw new CardError(
          "stale_rev",
          `Card ${item.id} is at revision ${row.rev}; expected ${item.expected_rev}.`,
        );
      }
      if (firstBoardId === null) firstBoardId = row.board_id;
      rememberBefore(item.id);
      const existing = toCardDto(row);
      const nextParentId =
        item.patch.parent_id !== undefined ? item.patch.parent_id : existing.parent_id;
      validateParent(db, row.board_id, row.kind, nextParentId, item.id);
      const patchBodyInput = item.patch.body as CardBodyInput | undefined;

      let body: CardBody;
      if (row.kind === CHART_CARD_KIND) {
        body =
          item.patch.body !== undefined
            ? parseOrThrow(chartDataSchema, item.patch.body, "body")
            : existing.body;
      } else if (row.kind === "portal") {
        const patchBody =
          patchBodyInput !== undefined
            ? parseOrThrow(cardBodyPatchSchema, patchBodyInput, "body")
            : undefined;
        const currentTarget = existing.body.target_board_id ?? null;
        const nextTarget =
          patchBody?.target_board_id !== undefined ? patchBody.target_board_id : currentTarget;
        const target = validatePortalTarget(db, row.board_id, nextTarget);
        body = {
          text: patchBody?.text ?? existing.body.text,
          target_board_id: target,
        };
      } else if (isMediaCardKind(row.kind)) {
        if (patchBodyInput !== undefined) {
          const patchBody = parseOrThrow(mediaBodyPatchSchema, patchBodyInput, "body");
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
          body = existing.body;
        }
      } else if (row.kind === DIAGRAM_CARD_KIND) {
        if (patchBodyInput?.target_board_id !== undefined) {
          throw new CardError("invalid", "Only Portal cards can set target_board_id.");
        }
        const patchBody =
          patchBodyInput !== undefined
            ? parseOrThrow(cardBodyPatchSchema, patchBodyInput, "body")
            : undefined;
        body = {
          text: patchBody?.text ?? existing.body.text,
          diagram_type: existing.body.diagram_type,
        };
      } else {
        if (patchBodyInput?.target_board_id !== undefined) {
          throw new CardError("invalid", "Only Portal cards can set target_board_id.");
        }
        if (patchBodyInput !== undefined) {
          const patchBody = parseOrThrow(cardBodyPatchSchema, patchBodyInput, "body");
          body = { text: patchBody.text ?? existing.body.text };
        } else {
          body = existing.body;
        }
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
        status,
        JSON.stringify(tags),
        JSON.stringify(sourcePaths),
        verifiedCommit,
        row.rev + 1,
        updatedByFor(actor),
        now,
        item.id,
      );
      addId(item.id);
      rememberAfter(item.id);
      if (row.kind === "frame" && (x !== existing.x || y !== existing.y)) {
        const dx = x - existing.x;
        const dy = y - existing.y;
        const memberIds = memberIdsQuery.all(item.id).map((member) => member.id);
        for (const memberId of memberIds) rememberBefore(memberId);
        moveMember.run(dx, dy, updatedByFor(actor), now, item.id);
        for (const memberId of memberIds) {
          addId(memberId);
          rememberAfter(memberId);
        }
      }
    }
    const items = [...touched.entries()]
      .map(([id, snapshots]) => ({
        type: "card" as const,
        id,
        before: snapshots.before,
        after: snapshots.after,
      }))
      .filter((item) => item.before !== null || item.after !== null);
    const change = recordChange(db, {
      actor,
      op: "cards.update",
      board_id: firstBoardId,
      node_id: resultIds[0] ?? null,
      patch: {
        summary: `Updated ${resultIds.length} card${resultIds.length === 1 ? "" : "s"}.`,
        items,
        orders: [],
      },
      createdAt: now,
    });
    const cards = resultIds.map((id) => toCardDto(select.get(id) as CardRow));
    return { cards, change, event: eventForChange(change) };
  });
}

export function deleteCard(
  db: Database,
  cardId: string,
  rawExpectedRev: unknown,
  actor: Actor = PERSON_ACTOR,
): CardDeleteResult {
  if (rawExpectedRev === undefined || rawExpectedRev === null || rawExpectedRev === "") {
    throw new CardError("invalid", "expected_rev is required.");
  }
  const expected = parseOrThrow(expectedRevSchema, rawExpectedRev, "expected_rev");
  const now = new Date().toISOString();
  return inTransaction(db, () => {
    const row = db
      .query<CardRow, [string]>(`SELECT ${NODE_COLUMNS} FROM nodes WHERE id = ?`)
      .get(cardId);
    if (!row) throw new CardError("not_found", `Card ${cardId} was not found.`);
    if (row.rev !== expected) {
      throw new CardError(
        "stale_rev",
        `Card ${cardId} is at revision ${row.rev}; expected ${expected}.`,
      );
    }
    const before = snapshotCard(db, cardId);
    const items: Array<{
      type: "card" | "edge" | "diagram";
      id: string;
      before: RowSnapshot | null;
      after: RowSnapshot | null;
    }> = [];
    if (before) items.push({ type: "card", id: cardId, before, after: null });

    const members = db
      .query<{ id: string }, [string]>(
        "SELECT id FROM nodes WHERE parent_id = ? ORDER BY z ASC, id ASC",
      )
      .all(cardId);
    const memberBefore = members.map((member) => ({
      id: member.id,
      before: snapshotCard(db, member.id),
    }));
    if (members.length > 0) {
      db.query(
        "UPDATE nodes SET parent_id = NULL, rev = rev + 1, updated_by = ?, updated_at = ? WHERE parent_id = ?",
      ).run(updatedByFor(actor), now, cardId);
    }
    for (const member of memberBefore) {
      const after = snapshotCard(db, member.id);
      if (member.before || after) {
        items.push({ type: "card", id: member.id, before: member.before, after });
      }
    }

    const incidentEdges = db
      .query<{ id: string }, [string, string]>(
        "SELECT id FROM edges WHERE from_id = ? OR to_id = ? ORDER BY rowid ASC",
      )
      .all(cardId, cardId);
    for (const edge of incidentEdges) {
      const edgeBefore = snapshotEdge(db, edge.id);
      if (edgeBefore) items.push({ type: "edge", id: edge.id, before: edgeBefore, after: null });
    }
    if (incidentEdges.length > 0) {
      db.query("DELETE FROM edges WHERE from_id = ? OR to_id = ?").run(cardId, cardId);
    }
    // Diagram rows cascade with their Card; snapshot them so undo can restore the graph.
    const diagramRow = db
      .query<{ id: string }, [string]>("SELECT id FROM diagrams WHERE node_id = ?")
      .get(cardId);
    if (diagramRow) {
      const diagramBefore = snapshotDiagram(db, diagramRow.id);
      if (diagramBefore) {
        items.push({ type: "diagram", id: diagramRow.id, before: diagramBefore, after: null });
      }
    }
    db.query("DELETE FROM nodes WHERE id = ?").run(cardId);
    const change = recordChange(db, {
      actor,
      op: "cards.delete",
      board_id: row.board_id,
      node_id: cardId,
      patch: {
        summary: `Deleted card ${cardId}.`,
        items,
        orders: [],
      },
      createdAt: now,
    });
    return {
      deleted: { id: cardId, rev: row.rev },
      change,
      event: eventForChange(change),
    };
  });
}

export function updateBoardCamera(
  db: Database,
  boardId: string,
  rawCamera: unknown,
  rawExpectedRev?: unknown,
  actor: Actor = PERSON_ACTOR,
): CameraUpdateResult {
  const camera = parseOrThrow(cameraSchema, rawCamera, "camera");
  if (rawExpectedRev === undefined || rawExpectedRev === null || rawExpectedRev === "") {
    throw new CardError("invalid", "expected_rev is required.");
  }
  const expectedRev = parseOrThrow(expectedRevSchema, rawExpectedRev, "expected_rev");
  return inTransaction(db, () => {
    const board = db
      .query<{ rev: number }, [string]>("SELECT rev FROM boards WHERE id = ?")
      .get(boardId);
    if (!board) throw new CardError("not_found", `Board ${boardId} was not found.`);
    if (board.rev !== expectedRev) {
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
    return {
      camera,
      rev: nextRev,
      event: boardEvent("board.camera", boardId, nextRev, actor),
    };
  });
}
