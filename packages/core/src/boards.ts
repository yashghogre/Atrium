import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { listCards, parseCamera } from "./cards";
import { nowMs } from "./clock";
import { listEdges } from "./edges";
import { assertGardenWritable } from "./gardenSettings";
import {
  type Actor,
  boardEvent,
  captureOrders,
  type ChangeEventData,
  type ChangeRecord,
  diffOrders,
  type EntitySnapshot,
  entityItem,
  eventForChange,
  PERSON_ACTOR,
  recordChange,
  snapshotBoard,
  snapshotCard,
  snapshotDiagram,
  snapshotEdge,
  SYSTEM_ACTOR,
} from "./history";
import { type GardenStore, withImmediateTransaction } from "./store";
import { type BuiltinTemplate, getBuiltinTemplate } from "./templates";
import type { BoardDetail, BoardSummary, BoardType, Space } from "./types";
import {
  findUserTemplate,
  type StoredUserTemplate,
  UserTemplateError,
  writeUserTemplateSnapshot,
} from "./userTemplates";

/** A Temporary Board moves to Archive 7 days after its last activity (open or edit). */
export const TEMP_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const CREATABLE_TYPES: readonly BoardType[] = ["brain", "plan", "research", "decision"];
const CREATABLE_SPACES: readonly Space[] = ["brain", "work"];
const DEFAULT_TITLES: Record<"brain" | "plan" | "research" | "decision", string> = {
  brain: "Untitled brain board",
  plan: "Untitled plan",
  research: "Untitled research",
  decision: "Untitled decision",
};

export type BoardErrorCode = "invalid" | "not_found" | "forbidden" | "stale_rev";

/** Structured domain error; the daemon maps the code to an HTTP status. */
export class BoardError extends Error {
  readonly code: BoardErrorCode;

  constructor(code: BoardErrorCode, message: string) {
    super(message);
    this.name = "BoardError";
    this.code = code;
  }
}

export interface BoardRow {
  id: string;
  space: Space;
  type: BoardType;
  title: string;
  temp_until: string | null;
  status: "active" | "archived";
  sort_order: number;
  rev: number;
  camera_json: string;
  card_count: number;
  created_at: string;
  updated_at: string;
}

const BOARD_SELECT = `SELECT b.id, b.space, b.type, b.title, b.temp_until, b.status, b.sort_order,
       b.rev, b.camera_json, b.created_at, b.updated_at,
       (SELECT COUNT(*) FROM nodes n WHERE n.board_id = b.id) AS card_count
  FROM boards b`;

const SPACE_ORDER_SQL = `CASE b.space
    WHEN 'map' THEN 0 WHEN 'brain' THEN 1 WHEN 'work' THEN 2
    WHEN 'inbox' THEN 3 ELSE 4 END`;

function toSummary(gardenId: string, row: BoardRow): BoardSummary {
  const { temp_until, camera_json: _cameraJson, ...rest } = row;
  return { ...rest, garden_id: gardenId, temporary: temp_until !== null, temp_until };
}

function readBoardRow(db: Database, boardId: string): BoardRow | null {
  return db.query<BoardRow, [string]>(`${BOARD_SELECT} WHERE b.id = ?`).get(boardId);
}

function spaceBoardIds(db: Database, space: Space): string[] {
  return db
    .query<{ id: string }, [string]>(
      `SELECT id FROM boards WHERE space = ? ORDER BY sort_order ASC, created_at ASC, id ASC`,
    )
    .all(space)
    .map((row) => row.id);
}

/** Persist dense 0..n-1 positions for one Space; incidental shifts do not bump rev. */
function writeOrders(db: Database, ids: string[]): void {
  const update = db.query("UPDATE boards SET sort_order = ? WHERE id = ? AND sort_order != ?");
  for (const [index, id] of ids.entries()) update.run(index, id, index);
}

