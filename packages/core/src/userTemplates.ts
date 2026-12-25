import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readAssetMeta } from "./assets";
import { isMediaCardKind } from "./cards";
import { assertGardenWritable } from "./gardenSettings";
import {
  type Actor,
  type ChangeEventData,
  type ChangeRecord,
  eventForChange,
  PERSON_ACTOR,
  recordChange,
} from "./history";
import { withImmediateTransaction } from "./store";
import { BUILTIN_TEMPLATES, type TemplateSummary } from "./templates";
import type { BoardType, Space } from "./types";

export const MAX_USER_TEMPLATE_NAME_LENGTH = 80;

export type UserTemplateErrorCode = "invalid" | "not_found";

/** Structured error for saved Templates; the daemon maps the code to an HTTP status. */
export class UserTemplateError extends Error {
  readonly code: UserTemplateErrorCode;

  constructor(code: UserTemplateErrorCode, message: string) {
    super(message);
    this.name = "UserTemplateError";
    this.code = code;
  }
}

const snapshotCardSchema = z.object({
  id: z.string(),
  kind: z.string(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  rot: z.number(),
  z: z.number(),
  parent_id: z.string().nullable(),
  body_json: z.string(),
  style_json: z.string(),
  source_paths_json: z.string(),
  verified_commit: z.string().nullable(),
  status: z.string().nullable(),
  tags_json: z.string(),
});

const snapshotEdgeSchema = z.object({
  id: z.string(),
  from_id: z.string(),
  to_id: z.string(),
  label: z.string().nullable(),
  style_json: z.string(),
  meta_json: z.string(),
});

const snapshotDiagramSchema = z.object({
  id: z.string(),
  node_id: z.string(),
  diagram_type: z.string(),
  source_lang: z.string(),
  source_text: z.string(),
  source_hash: z.string(),
  graph_json: z.string(),
  theme_json: z.string(),
});

const snapshotSchema = z.object({
  version: z.literal(1),
  board: z.object({
    type: z.string(),
    space: z.string(),
    title: z.string(),
  }),
  cards: z.array(snapshotCardSchema),
  edges: z.array(snapshotEdgeSchema),
  diagrams: z.array(snapshotDiagramSchema),
});

export type UserTemplateSnapshot = z.infer<typeof snapshotSchema>;
type SnapshotCard = z.infer<typeof snapshotCardSchema>;
type SnapshotEdge = z.infer<typeof snapshotEdgeSchema>;
type SnapshotDiagram = z.infer<typeof snapshotDiagramSchema>;

export interface StoredUserTemplate {
  id: string;
  name: string;
  snapshot: UserTemplateSnapshot;
}

const CREATABLE_TYPES = new Set(["brain", "plan", "research", "decision"]);
const CREATABLE_SPACES = new Set(["brain", "work"]);

/** Default Board type/space when a saved Template is copied, falling back for fixed Boards. */
function effectiveDefaults(snapshot: UserTemplateSnapshot): {
  type: BoardType;
  space: Space;
} {
  const space: Space = CREATABLE_SPACES.has(snapshot.board.space)
    ? (snapshot.board.space as Space)
    : "work";
  const type: BoardType = CREATABLE_TYPES.has(snapshot.board.type)
    ? (snapshot.board.type as BoardType)
    : space === "brain"
      ? "brain"
      : "plan";
  return { type, space };
}

function summarize(id: string, name: string, snapshot: UserTemplateSnapshot): TemplateSummary {
  const defaults = effectiveDefaults(snapshot);
  const cardCount = snapshot.cards.length;
  return {
    id,
    name,
    description: `Saved template · ${cardCount} ${cardCount === 1 ? "card" : "cards"}`,
    title: name,
    type: defaults.type,
    space: defaults.space,
    temporary: false,
    creatable: true,
    card_count: cardCount,
    source: "user",
  };
}

function parseSnapshot(json: string): UserTemplateSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new UserTemplateError("invalid", "Saved template data is not valid JSON.");
  }
  const result = snapshotSchema.safeParse(parsed);
  if (!result.success) {
    throw new UserTemplateError("invalid", "Saved template data is malformed.");
  }
  return result.data;
}

interface UserTemplateRow {
  id: string;
  name: string;
  snapshot_json: string;
}

