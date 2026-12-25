import type { Database } from "bun:sqlite";
import { assertGardenWritable } from "./gardenSettings";
import { SPACES, type Space } from "./types";

export type ActorKind = "person" | "agent" | "system";

/** Who caused a write: the person at the UI, a named agent session, or the daemon itself. */
export interface Actor {
  kind: ActorKind;
  label: string;
}

export const PERSON_ACTOR: Actor = { kind: "person", label: "person" };
export const SYSTEM_ACTOR: Actor = { kind: "system", label: "system" };

export function agentActor(rawLabel: string): Actor {
  const label = rawLabel.trim().slice(0, 120) || "Agent";
  return { kind: "agent", label };
}

/** Existing Card `updated_by` text: people show as "you", agents by their label. */
export function updatedByFor(actor: Actor): string {
  return actor.kind === "person" ? "you" : actor.label;
}

export type EntityType = "board" | "card" | "edge" | "diagram";
export type RowSnapshot = Record<string, string | number | null>;

export interface EntitySnapshot {
  type: EntityType;
  id: string;
  before: RowSnapshot | null;
  after: RowSnapshot | null;
}

export interface OrderEntry {
  id: string;
  sort_order: number;
}

export interface OrderSnapshot {
  space: Space;
  before: OrderEntry[];
  after: OrderEntry[];
}

/** Invertible record of one mutation batch: before/after row snapshots plus Space order. */
export interface ChangePatch {
  summary: string;
  items: EntitySnapshot[];
  orders: OrderSnapshot[];
}

export interface ChangeRecord {
  rev: number;
  actor: string;
  actor_kind: ActorKind;
  op: string;
  board_id: string | null;
  node_id: string | null;
  patch: ChangePatch;
  created_at: string;
  reverted_by_rev: number | null;
}

export interface ChangeEventData {
  change_rev: number | null;
  actor: string;
  actor_kind: ActorKind;
  op: string;
  board_id: string | null;
  node_id: string | null;
  changed: { boards: string[]; cards: string[]; edges: string[] };
  board_rev?: number;
  created_at: string;
}

export type HistoryErrorCode = "invalid" | "not_found" | "forbidden" | "stale_rev";

/** Mutations that are logged and broadcast but are not invertible document edits. */
export const NON_REVERTABLE_OPS = ["garden.settings.update", "template.save"] as const;

export class HistoryError extends Error {
  readonly code: HistoryErrorCode;

  constructor(code: HistoryErrorCode, message: string) {
    super(message);
    this.name = "HistoryError";
    this.code = code;
  }
}

export interface RevertResult {
  change: ChangeRecord;
  reverted_rev: number;
  summary: string;
  ids: string[];
  event: ChangeEventData;
}

export interface RevertPreview {
  rev: number;
  actor: string;
  actor_kind: ActorKind;
  op: string;
  summary: string;
  ids: string[];
  /** Stable confirmation targets: the change itself plus its affected entity ids/revisions. */
  targets: Array<{ id: string; expected_rev: number }>;
}

const TABLE: Record<EntityType, string> = {
  board: "boards",
  card: "nodes",
  edge: "edges",
  diagram: "diagrams",
};

const ALLOWED_COLUMNS: Record<EntityType, readonly string[]> = {
  board: [
    "id",
    "space",
    "type",
    "title",
    "temp_until",
    "status",
    "sort_order",
    "rev",
    "created_at",
    "updated_at",
  ],
  card: [
    "id",
    "board_id",
    "kind",
    "x",
    "y",
    "w",
    "h",
    "rot",
    "z",
    "parent_id",
    "body_json",
    "style_json",
    "rev",
    "source_paths_json",
    "verified_commit",
    "status",
    "tags_json",
    "updated_by",
    "updated_at",
  ],
  edge: ["id", "board_id", "from_id", "to_id", "label", "style_json", "meta_json", "rev"],
  diagram: [
    "id",
    "node_id",
    "diagram_type",
    "source_lang",
    "source_text",
    "source_hash",
    "graph_json",
    "theme_json",
    "rev",
  ],
};