/** Move one Board to the end of Archive whole, clearing its Temporary flag. */
function archiveBoardRow(db: Database, board: BoardRow, stamp: string, title = board.title): void {
  const oldSpace = board.space;
  const archiveIds = spaceBoardIds(db, "archive").filter((id) => id !== board.id);
  archiveIds.push(board.id);
  db.query(
    `UPDATE boards
        SET space = 'archive', status = 'archived', temp_until = NULL, title = ?,
            rev = rev + 1, updated_at = ?
      WHERE id = ?`,
  ).run(title, stamp, board.id);
  writeOrders(db, archiveIds);
  if (oldSpace !== "archive") {
    writeOrders(
      db,
      spaceBoardIds(db, oldSpace).filter((id) => id !== board.id),
    );
  }
}

/**
 * Deterministically move every active Temporary Board whose 7 days have elapsed to Archive.
 * Called on every Board access (list, open, create, update) before the operation runs.
 */
export function expireTemporaryBoards(
  store: GardenStore,
  now = nowMs(),
  events?: ChangeEventData[],
): string[] {
  const db = store.database;
  const stamp = new Date(now).toISOString();
  const due = db
    .query<{ id: string }, [string]>(
      `SELECT id FROM boards
        WHERE temp_until IS NOT NULL AND temp_until <= ? AND status = 'active'
        ORDER BY temp_until ASC, id ASC`,
    )
    .all(stamp);
  if (due.length === 0) return [];

  return withImmediateTransaction(db, () => {
    const beforeOrders = captureOrders(db);
    const moved: Array<{ id: string; before: ReturnType<typeof snapshotBoard> }> = [];
    for (const candidate of due) {
      const board = readBoardRow(db, candidate.id);
      if (!board) continue;
      if (board.status !== "active" || board.temp_until === null) continue;
      if (board.space === "map" || board.space === "inbox") continue;
      if (Date.parse(board.temp_until) > now) continue;
      const before = snapshotBoard(db, board.id);
      archiveBoardRow(db, board, stamp);
      moved.push({ id: board.id, before });
    }
    if (moved.length > 0) {
      const afterOrders = captureOrders(db);
      const items = moved.flatMap((entry) => {
        const after = snapshotBoard(db, entry.id);
        const item = entityItem("board", entry.id, entry.before, after);
        return item ? [item] : [];
      });
      const change = recordChange(db, {
        actor: SYSTEM_ACTOR,
        op: "board.expire",
        board_id: moved[0]?.id ?? null,
        node_id: null,
        patch: {
          summary: `Archived ${moved.length} expired temporary board${moved.length === 1 ? "" : "s"}.`,
          items,
          orders: diffOrders(beforeOrders, afterOrders),
        },
        createdAt: stamp,
      });
      events?.push(eventForChange(change));
    }
    return moved.map((entry) => entry.id);
  });
}

/** List every Board in the Garden, sweeping expired Temporary Boards first. */
export function listBoards(
  store: GardenStore,
  gardenId: string,
  events?: ChangeEventData[],
): BoardSummary[] {
  expireTemporaryBoards(store, nowMs(), events);
  const rows = store.database
    .query<BoardRow, []>(
      `${BOARD_SELECT} ORDER BY ${SPACE_ORDER_SQL}, b.sort_order ASC, b.created_at ASC, b.id ASC`,
    )
    .all();
  return rows.map((row) => toSummary(gardenId, row));
}

/**
 * Read one Board and its Cards. Opening a live Temporary Board refreshes activity
 * (temp_until = now + 7 days) and bumps its rev; other Boards are not written.
 */
export function getBoard(
  store: GardenStore,
  gardenId: string,
  boardId: string,
  options: { touch?: boolean; events?: ChangeEventData[] } = {},
): BoardDetail | null {
  const db = store.database;
  const now = nowMs();
  expireTemporaryBoards(store, now, options.events);
  let row = readBoardRow(db, boardId);
  if (!row) return null;

  if (options.touch !== false && row.status === "active" && row.temp_until !== null) {
    const stamp = new Date(now).toISOString();
    const tempUntil = new Date(now + TEMP_TTL_MS).toISOString();
    withImmediateTransaction(db, () => {
      db.query(
        `UPDATE boards SET temp_until = ?, rev = rev + 1, updated_at = ?
          WHERE id = ? AND status = 'active' AND temp_until IS NOT NULL`,
      ).run(tempUntil, stamp, boardId);
    });
    row = readBoardRow(db, boardId) ?? row;
    options.events?.push(boardEvent("board.touch", boardId, row.rev, SYSTEM_ACTOR, stamp));
  }
  return {
    board: toSummary(gardenId, row),
    cards: listCards(db, boardId),
    edges: listEdges(db, boardId),
    camera: parseCamera(row.camera_json),
  };
}