function validateName(db: Database, rawName: unknown): { name: string; nameKey: string } {
  if (typeof rawName !== "string") {
    throw new UserTemplateError("invalid", "Template name is required.");
  }
  const name = rawName.trim();
  if (!name) {
    throw new UserTemplateError("invalid", "Template name cannot be empty.");
  }
  if (name.length > MAX_USER_TEMPLATE_NAME_LENGTH) {
    throw new UserTemplateError(
      "invalid",
      `Template name must be ${MAX_USER_TEMPLATE_NAME_LENGTH} characters or fewer.`,
    );
  }
  const nameKey = name.toLowerCase();
  const builtin = BUILTIN_TEMPLATES.find(
    (template) => template.id.toLowerCase() === nameKey || template.name.toLowerCase() === nameKey,
  );
  if (builtin) {
    throw new UserTemplateError(
      "invalid",
      `"${name}" is a built-in template name; choose a different name.`,
    );
  }
  const duplicate = db
    .query<{ id: string }, [string]>("SELECT id FROM user_templates WHERE name_key = ?")
    .get(nameKey);
  if (duplicate) {
    throw new UserTemplateError(
      "invalid",
      `A saved template named "${name}" already exists in this Garden.`,
    );
  }
  return { name, nameKey };
}

export interface UserTemplateSaveResult {
  template: TemplateSummary;
  change: ChangeRecord;
  event: ChangeEventData;
}