/** Columns set by the inverse itself rather than restored verbatim. */
const MANAGED_COLUMNS = new Set(["rev", "updated_at", "updated_by"]);

const BOARD_SNAPSHOT_SQL =
  "SELECT id, space, type, title, temp_until, status, sort_order, rev, created_at, updated_at FROM boards WHERE id = ?";
const CARD_SNAPSHOT_SQL = `SELECT id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
  rev, source_paths_json, verified_commit, status, tags_json, updated_by, updated_at FROM nodes WHERE id = ?`;
const EDGE_SNAPSHOT_SQL =
  "SELECT id, board_id, from_id, to_id, label, style_json, meta_json, rev FROM edges WHERE id = ?";
const DIAGRAM_SNAPSHOT_SQL = `SELECT id, node_id, diagram_type, source_lang, source_text, source_hash,
  graph_json, theme_json, rev FROM diagrams WHERE id = ?`;

const CHANGE_COLUMNS =
  "rev, actor, actor_kind, op, board_id, node_id, patch_json, created_at, reverted_by_rev";

interface ChangeRow {
  rev: number;
  actor: string;
  actor_kind: ActorKind;
  op: string;
  board_id: string | null;
  node_id: string | null;
  patch_json: string;
  created_at: string;
  reverted_by_rev: number | null;
}

function inImmediateTransaction<T>(db: Database, fn: () => T): T {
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

export function snapshotBoard(db: Database, id: string): RowSnapshot | null {
  const row = db.query<RowSnapshot, [string]>(BOARD_SNAPSHOT_SQL).get(id);
  return row ? { ...row } : null;
}

export function snapshotCard(db: Database, id: string): RowSnapshot | null {
  const row = db.query<RowSnapshot, [string]>(CARD_SNAPSHOT_SQL).get(id);
  return row ? { ...row } : null;
}

export function snapshotEdge(db: Database, id: string): RowSnapshot | null {
  const row = db.query<RowSnapshot, [string]>(EDGE_SNAPSHOT_SQL).get(id);
  return row ? { ...row } : null;
}

export function snapshotDiagram(db: Database, id: string): RowSnapshot | null {
  const row = db.query<RowSnapshot, [string]>(DIAGRAM_SNAPSHOT_SQL).get(id);
  return row ? { ...row } : null;
}

export function snapshotEntity(db: Database, type: EntityType, id: string): RowSnapshot | null {
  if (type === "board") return snapshotBoard(db, id);
  if (type === "card") return snapshotCard(db, id);
  if (type === "diagram") return snapshotDiagram(db, id);
  return snapshotEdge(db, id);
}

export function entityItem(
  type: EntityType,
  id: string,
  before: RowSnapshot | null,
  after: RowSnapshot | null,
): EntitySnapshot | null {
  if (!before && !after) return null;
  return { type, id, before, after };
}

export type OrderMap = Record<string, OrderEntry[]>;

/** Capture every Board's Space position, keyed by Space, for order restoration. */
export function captureOrders(db: Database): OrderMap {
  const rows = db
    .query<{ id: string; space: Space; sort_order: number }, []>(
      `SELECT id, space, sort_order FROM boards
        ORDER BY sort_order ASC, created_at ASC, id ASC`,
    )
    .all();
  const map: OrderMap = {};
  for (const space of SPACES) map[space] = [];
  for (const row of rows) {
    map[row.space]?.push({ id: row.id, sort_order: row.sort_order });
  }
  return map;
}

export function diffOrders(before: OrderMap, after: OrderMap): OrderSnapshot[] {
  const snapshots: OrderSnapshot[] = [];
  const spaces = new Set<Space>([
    ...SPACES,
    ...(Object.keys(before) as Space[]),
    ...(Object.keys(after) as Space[]),
  ]);
  for (const space of spaces) {
    const left = before[space] ?? [];
    const right = after[space] ?? [];
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      snapshots.push({ space, before: left, after: right });
    }
  }
  return snapshots;
}