export interface CreateBoardInput {
  type?: unknown;
  template?: unknown;
  space?: unknown;
  title?: unknown;
  temporary?: unknown;
  order?: unknown;
}

function insertStarterCards(
  db: Database,
  boardId: string,
  template: BuiltinTemplate,
  stamp: string,
): string[] {
  const insert = db.query(
    `INSERT INTO nodes (id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
                        rev, source_paths_json, verified_commit, status, tags_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 1, ?, ?, ?, ?, NULL, ?)`,
  );
  const ids: string[] = [];
  template.cards.forEach((starter, index) => {
    const id = randomUUID();
    ids.push(id);
    const parentId = starter.parent === undefined ? null : (ids[starter.parent] ?? null);
    insert.run(
      id,
      boardId,
      starter.kind,
      starter.x,
      starter.y,
      starter.w,
      starter.h,
      starter.rot,
      index,
      parentId,
      JSON.stringify({ text: starter.text }),
      JSON.stringify(starter.source_paths ?? []),
      starter.verified_commit ?? null,
      starter.status ?? null,
      JSON.stringify(starter.tags ?? []),
      stamp,
    );
  });
  return ids;
}

export interface BoardCreateResult {
  detail: BoardDetail;
  change: ChangeRecord;
  event: ChangeEventData;
}

/**
 * Create a typed Board in Brain or Work, optionally from a built-in Template snapshot.
 * Template copies are plain Cards; the Template stays read-only in core.
 */