/** Save a deep snapshot of one Board as a Garden-local, read-only user Template. */
export function saveBoardAsTemplate(
  db: Database,
  boardId: string,
  rawName: unknown,
  actor: Actor = PERSON_ACTOR,
): UserTemplateSaveResult {
  assertGardenWritable(db);
  return withImmediateTransaction(db, () => {
    const board = db
      .query<{ type: string; space: string; title: string }, [string]>(
        "SELECT type, space, title FROM boards WHERE id = ?",
      )
      .get(boardId);
    if (!board) {
      throw new UserTemplateError("not_found", `Board ${boardId} was not found.`);
    }
    const { name, nameKey } = validateName(db, rawName);

    const cards = db
      .query<SnapshotCard, [string]>(
        `SELECT id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
                source_paths_json, verified_commit, status, tags_json
           FROM nodes WHERE board_id = ? ORDER BY z ASC, id ASC`,
      )
      .all(boardId);
    const edges = db
      .query<SnapshotEdge, [string]>(
        `SELECT id, from_id, to_id, label, style_json, meta_json
           FROM edges WHERE board_id = ? ORDER BY rowid ASC`,
      )
      .all(boardId);
    const diagrams = db
      .query<SnapshotDiagram, [string]>(
        `SELECT d.id, d.node_id, d.diagram_type, d.source_lang, d.source_text, d.source_hash,
                d.graph_json, d.theme_json
           FROM diagrams d
           JOIN nodes n ON n.id = d.node_id
          WHERE n.board_id = ?
          ORDER BY d.rowid ASC`,
      )
      .all(boardId);

    const snapshot: UserTemplateSnapshot = {
      version: 1,
      board: { type: board.type, space: board.space, title: board.title },
      cards,
      edges,
      diagrams,
    };
    const id = randomUUID();
    const stamp = new Date().toISOString();
    db.query(
      `INSERT INTO user_templates (id, name, name_key, snapshot_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, name, nameKey, JSON.stringify(snapshot), stamp, stamp);
    const template = summarize(id, name, snapshot);
    const change = recordChange(db, {
      actor,
      op: "template.save",
      board_id: boardId,
      node_id: null,
      patch: {
        summary: `Saved Board "${board.title}" as template "${name}".`,
        items: [],
        orders: [],
      },
      createdAt: stamp,
    });
    return { template, change, event: eventForChange(change) };
  });
}

/** List user Templates saved in this Garden. */
export function listUserTemplates(db: Database): TemplateSummary[] {
  const rows = db
    .query<UserTemplateRow, []>(
      "SELECT id, name, snapshot_json FROM user_templates ORDER BY created_at ASC, name_key ASC, id ASC",
    )
    .all();
  const summaries: TemplateSummary[] = [];
  for (const row of rows) {
    let snapshot: UserTemplateSnapshot;
    try {
      snapshot = parseSnapshot(row.snapshot_json);
    } catch {
      // A corrupted row should not hide the rest of the Garden's saved Templates.
      continue;
    }
    summaries.push(summarize(row.id, row.name, snapshot));
  }
  return summaries;
}

/** Resolve a saved Template by exact id first, then by case-insensitive name. */
export function findUserTemplate(db: Database, reference: string): StoredUserTemplate | null {
  const trimmed = reference.trim();
  if (!trimmed) return null;
  const select = db.query<UserTemplateRow, [string]>(
    "SELECT id, name, snapshot_json FROM user_templates WHERE id = ?",
  );
  const byId = select.get(trimmed);
  const row =
    byId ??
    db
      .query<UserTemplateRow, [string]>(
        "SELECT id, name, snapshot_json FROM user_templates WHERE name_key = ?",
      )
      .get(trimmed.toLowerCase());
  if (!row) return null;
  let snapshot: UserTemplateSnapshot;
  try {
    snapshot = parseSnapshot(row.snapshot_json);
  } catch {
    throw new UserTemplateError("invalid", `Saved template "${row.name}" is malformed.`);
  }
  return { id: row.id, name: row.name, snapshot };
}

function assertMediaAsset(db: Database, card: SnapshotCard): void {
  if (!isMediaCardKind(card.kind)) return;
  let body: unknown;
  try {
    body = JSON.parse(card.body_json);
  } catch {
    throw new UserTemplateError("invalid", "A saved media Card has invalid body data.");
  }
  const assetId =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { asset_id?: unknown }).asset_id
      : undefined;
  if (typeof assetId !== "string" || !readAssetMeta(db, assetId)) {
    throw new UserTemplateError("not_found", "A saved media Card references a missing Asset.");
  }
}

/**
 * Copy a saved Template snapshot into a freshly inserted Board: new Card, edge and
 * diagram IDs, remapped Frame parents and edge endpoints, same-content media references.
 * Structured card bodies (charts, diagrams, etc.) are copied verbatim.
 */
export function writeUserTemplateSnapshot(
  db: Database,
  boardId: string,
  snapshot: UserTemplateSnapshot,
  stamp: string,
): { cards: string[]; edges: string[]; diagrams: string[] } {
  const cardIds: string[] = [];
  const edgeIds: string[] = [];
  const diagramIds: string[] = [];
  const idMap = new Map<string, string>();
  for (const card of snapshot.cards) idMap.set(card.id, randomUUID());

  const insertNode = db.query(
    `INSERT INTO nodes (
       id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
       rev, source_paths_json, verified_commit, status, tags_json, updated_by, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 1, ?, ?, ?, ?, NULL, ?)`,
  );
  for (const card of snapshot.cards) {
    assertMediaAsset(db, card);
    cardIds.push(idMap.get(card.id) as string);
    insertNode.run(
      idMap.get(card.id) as string,
      boardId,
      card.kind,
      card.x,
      card.y,
      card.w,
      card.h,
      card.rot,
      card.z,
      card.body_json,
      card.style_json,
      card.source_paths_json,
      card.verified_commit,
      card.status,
      card.tags_json,
      stamp,
    );
  }

  const setParent = db.query("UPDATE nodes SET parent_id = ? WHERE id = ?");
  for (const card of snapshot.cards) {
    if (card.parent_id === null) continue;
    const parentId = idMap.get(card.parent_id);
    if (parentId) setParent.run(parentId, idMap.get(card.id) as string);
  }

  const insertEdge = db.query(
    `INSERT INTO edges (id, board_id, from_id, to_id, label, style_json, meta_json, rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
  );
  for (const edge of snapshot.edges) {
    const fromId = idMap.get(edge.from_id);
    const toId = idMap.get(edge.to_id);
    if (!fromId || !toId || fromId === toId) continue;
    const edgeId = randomUUID();
    edgeIds.push(edgeId);
    insertEdge.run(edgeId, boardId, fromId, toId, edge.label, edge.style_json, edge.meta_json);
  }

  const insertDiagram = db.query(
    `INSERT INTO diagrams (id, node_id, diagram_type, source_lang, source_text, source_hash, graph_json, theme_json, rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  );
  for (const diagram of snapshot.diagrams) {
    const nodeId = idMap.get(diagram.node_id);
    if (!nodeId) continue;
    const diagramId = randomUUID();
    diagramIds.push(diagramId);
    insertDiagram.run(
      diagramId,
      nodeId,
      diagram.diagram_type,
      diagram.source_lang,
      diagram.source_text,
      diagram.source_hash,
      diagram.graph_json,
      diagram.theme_json,
    );
  }
  return { cards: cardIds, edges: edgeIds, diagrams: diagramIds };
}