export function orderChangedBoardIds(orders: readonly OrderSnapshot[]): string[] {
  const ids = new Set<string>();
  for (const order of orders) {
    const before = new Map(order.before.map((entry) => [entry.id, entry.sort_order]));
    const after = new Map(order.after.map((entry) => [entry.id, entry.sort_order]));
    for (const [id, value] of before) {
      if (!after.has(id) || after.get(id) !== value) ids.add(id);
    }
    for (const id of after.keys()) {
      if (!before.has(id)) ids.add(id);
    }
  }
  return [...ids];
}

function changedBusinessFields(before: RowSnapshot, after: RowSnapshot): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (MANAGED_COLUMNS.has(key)) continue;
    if (JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null))
      changed.push(key);
  }
  return changed;
}

function sameSnapshot(left: RowSnapshot | null, right: RowSnapshot | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export interface RecordChangeInput {
  actor: Actor;
  op: string;
  board_id?: string | null;
  node_id?: string | null;
  patch: ChangePatch;
  createdAt?: string;
}

/** Append one change row inside the caller's transaction. */
export function recordChange(db: Database, input: RecordChangeInput): ChangeRecord {
  const createdAt = input.createdAt ?? new Date().toISOString();
  const result = db
    .query(
      `INSERT INTO changes (actor, actor_kind, op, board_id, node_id, patch_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.actor.label,
      input.actor.kind,
      input.op,
      input.board_id ?? null,
      input.node_id ?? null,
      JSON.stringify(input.patch),
      createdAt,
    );
  return {
    rev: Number(result.lastInsertRowid),
    actor: input.actor.label,
    actor_kind: input.actor.kind,
    op: input.op,
    board_id: input.board_id ?? null,
    node_id: input.node_id ?? null,
    patch: input.patch,
    created_at: createdAt,
    reverted_by_rev: null,
  };
}

export function eventForChange(change: ChangeRecord): ChangeEventData {
  const boards = new Set<string>();
  const cards = new Set<string>();
  const edges = new Set<string>();
  for (const item of change.patch.items) {
    if (item.type === "board") boards.add(item.id);
    else if (item.type === "card") cards.add(item.id);
    else if (item.type === "diagram") {
      const cardId = item.after?.node_id ?? item.before?.node_id;
      if (typeof cardId === "string") cards.add(cardId);
    } else edges.add(item.id);
  }
  for (const id of orderChangedBoardIds(change.patch.orders ?? [])) boards.add(id);
  return {
    change_rev: change.rev,
    actor: change.actor,
    actor_kind: change.actor_kind,
    op: change.op,
    board_id: change.board_id,
    node_id: change.node_id,
    changed: { boards: [...boards], cards: [...cards], edges: [...edges] },
    created_at: change.created_at,
  };
}

/** Event for writes that are broadcast but kept out of the change log (camera, temp touch). */
export function boardEvent(
  op: "board.camera" | "board.touch",
  boardId: string,
  boardRev: number,
  actor: Actor,
  createdAt = new Date().toISOString(),
): ChangeEventData {
  return {
    change_rev: null,
    actor: actor.label,
    actor_kind: actor.kind,
    op,
    board_id: boardId,
    node_id: null,
    changed: { boards: [boardId], cards: [], edges: [] },
    board_rev: boardRev,
    created_at: createdAt,
  };
}

function parseStoredPatch(json: string): ChangePatch | null {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const raw = parsed as Partial<ChangePatch>;
    if (!Array.isArray(raw.items) || !Array.isArray(raw.orders)) return null;
    return {
      summary: typeof raw.summary === "string" ? raw.summary : "",
      items: raw.items,
      orders: raw.orders,
    };
  } catch {
    return null;
  }
}

function toChangeRecord(row: ChangeRow): ChangeRecord {
  const patch = parseStoredPatch(row.patch_json);
  return {
    rev: row.rev,
    actor: row.actor,
    actor_kind: row.actor_kind,
    op: row.op,
    board_id: row.board_id,
    node_id: row.node_id,
    patch: patch ?? { summary: "", items: [], orders: [] },
    created_at: row.created_at,
    reverted_by_rev: row.reverted_by_rev ?? null,
  };
}

export interface ListChangesOptions {
  since?: number;
  board_id?: string;
  limit?: number;
}

export function latestChangeRev(db: Database): number {
  const row = db.query<{ rev: number | null }, []>("SELECT MAX(rev) AS rev FROM changes").get();
  return row?.rev ?? 0;
}

export function listChanges(
  db: Database,
  options: ListChangesOptions = {},
): { latest_rev: number; changes: ChangeRecord[] } {
  const since = options.since ?? 0;
  const limit = options.limit ?? 200;
  if (!Number.isInteger(since) || since < 0) {
    throw new HistoryError("invalid", "since must be a non-negative integer change revision.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new HistoryError("invalid", "limit must be an integer from 1 to 1000.");
  }
  const rows = options.board_id
    ? db
        .query<ChangeRow, [number, string, number]>(
          `SELECT ${CHANGE_COLUMNS} FROM changes
            WHERE rev > ? AND board_id = ? ORDER BY rev ASC LIMIT ?`,
        )
        .all(since, options.board_id, limit)
    : db
        .query<ChangeRow, [number, number]>(
          `SELECT ${CHANGE_COLUMNS} FROM changes
            WHERE rev > ? ORDER BY rev ASC LIMIT ?`,
        )
        .all(since, limit);
  return { latest_rev: latestChangeRev(db), changes: rows.map(toChangeRecord) };
}

/** Latest changes for compact context reads, oldest first, at most `limit` rows. */
export function listRecentChanges(
  db: Database,
  options: { limit?: number; board_id?: string } = {},
): ChangeRecord[] {
  const limit = options.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new HistoryError("invalid", "limit must be an integer from 1 to 1000.");
  }
  const rows = options.board_id
    ? db
        .query<ChangeRow, [string, number]>(
          `SELECT ${CHANGE_COLUMNS} FROM changes WHERE board_id = ? ORDER BY rev DESC LIMIT ?`,
        )
        .all(options.board_id, limit)
    : db
        .query<ChangeRow, [number]>(
          `SELECT ${CHANGE_COLUMNS} FROM changes ORDER BY rev DESC LIMIT ?`,
        )
        .all(limit);
  return rows.reverse().map(toChangeRecord);
}

function readChangeRow(db: Database, rev: number): ChangeRow | null {
  return db
    .query<ChangeRow, [number]>(`SELECT ${CHANGE_COLUMNS} FROM changes WHERE rev = ?`)
    .get(rev);
}

function assertNoStaleBoard(item: EntitySnapshot, current: RowSnapshot): void {
  const after = item.after as RowSnapshot;
  // Board fields must still match the change's after state; camera and rev noise are excluded.
  for (const field of changedBusinessFields(after, current)) {
    throw new HistoryError(
      "stale_rev",
      `Board ${item.id} changed since this edit (${field}); nothing was reverted.`,
    );
  }
}

function assertCanDeleteCreatedBoard(
  db: Database,
  item: EntitySnapshot,
  items: readonly EntitySnapshot[],
): void {
  const allowedCards = new Set(
    items.filter((entry) => entry.type === "card").map((entry) => entry.id),
  );
  const allowedEdges = new Set(
    items.filter((entry) => entry.type === "edge").map((entry) => entry.id),
  );
  const allowedDiagrams = new Set(
    items.filter((entry) => entry.type === "diagram").map((entry) => entry.id),
  );
  const extraCards = db
    .query<{ id: string }, [string]>("SELECT id FROM nodes WHERE board_id = ?")
    .all(item.id)
    .filter((row) => !allowedCards.has(row.id));
  if (extraCards.length > 0) {
    throw new HistoryError("stale_rev", `Board ${item.id} has newer Cards; nothing was reverted.`);
  }
  const extraEdges = db
    .query<{ id: string }, [string]>("SELECT id FROM edges WHERE board_id = ?")
    .all(item.id)
    .filter((row) => !allowedEdges.has(row.id));
  if (extraEdges.length > 0) {
    throw new HistoryError("stale_rev", `Board ${item.id} has newer edges; nothing was reverted.`);
  }
  const extraDiagrams = db
    .query<{ id: string }, [string]>(
      `SELECT d.id AS id FROM diagrams d JOIN nodes n ON n.id = d.node_id WHERE n.board_id = ?`,
    )
    .all(item.id)
    .filter((row) => !allowedDiagrams.has(row.id));
  if (extraDiagrams.length > 0) {
    throw new HistoryError(
      "stale_rev",
      `Board ${item.id} has newer diagrams; nothing was reverted.`,
    );
  }
  const portals = db
    .query<{ id: string }, [string]>(
      "SELECT id FROM nodes WHERE kind = 'portal' AND json_extract(body_json, '$.target_board_id') = ?",
    )
    .all(item.id)
    .filter((row) => !allowedCards.has(row.id));
  if (portals.length > 0) {
    throw new HistoryError(
      "stale_rev",
      `Board ${item.id} is referenced by a newer Portal; nothing was reverted.`,
    );
  }
}

function assertCanDeleteCreatedCard(
  db: Database,
  item: EntitySnapshot,
  items: readonly EntitySnapshot[],
): void {
  const allowedEdges = new Set(
    items.filter((entry) => entry.type === "edge").map((entry) => entry.id),
  );
  const allowedCards = new Set(
    items.filter((entry) => entry.type === "card").map((entry) => entry.id),
  );
  const edges = db
    .query<{ id: string }, [string, string]>("SELECT id FROM edges WHERE from_id = ? OR to_id = ?")
    .all(item.id, item.id)
    .filter((row) => !allowedEdges.has(row.id));
  if (edges.length > 0) {
    throw new HistoryError("stale_rev", `Card ${item.id} has newer edges; nothing was reverted.`);
  }
  const children = db
    .query<{ id: string }, [string]>("SELECT id FROM nodes WHERE parent_id = ?")
    .all(item.id)
    .filter((row) => !allowedCards.has(row.id));
  if (children.length > 0) {
    throw new HistoryError(
      "stale_rev",
      `Card ${item.id} has newer Frame members; nothing was reverted.`,
    );
  }
}

function assertInverseAllowed(
  db: Database,
  patch: ChangePatch,
  preRows: Map<string, RowSnapshot | null>,
): void {
  const restoringCards = new Set(
    patch.items
      .filter((item) => item.type === "card" && item.before !== null && item.after === null)
      .map((item) => item.id),
  );
  const currentOrders = captureOrders(db);
  for (const order of patch.orders) {
    const current = currentOrders[order.space] ?? [];
    if (JSON.stringify(current) !== JSON.stringify(order.after)) {
      throw new HistoryError(
        "stale_rev",
        `Board order in ${order.space} changed since this edit; nothing was reverted.`,
      );
    }
  }
  for (const item of patch.items) {
    const key = `${item.type}:${item.id}`;
    const current = preRows.get(key) ?? null;
    if (item.before === null && item.after !== null) {
      if (!current) {
        throw new HistoryError(
          "stale_rev",
          `${item.type} ${item.id} is no longer present; nothing was reverted.`,
        );
      }
      if (item.type === "board") {
        assertNoStaleBoard(item, current);
        assertCanDeleteCreatedBoard(db, item, patch.items);
      } else {
        const after = item.after;
        if (Number(current.rev) !== Number(after.rev)) {
          throw new HistoryError(
            "stale_rev",
            `${item.type} ${item.id} changed since this edit; nothing was reverted.`,
          );
        }
        if (item.type === "card") assertCanDeleteCreatedCard(db, item, patch.items);
      }
    } else if (item.before !== null && item.after === null) {
      if (current) {
        throw new HistoryError(
          "stale_rev",
          `${item.type} ${item.id} already exists; nothing was reverted.`,
        );
      }
      if (item.type === "card") {
        const parentId = item.before.parent_id;
        if (typeof parentId === "string" && parentId.length > 0) {
          const parent = snapshotCard(db, parentId);
          if (!parent && !restoringCards.has(parentId)) {
            throw new HistoryError(
              "stale_rev",
              `Frame ${parentId} for Card ${item.id} no longer exists; nothing was reverted.`,
            );
          }
        }
      }
      if (item.type === "edge") {
        const fromId = String(item.before.from_id);
        const toId = String(item.before.to_id);
        const from = snapshotCard(db, fromId);
        const to = snapshotCard(db, toId);
        if ((!from && !restoringCards.has(fromId)) || (!to && !restoringCards.has(toId))) {
          throw new HistoryError(
            "stale_rev",
            `Edge ${item.id} endpoints no longer exist; nothing was reverted.`,
          );
        }
      }
    } else if (item.before !== null && item.after !== null) {
      if (!current) {
        throw new HistoryError(
          "stale_rev",
          `${item.type} ${item.id} no longer exists; nothing was reverted.`,
        );
      }
      if (item.type === "board") {
        assertNoStaleBoard(item, current);
      } else {
        const fields = changedBusinessFields(item.before, item.after);
        for (const field of fields) {
          if (
            JSON.stringify(current[field] ?? null) !== JSON.stringify(item.after[field] ?? null)
          ) {
            throw new HistoryError(
              "stale_rev",
              `${item.type} ${item.id} changed since this edit (${field}); nothing was reverted.`,
            );
          }
        }
      }
    }
  }
}

function deleteRow(db: Database, type: EntityType, id: string): void {
  db.query(`DELETE FROM ${TABLE[type]} WHERE id = ?`).run(id);
}

function insertSnapshotRow(
  db: Database,
  type: EntityType,
  snapshot: RowSnapshot,
  actor: Actor,
  now: string,
): void {
  const columns = ALLOWED_COLUMNS[type];
  const values = columns.map((column) => {
    if (column === "rev") return Number(snapshot.rev ?? 0) + 1;
    if (column === "updated_at") return now;
    if (column === "updated_by") return updatedByFor(actor);
    if (type === "card" && column === "parent_id") return null;
    return snapshot[column] ?? null;
  });
  db.query(
    `INSERT INTO ${TABLE[type]} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  ).run(...values);
}

function updateSnapshotRow(
  db: Database,
  type: EntityType,
  id: string,
  currentRev: number,
  before: RowSnapshot,
  fields: readonly string[],
  actor: Actor,
  now: string,
): void {
  const allowed = new Set(ALLOWED_COLUMNS[type]);
  const sets: string[] = [];
  const values: Array<string | number | null> = [];
  for (const field of fields) {
    if (!allowed.has(field) || MANAGED_COLUMNS.has(field)) continue;
    sets.push(`${field} = ?`);
    values.push(before[field] ?? null);
  }
  sets.push("rev = ?");
  values.push(currentRev + 1);
  if (type === "card") {
    sets.push("updated_at = ?", "updated_by = ?");
    values.push(now, updatedByFor(actor));
  } else if (type === "board") {
    sets.push("updated_at = ?");
    values.push(now);
  }
  if (sets.length === 0) return;
  db.query(`UPDATE ${TABLE[type]} SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
}

function applyInverse(
  db: Database,
  row: ChangeRow,
  actor: Actor,
  mode: "revert" | "undo",
): RevertResult {
  const patch = parseStoredPatch(row.patch_json);
  if (!patch) {
    throw new HistoryError("invalid", `Change ${row.rev} has no invertible patch.`);
  }
  const now = new Date().toISOString();

  const itemKeys: Array<{ type: EntityType; id: string }> = [];
  const seenKeys = new Set<string>();
  for (const item of patch.items) {
    const key = `${item.type}:${item.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    itemKeys.push({ type: item.type, id: item.id });
  }
  const preRows = new Map<string, RowSnapshot | null>();
  for (const entry of itemKeys) {
    preRows.set(`${entry.type}:${entry.id}`, snapshotEntity(db, entry.type, entry.id));
  }
  const preOrders = captureOrders(db);

  assertInverseAllowed(db, patch, preRows);

  const deletions: EntitySnapshot[] = [];
  const insertions: EntitySnapshot[] = [];
  const updates: EntitySnapshot[] = [];
  for (const item of patch.items) {
    if (item.before === null && item.after !== null) deletions.push(item);
    else if (item.before !== null && item.after === null) insertions.push(item);
    else if (item.before !== null && item.after !== null) updates.push(item);
  }

  // Deletions propagate from edges to diagrams to cards to boards so foreign keys stay valid.
  for (const item of deletions.filter((entry) => entry.type === "edge")) {
    deleteRow(db, "edge", item.id);
  }
  for (const item of deletions.filter((entry) => entry.type === "diagram")) {
    deleteRow(db, "diagram", item.id);
  }
  for (const item of deletions.filter((entry) => entry.type === "card")) {
    deleteRow(db, "card", item.id);
  }
  for (const item of deletions.filter((entry) => entry.type === "board")) {
    deleteRow(db, "board", item.id);
  }

  // Restorations insert boards, then cards (with parent links second), then diagrams, then edges.
  for (const item of insertions.filter((entry) => entry.type === "board")) {
    insertSnapshotRow(db, "board", item.before as RowSnapshot, actor, now);
  }
  const restoredCards = insertions.filter((entry) => entry.type === "card");
  for (const item of restoredCards) {
    insertSnapshotRow(db, "card", item.before as RowSnapshot, actor, now);
  }
  for (const item of restoredCards) {
    const parentId = item.before?.parent_id;
    if (typeof parentId === "string" && parentId.length > 0) {
      db.query("UPDATE nodes SET parent_id = ? WHERE id = ?").run(parentId, item.id);
    }
  }
  for (const item of insertions.filter((entry) => entry.type === "diagram")) {
    insertSnapshotRow(db, "diagram", item.before as RowSnapshot, actor, now);
  }
  for (const item of insertions.filter((entry) => entry.type === "edge")) {
    insertSnapshotRow(db, "edge", item.before as RowSnapshot, actor, now);
  }

  // Modified rows go back to their before values for the fields the change touched.
  const order: EntityType[] = ["board", "card", "edge", "diagram"];
  for (const type of order) {
    for (const item of updates.filter((entry) => entry.type === type)) {
      const current = preRows.get(`${type}:${item.id}`);
      if (!current || !item.before || !item.after) continue;
      const fields = changedBusinessFields(item.before, item.after);
      updateSnapshotRow(db, type, item.id, Number(current.rev), item.before, fields, actor, now);
    }
  }

  // Put Space ordering back exactly where it was before the change.
  for (const order of patch.orders) {
    for (const entry of order.before) {
      db.query("UPDATE boards SET sort_order = ? WHERE id = ?").run(entry.sort_order, entry.id);
    }
  }

  const postRows = new Map<string, RowSnapshot | null>();
  for (const entry of itemKeys) {
    postRows.set(`${entry.type}:${entry.id}`, snapshotEntity(db, entry.type, entry.id));
  }
  const postOrders = captureOrders(db);

  const inverseItems: EntitySnapshot[] = [];
  for (const entry of itemKeys) {
    const key = `${entry.type}:${entry.id}`;
    const before = preRows.get(key) ?? null;
    const after = postRows.get(key) ?? null;
    if (sameSnapshot(before, after)) continue;
    inverseItems.push({ type: entry.type, id: entry.id, before, after });
  }
  const inverseOrders = diffOrders(preOrders, postOrders);
  const summary = mode === "revert" ? `Reverted change ${row.rev}.` : `Undid change ${row.rev}.`;

  const firstBoardItem = inverseItems.find((item) => item.type === "board");
  const boardId = row.board_id ?? firstBoardItem?.id ?? null;

  const change = recordChange(db, {
    actor,
    op: mode === "revert" ? "revert" : "undo",
    board_id: boardId,
    node_id: row.node_id,
    patch: { summary, items: inverseItems, orders: inverseOrders },
    createdAt: now,
  });
  db.query("UPDATE changes SET reverted_by_rev = ? WHERE rev = ?").run(change.rev, row.rev);

  return {
    change,
    reverted_rev: row.rev,
    summary,
    ids: inverseItems.map((item) => item.id),
    event: eventForChange(change),
  };
}

function validateRevertRow(db: Database, rev: number): ChangeRow {
  const row = readChangeRow(db, rev);
  if (!row) throw new HistoryError("not_found", `Change ${rev} was not found.`);
  if (row.actor_kind !== "agent") {
    const who = row.actor_kind === "person" ? "the person" : "the system";
    throw new HistoryError(
      "forbidden",
      `Change ${rev} was made by ${who}; only agent changes can be reverted.`,
    );
  }
  if (row.op === "revert" || row.op === "undo") {
    throw new HistoryError(
      "forbidden",
      `Change ${rev} is itself a revert or undo and cannot be reverted.`,
    );
  }
  if ((NON_REVERTABLE_OPS as readonly string[]).includes(row.op)) {
    throw new HistoryError(
      "invalid",
      `Change ${rev} (${row.op}) is not an invertible document edit and cannot be reverted.`,
    );
  }
  if (row.reverted_by_rev !== null) {
    throw new HistoryError("invalid", `Change ${rev} was already reverted.`);
  }
  return row;
}

function parseChangeRev(rawRev: unknown): number {
  const rev = Number(rawRev);
  if (typeof rawRev !== "number" || !Number.isInteger(rev) || rev < 1) {
    throw new HistoryError("invalid", "rev must be a positive integer change revision.");
  }
  return rev;
}

/**
 * Validate that a change can be reverted right now and describe it without mutating.
 * Confirmation targets bind the change rev and its affected entity revisions.
 */
export function previewRevertChange(db: Database, rawRev: unknown): RevertPreview {
  const rev = parseChangeRev(rawRev);
  const row = validateRevertRow(db, rev);
  const patch = parseStoredPatch(row.patch_json);
  if (!patch) {
    throw new HistoryError("invalid", `Change ${row.rev} has no invertible patch.`);
  }
  const itemKeys: Array<{ type: EntityType; id: string }> = [];
  const seenKeys = new Set<string>();
  for (const item of patch.items) {
    const key = `${item.type}:${item.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    itemKeys.push({ type: item.type, id: item.id });
  }
  const preRows = new Map<string, RowSnapshot | null>();
  for (const entry of itemKeys) {
    preRows.set(`${entry.type}:${entry.id}`, snapshotEntity(db, entry.type, entry.id));
  }
  assertInverseAllowed(db, patch, preRows);
  const targets = [
    { id: `change:${row.rev}`, expected_rev: row.rev },
    ...patch.items.map((item) => ({
      id: `${item.type}:${item.id}`,
      expected_rev: Number(item.after?.rev ?? item.before?.rev ?? 0),
    })),
  ];
  return {
    rev: row.rev,
    actor: row.actor,
    actor_kind: row.actor_kind,
    op: row.op,
    summary: `Would revert change ${row.rev} (${row.op} by ${row.actor}).`,
    ids: [...new Set(patch.items.map((item) => item.id))],
    targets,
  };
}

export function revertChange(db: Database, rawRev: unknown, actor: Actor): RevertResult {
  assertGardenWritable(db);
  const rev = parseChangeRev(rawRev);
  return inImmediateTransaction(db, () => {
    const row = validateRevertRow(db, rev);
    return applyInverse(db, row, actor, "revert");
  });
}

/** Undo the person's most recent own change; agent and system changes are never touched. */
export function undoPersonChange(db: Database): RevertResult {
  assertGardenWritable(db);
  return inImmediateTransaction(db, () => {
    const excludedOps = ["revert", "undo", ...NON_REVERTABLE_OPS].map((op) => `'${op}'`).join(", ");
    const row = db
      .query<ChangeRow, []>(
        `SELECT ${CHANGE_COLUMNS} FROM changes
          WHERE actor_kind = 'person' AND reverted_by_rev IS NULL AND op NOT IN (${excludedOps})
          ORDER BY rev DESC LIMIT 1`,
      )
      .get();
    if (!row) throw new HistoryError("not_found", "There is nothing to undo.");
    return applyInverse(db, row, PERSON_ACTOR, "undo");
  });
}