export function createBoard(
  store: GardenStore,
  gardenId: string,
  input: CreateBoardInput = {},
  actor: Actor = PERSON_ACTOR,
  events?: ChangeEventData[],
): BoardCreateResult {
  assertGardenWritable(store.database);
  expireTemporaryBoards(store, nowMs(), events);

  let template: BuiltinTemplate | null = null;
  let userTemplate: StoredUserTemplate | null = null;
  if (input.template !== undefined) {
    if (typeof input.template !== "string" || input.template.trim() === "") {
      throw new BoardError(
        "invalid",
        "template must be a built-in template id or a saved template name or id.",
      );
    }
    const reference = input.template.trim();
    template = getBuiltinTemplate(reference);
    if (!template) {
      try {
        userTemplate = findUserTemplate(store.database, reference);
      } catch (error) {
        if (error instanceof UserTemplateError) throw new BoardError(error.code, error.message);
        throw error;
      }
      if (!userTemplate) {
        throw new BoardError(
          "invalid",
          `Unknown template "${input.template}". Built-in templates: map, brain, plan, research, decision, tracker, temporary. Saved templates are matched by id or name.`,
        );
      }
    }
    if (template && !template.creatable) {
      throw new BoardError(
        "invalid",
        `The ${template.name} template is reserved for the fixed ${template.name} board.`,
      );
    }
  }

  let requestedType: BoardType | undefined;
  if (input.type !== undefined) {
    if (typeof input.type !== "string") {
      throw new BoardError("invalid", "type must be a board type.");
    }
    if (input.type === "map" || input.type === "inbox") {
      throw new BoardError(
        "invalid",
        `Boards of type ${input.type} are fixed and cannot be created.`,
      );
    }
    if (!CREATABLE_TYPES.includes(input.type as BoardType)) {
      throw new BoardError(
        "invalid",
        `Unknown board type "${input.type}". Use brain, plan, research or decision.`,
      );
    }
    requestedType = input.type as BoardType;
  }

  let requestedSpace: Space | undefined;
  if (input.space !== undefined) {
    if (typeof input.space !== "string") {
      throw new BoardError("invalid", "space must be a space name.");
    }
    if (input.space === "map" || input.space === "inbox") {
      throw new BoardError(
        "invalid",
        `Boards cannot be created in the fixed ${input.space} Space; Map and Inbox each hold one fixed board.`,
      );
    }
    if (input.space === "archive") {
      throw new BoardError(
        "invalid",
        "Boards cannot be created directly in Archive; archive an existing board instead.",
      );
    }
    if (!CREATABLE_SPACES.includes(input.space as Space)) {
      throw new BoardError(
        "invalid",
        `Unknown space "${input.space}". Boards can be created in brain or work.`,
      );
    }
    requestedSpace = input.space as Space;
  }

  if (!template && !userTemplate && !requestedType) {
    throw new BoardError("invalid", "A new board needs a type or a template.");
  }

  const savedBoard = userTemplate?.snapshot.board;
  const templateSpace =
    template?.space ??
    (savedBoard && (savedBoard.space === "brain" || savedBoard.space === "work")
      ? savedBoard.space
      : null);
  const space: Space =
    requestedSpace ??
    (templateSpace === "brain" || templateSpace === "work" ? templateSpace : "work");
  const savedType =
    savedBoard && CREATABLE_TYPES.includes(savedBoard.type as BoardType)
      ? (savedBoard.type as BoardType)
      : undefined;
  const type: BoardType =
    requestedType ?? template?.type ?? savedType ?? (space === "brain" ? "brain" : "plan");
  if (!CREATABLE_TYPES.includes(type)) {
    throw new BoardError("invalid", `Boards of type ${type} cannot be created.`);
  }

  let title: string;
  if (input.title !== undefined) {
    if (typeof input.title !== "string") {
      throw new BoardError("invalid", "title must be a string.");
    }
    title = input.title.trim();
    if (!title) throw new BoardError("invalid", "title cannot be empty.");
    if (title.length > 160) {
      throw new BoardError("invalid", "title must be 160 characters or fewer.");
    }
  } else {
    // Saved templates name the new Board after the template so copies stay distinguishable.
    title =
      template?.title ?? userTemplate?.name ?? DEFAULT_TITLES[type as keyof typeof DEFAULT_TITLES];
  }

  let temporary = template?.temporary ?? false;
  if (input.temporary !== undefined) {
    if (typeof input.temporary !== "boolean") {
      throw new BoardError("invalid", "temporary must be true or false.");
    }
    temporary = input.temporary;
  }

  let order: number | undefined;
  if (input.order !== undefined) {
    if (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0) {
      throw new BoardError("invalid", "order must be an integer starting at 0.");
    }
    order = input.order;
  }

  const boardId = randomUUID();
  const now = nowMs();
  const stamp = new Date(now).toISOString();
  const tempUntil = temporary ? new Date(now + TEMP_TTL_MS).toISOString() : null;

  const { change, event } = withImmediateTransaction(store.database, () => {
    const db = store.database;
    const beforeOrders = captureOrders(db);
    const existing = spaceBoardIds(db, space);
    const insertAt = order ?? existing.length;
    if (insertAt > existing.length) {
      throw new BoardError(
        "invalid",
        `order ${insertAt} is out of range for ${space}; use 0 to ${existing.length}.`,
      );
    }
    db.query(
      `INSERT INTO boards (id, space, type, title, temp_until, status, sort_order, rev, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, 1, ?, ?)`,
    ).run(boardId, space, type, title, tempUntil, insertAt, stamp, stamp);
    const ordered = [...existing];
    ordered.splice(insertAt, 0, boardId);
    writeOrders(db, ordered);
    let createdCardIds: string[] = [];
    let createdEdgeIds: string[] = [];
    let createdDiagramIds: string[] = [];
    if (template) {
      createdCardIds = insertStarterCards(db, boardId, template, stamp);
    } else if (userTemplate) {
      try {
        const created = writeUserTemplateSnapshot(db, boardId, userTemplate.snapshot, stamp);
        createdCardIds = created.cards;
        createdEdgeIds = created.edges;
        createdDiagramIds = created.diagrams;
      } catch (error) {
        if (error instanceof UserTemplateError) throw new BoardError(error.code, error.message);
        throw error;
      }
    }
    const items = [];
    const boardItem = entityItem("board", boardId, null, snapshotBoard(db, boardId));
    if (boardItem) items.push(boardItem);
    for (const id of createdCardIds) {
      const item = entityItem("card", id, null, snapshotCard(db, id));
      if (item) items.push(item);
    }
    for (const id of createdEdgeIds) {
      const item = entityItem("edge", id, null, snapshotEdge(db, id));
      if (item) items.push(item);
    }
    for (const id of createdDiagramIds) {
      const item = entityItem("diagram", id, null, snapshotDiagram(db, id));
      if (item) items.push(item);
    }
    const summary = `Created ${type} board "${title}" in ${space}.`;
    const change = recordChange(db, {
      actor,
      op: "board.create",
      board_id: boardId,
      node_id: null,
      patch: {
        summary,
        items,
        orders: diffOrders(beforeOrders, captureOrders(db)),
      },
      createdAt: stamp,
    });
    return { change, event: eventForChange(change) };
  });

  const detail = getBoard(store, gardenId, boardId, { touch: false });
  if (!detail) throw new BoardError("not_found", `Board ${boardId} was not found after creation.`);
  return { detail, change, event };
}

export interface UpdateBoardInput {
  title?: unknown;
  space?: unknown;
  order?: unknown;
  archive?: unknown;
  temporary?: unknown;
  keep?: unknown;
  expected_rev?: unknown;
}

export interface BoardUpdateResult {
  board: BoardSummary;
  summary: string;
  change: ChangeRecord | null;
  event: ChangeEventData | null;
}

function spaceLabel(space: Space): string {
  return space.charAt(0).toUpperCase() + space.slice(1);
}

/**
 * Update one Board: rename, move/reorder between Brain and Work, archive, set or clear
 * Temporary, or Keep it. Every accepted edit bumps rev and refreshes a Temporary Board's
 * 7-day activity window. Invalid combinations fail with a structured BoardError.
 */
export interface ParsedBoardUpdate {
  newTitle?: string;
  nextSpace?: "brain" | "work";
  order?: number;
  archiveRequested: boolean;
  keepRequested: boolean;
  temporary?: boolean;
  expectedRev: number;
}

/** Validate and normalize update_board input before any transaction starts. */
export function parseUpdateBoardInput(input: UpdateBoardInput = {}): ParsedBoardUpdate {
  let newTitle: string | undefined;
  if (input.title !== undefined) {
    if (typeof input.title !== "string") {
      throw new BoardError("invalid", "title must be a string.");
    }
    newTitle = input.title.trim();
    if (!newTitle) throw new BoardError("invalid", "title cannot be empty.");
    if (newTitle.length > 160) {
      throw new BoardError("invalid", "title must be 160 characters or fewer.");
    }
  }

  let nextSpace: "brain" | "work" | undefined;
  if (input.space !== undefined) {
    if (typeof input.space !== "string") {
      throw new BoardError("invalid", "space must be a space name.");
    }
    if (input.space === "archive") {
      throw new BoardError("invalid", "Use archive: true to move a Board to Archive.");
    }
    if (input.space === "map" || input.space === "inbox") {
      throw new BoardError(
        "invalid",
        `Boards cannot move to the fixed ${spaceLabel(input.space)} Space; move between Brain and Work only.`,
      );
    }
    if (input.space !== "brain" && input.space !== "work") {
      throw new BoardError(
        "invalid",
        `Unknown space "${input.space}". Boards can move between brain and work.`,
      );
    }
    nextSpace = input.space;
  }

  let order: number | undefined;
  if (input.order !== undefined) {
    if (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0) {
      throw new BoardError("invalid", "order must be an integer starting at 0.");
    }
    order = input.order;
  }

  for (const [field, value] of [
    ["archive", input.archive],
    ["temporary", input.temporary],
    ["keep", input.keep],
  ] as const) {
    if (value !== undefined && typeof value !== "boolean") {
      throw new BoardError("invalid", `${field} must be true or false.`);
    }
  }

  if (input.expected_rev === undefined) {
    throw new BoardError("invalid", "expected_rev is required.");
  }
  if (
    typeof input.expected_rev !== "number" ||
    !Number.isInteger(input.expected_rev) ||
    input.expected_rev < 1
  ) {
    throw new BoardError("invalid", "expected_rev must be a positive integer.");
  }
  const expectedRev = input.expected_rev;

  const archiveRequested = input.archive === true;
  const keepRequested = input.keep === true;
  const hasChanges =
    newTitle !== undefined ||
    nextSpace !== undefined ||
    order !== undefined ||
    archiveRequested ||
    input.temporary !== undefined ||
    input.keep === true;
  if (!hasChanges) {
    throw new BoardError("invalid", "No board changes were supplied.");
  }
  if (input.temporary === true && keepRequested) {
    throw new BoardError("invalid", "keep: true and temporary: true cannot be combined.");
  }
  if (archiveRequested && input.temporary === true) {
    throw new BoardError("invalid", "A board cannot be archived and made temporary together.");
  }
  if (archiveRequested && order !== undefined) {
    throw new BoardError("invalid", "order cannot be combined with archiving a board.");
  }
  if (archiveRequested && nextSpace !== undefined) {
    throw new BoardError("invalid", "space cannot be combined with archive: true.");
  }
  return {
    newTitle,
    nextSpace,
    order,
    archiveRequested,
    keepRequested,
    temporary: input.temporary as boolean | undefined,
    expectedRev,
  };
}

export interface BoardUpdateApplication {
  row: BoardRow;
  summary: string;
  items: EntitySnapshot[];
  mutated: boolean;
  op: "board.update" | "board.archive";
}

/** Apply a parsed Board update inside the caller's immediate transaction. */
export function applyBoardUpdateInTransaction(
  db: Database,
  boardId: string,
  parsed: ParsedBoardUpdate,
  nowMsValue: number,
  stamp: string,
): BoardUpdateApplication {
  const board = readBoardRow(db, boardId);
  if (!board) throw new BoardError("not_found", `Board ${boardId} was not found.`);
  if (parsed.expectedRev !== board.rev) {
    throw new BoardError(
      "stale_rev",
      `Board ${boardId} is at rev ${board.rev}; expected rev ${parsed.expectedRev}.`,
    );
  }

  const fixedName =
    board.type === "map" || board.space === "map"
      ? "Map"
      : board.type === "inbox" || board.space === "inbox"
        ? "Inbox"
        : null;
  if (fixedName) {
    throw new BoardError(
      "invalid",
      `The ${fixedName} board is fixed in ${fixedName} and cannot be renamed, moved, archived or made temporary.`,
    );
  }

  const beforeBoard = snapshotBoard(db, boardId);
  const op = parsed.archiveRequested ? "board.archive" : "board.update";
  const finish = (row: BoardRow, summary: string, mutated: boolean): BoardUpdateApplication => {
    const items: EntitySnapshot[] = [];
    if (mutated) {
      const afterBoard = snapshotBoard(db, boardId);
      const boardItem = entityItem("board", boardId, beforeBoard, afterBoard);
      if (boardItem) items.push(boardItem);
    }
    return { row, summary, items, mutated, op };
  };

  const { newTitle, nextSpace, order, archiveRequested, keepRequested } = parsed;

  if (board.status === "archived") {
    if (nextSpace !== undefined || order !== undefined) {
      throw new BoardError("invalid", "Archived boards stay in Archive; they cannot be moved.");
    }
    if (parsed.temporary === true || keepRequested) {
      throw new BoardError(
        "invalid",
        "Archived boards cannot be temporary; Keep applies only to active temporary boards.",
      );
    }
    if (newTitle === undefined) {
      return finish(board, "Board is already archived; nothing changed.", false);
    }
    db.query("UPDATE boards SET title = ?, rev = rev + 1, updated_at = ? WHERE id = ?").run(
      newTitle,
      stamp,
      board.id,
    );
    const row = readBoardRow(db, boardId) ?? board;
    return finish(row, `Renamed archived board to "${newTitle}".`, true);
  }

  if (archiveRequested) {
    const title = newTitle ?? board.title;
    archiveBoardRow(db, board, stamp, title);
    const row = readBoardRow(db, boardId) ?? board;
    return finish(row, `Archived board "${title}".`, true);
  }

  const parts: string[] = [];
  const title = newTitle ?? board.title;
  if (newTitle !== undefined) parts.push(`Renamed board to "${newTitle}".`);

  const targetSpace = nextSpace ?? board.space;
  const moved = targetSpace !== board.space;
  let targetIds: string[] | null = null;
  if (moved || order !== undefined) {
    const existing = spaceBoardIds(db, targetSpace).filter((id) => id !== board.id);
    const insertAt = order ?? existing.length;
    if (insertAt > existing.length) {
      throw new BoardError(
        "invalid",
        `order ${insertAt} is out of range for ${targetSpace}; use 0 to ${existing.length}.`,
      );
    }
    const ordered = [...existing];
    ordered.splice(insertAt, 0, board.id);
    targetIds = ordered;
    if (moved && order !== undefined) {
      parts.push(`Moved board to ${spaceLabel(targetSpace)} at position ${insertAt + 1}.`);
    } else if (moved) {
      parts.push(`Moved board to ${spaceLabel(targetSpace)}.`);
    } else {
      parts.push(`Reordered board in ${spaceLabel(targetSpace)} to position ${insertAt + 1}.`);
    }
  }

  let tempUntil = board.temp_until;
  const clearedTemp = keepRequested || parsed.temporary === false;
  if (clearedTemp) {
    tempUntil = null;
    parts.push(keepRequested ? "Kept board; temporary flag cleared." : "Temporary flag cleared.");
  } else if (parsed.temporary === true) {
    tempUntil = new Date(nowMsValue + TEMP_TTL_MS).toISOString();
    parts.push("Board is now temporary; it archives after 7 days without activity.");
  } else if (tempUntil !== null) {
    tempUntil = new Date(nowMsValue + TEMP_TTL_MS).toISOString();
    parts.push("Temporary board activity refreshed.");
  }

  db.query(
    `UPDATE boards
        SET title = ?, space = ?, temp_until = ?, rev = rev + 1, updated_at = ?
      WHERE id = ?`,
  ).run(title, targetSpace, tempUntil, stamp, board.id);

  const oldSpace = board.space;
  if (targetIds) writeOrders(db, targetIds);
  if (moved) writeOrders(db, spaceBoardIds(db, oldSpace));

  const row = readBoardRow(db, boardId) ?? board;
  return finish(row, parts.length > 0 ? parts.join(" ") : "Board updated.", true);
}

/**
 * Update one Board: rename, move/reorder between Brain and Work, archive, set or clear
 * Temporary, or Keep it. Every accepted edit bumps rev and refreshes a Temporary Board's
 * 7-day activity window. Invalid combinations fail with a structured BoardError.
 */
export function updateBoard(
  store: GardenStore,
  gardenId: string,
  boardId: string,
  input: UpdateBoardInput = {},
  actor: Actor = PERSON_ACTOR,
  events?: ChangeEventData[],
): BoardUpdateResult {
  assertGardenWritable(store.database);
  const parsed = parseUpdateBoardInput(input);
  const now = nowMs();
  expireTemporaryBoards(store, now, events);

  const result = withImmediateTransaction(store.database, () => {
    const db = store.database;
    const beforeOrders = captureOrders(db);
    const stamp = new Date(now).toISOString();
    const applied = applyBoardUpdateInTransaction(db, boardId, parsed, now, stamp);
    if (!applied.mutated) {
      return {
        row: applied.row,
        summary: applied.summary,
        change: null as ChangeRecord | null,
        event: null as ChangeEventData | null,
      };
    }
    const change = recordChange(db, {
      actor,
      op: applied.op,
      board_id: boardId,
      node_id: null,
      patch: {
        summary: applied.summary,
        items: applied.items,
        orders: diffOrders(beforeOrders, captureOrders(db)),
      },
      createdAt: stamp,
    });
    return { row: applied.row, summary: applied.summary, change, event: eventForChange(change) };
  });

  return {
    board: toSummary(gardenId, result.row),
    summary: result.summary,
    change: result.change,
    event: result.event,
  };
}
