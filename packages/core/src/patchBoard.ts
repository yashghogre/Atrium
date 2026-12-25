import type { Database } from "bun:sqlite";
import { BoardError, applyBoardUpdateInTransaction, parseUpdateBoardInput } from "./boards";
import {
  CardError,
  createCardsInTransaction,
  deleteCardsInTransaction,
  getCard,
  updateCardsInTransaction,
} from "./cards";
import { createEdgesInTransaction, deleteEdgesInTransaction } from "./edges";
import { assertGardenWritable } from "./gardenSettings";
import {
  type Actor,
  captureOrders,
  type ChangeEventData,
  type ChangeRecord,
  diffOrders,
  type EntitySnapshot,
  type EntityType,
  eventForChange,
  PERSON_ACTOR,
  recordChange,
  type RowSnapshot,
} from "./history";
import { withImmediateTransaction } from "./store";

type PatchOp =
  | { op: "card.create"; card: unknown; ref?: string }
  | { op: "card.update"; id: string; patch: Record<string, unknown>; expected_rev: number }
  | { op: "card.delete"; id: string; expected_rev: number }
  | { op: "edge.create"; edge: unknown }
  | { op: "edge.delete"; id: string; expected_rev: number }
  | { op: "board.update"; patch: Record<string, unknown>; expected_rev?: number };

export interface PatchBoardInput {
  ops: PatchOp[];
  expected_rev?: number;
}

export interface PatchBoardResult {
  ids: string[];
  summary: string;
  change: ChangeRecord;
  event: ChangeEventData;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new CardError("invalid", `${label} must be a positive integer.`);
  }
  return value;
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new CardError("invalid", `${label} must be a non-empty string.`);
  }
  return value;
}

/** Validate the lightweight patch envelope; each payload is validated by its own domain code. */
export function parsePatchBoardInput(raw: unknown): PatchBoardInput {
  if (!isPlainObject(raw)) {
    throw new CardError("invalid", "patch_board input must be an object with ops.");
  }
  if (!Array.isArray(raw.ops) || raw.ops.length === 0) {
    throw new CardError("invalid", "ops must be a non-empty array.");
  }
  if (raw.ops.length > 100) {
    throw new CardError("invalid", "ops can contain at most 100 operations.");
  }
  let expectedRev: number | undefined;
  if (raw.expected_rev !== undefined) {
    expectedRev = positiveInt(raw.expected_rev, "expected_rev");
  }
  const ops: PatchOp[] = [];
  for (const [index, entry] of raw.ops.entries()) {
    if (!isPlainObject(entry)) {
      throw new CardError("invalid", `ops[${index}] must be an object.`);
    }
    const op = entry.op;
    const where = `ops[${index}]`;
    switch (op) {
      case "card.create": {
        if (!isPlainObject(entry.card)) {
          throw new CardError("invalid", `${where}.card must be a card object.`);
        }
        let ref: string | undefined;
        if (entry.ref !== undefined) {
          ref = nonEmptyString(entry.ref, `${where}.ref`);
          if (ref.length > 120) {
            throw new CardError("invalid", `${where}.ref must be 120 characters or fewer.`);
          }
        }
        ops.push({ op: "card.create", card: entry.card, ...(ref ? { ref } : {}) });
        break;
      }
      case "card.update": {
        if (!isPlainObject(entry.patch)) {
          throw new CardError("invalid", `${where}.patch must be an object.`);
        }
        ops.push({
          op: "card.update",
          id: nonEmptyString(entry.id, `${where}.id`),
          patch: entry.patch,
          expected_rev: positiveInt(entry.expected_rev, `${where}.expected_rev`),
        });
        break;
      }
      case "card.delete": {
        ops.push({
          op: "card.delete",
          id: nonEmptyString(entry.id, `${where}.id`),
          expected_rev: positiveInt(entry.expected_rev, `${where}.expected_rev`),
        });
        break;
      }
      case "edge.create": {
        if (!isPlainObject(entry.edge)) {
          throw new CardError("invalid", `${where}.edge must be an edge object.`);
        }
        ops.push({ op: "edge.create", edge: entry.edge });
        break;
      }
      case "edge.delete": {
        ops.push({
          op: "edge.delete",
          id: nonEmptyString(entry.id, `${where}.id`),
          expected_rev: positiveInt(entry.expected_rev, `${where}.expected_rev`),
        });
        break;
      }
      case "board.update": {
        if (!isPlainObject(entry.patch)) {
          throw new CardError("invalid", `${where}.patch must be an object.`);
        }
        const opExpected =
          entry.expected_rev === undefined
            ? undefined
            : positiveInt(entry.expected_rev, `${where}.expected_rev`);
        ops.push({
          op: "board.update",
          patch: entry.patch,
          ...(opExpected !== undefined ? { expected_rev: opExpected } : {}),
        });
        break;
      }
      default:
        throw new CardError(
          "invalid",
          `${where}.op must be card.create, card.update, card.delete, edge.create, edge.delete or board.update.`,
        );
    }
  }
  return { ops, ...(expectedRev !== undefined ? { expected_rev: expectedRev } : {}) };
}

function resolveId(value: unknown, refs: Map<string, string>, label: string): string {
  const raw = nonEmptyString(value, label);
  return refs.get(raw) ?? raw;
}

function resolveParentRef(card: Record<string, unknown>, refs: Map<string, string>): unknown {
  let result = card;
  if (typeof card.parent_id === "string" && refs.has(card.parent_id)) {
    result = { ...result, parent_id: refs.get(card.parent_id) };
  }
  if (isPlainObject(card.body)) {
    const target = card.body.target_board_id;
    if (typeof target === "string" && refs.has(target)) {
      result = { ...result, body: { ...card.body, target_board_id: refs.get(target) } };
    }
  }
  return result;
}

function resolvePatchRefs(
  patch: Record<string, unknown>,
  refs: Map<string, string>,
): Record<string, unknown> {
  if (typeof patch.parent_id === "string" && refs.has(patch.parent_id)) {
    return { ...patch, parent_id: refs.get(patch.parent_id) };
  }
  return patch;
}

function resolveEdgeRefs(
  edge: Record<string, unknown>,
  refs: Map<string, string>,
): Record<string, unknown> {
  let result = edge;
  if (typeof edge.from_id === "string" && refs.has(edge.from_id)) {
    result = { ...result, from_id: refs.get(edge.from_id) };
  }
  if (typeof edge.to_id === "string" && refs.has(edge.to_id)) {
    result = { ...result, to_id: refs.get(edge.to_id) };
  }
  return result;
}

/**
 * Apply mixed Card, edge, Frame membership and Board metadata operations in one immediate
 * transaction: one change-log row, one undo/revert step, one event, all-or-nothing.
 */
export function patchBoard(
  db: Database,
  boardId: string,
  rawInput: unknown,
  actor: Actor = PERSON_ACTOR,
): PatchBoardResult {
  assertGardenWritable(db);
  const input = parsePatchBoardInput(rawInput);
  const nowMsValue = Date.now();
  const stamp = new Date(nowMsValue).toISOString();

  return withImmediateTransaction(db, () => {
    const beforeOrders = captureOrders(db);
    if (input.expected_rev !== undefined) {
      const board = db
        .query<{ rev: number }, [string]>("SELECT rev FROM boards WHERE id = ?")
        .get(boardId);
      if (!board) throw new CardError("not_found", `Board ${boardId} was not found.`);
      if (board.rev !== input.expected_rev) {
        throw new CardError(
          "stale_rev",
          `Board ${boardId} is at rev ${board.rev}; expected rev ${input.expected_rev}.`,
        );
      }
    }

    const refs = new Map<string, string>();
    const merged = new Map<
      string,
      { type: EntityType; id: string; before: RowSnapshot | null; after: RowSnapshot | null }
    >();
    const summaries: string[] = [];

    const mergeItems = (items: EntitySnapshot[]) => {
      for (const item of items) {
        const key = `${item.type}:${item.id}`;
        const existing = merged.get(key);
        if (existing) existing.after = item.after;
        else
          merged.set(key, {
            type: item.type,
            id: item.id,
            before: item.before,
            after: item.after,
          });
      }
    };

    for (const op of input.ops) {
      switch (op.op) {
        case "card.create": {
          if (op.ref !== undefined) {
            if (refs.has(op.ref) || getCard(db, op.ref)) {
              throw new CardError("invalid", `ref "${op.ref}" is already in use.`);
            }
          }
          const card = resolveParentRef(op.card as Record<string, unknown>, refs);
          const part = createCardsInTransaction(db, boardId, [card], actor, stamp);
          const created = part.cards[0];
          if (!created) throw new Error("Card was not created.");
          if (op.ref !== undefined) refs.set(op.ref, created.id);
          mergeItems(part.items);
          summaries.push(part.summary);
          break;
        }
        case "card.update": {
          const id = resolveId(op.id, refs, "card.update.id");
          const patch = resolvePatchRefs(op.patch, refs);
          const part = updateCardsInTransaction(
            db,
            [{ id, patch, expected_rev: op.expected_rev }],
            actor,
            stamp,
          );
          mergeItems(part.items);
          summaries.push(part.summary);
          break;
        }
        case "card.delete": {
          const id = resolveId(op.id, refs, "card.delete.id");
          const part = deleteCardsInTransaction(
            db,
            [{ id, expected_rev: op.expected_rev }],
            actor,
            stamp,
          );
          mergeItems(part.items);
          summaries.push(part.summary);
          break;
        }
        case "edge.create": {
          const edge = resolveEdgeRefs(op.edge as Record<string, unknown>, refs);
          const part = createEdgesInTransaction(db, boardId, [edge]);
          mergeItems(part.items);
          summaries.push(part.summary);
          break;
        }
        case "edge.delete": {
          const id = resolveId(op.id, refs, "edge.delete.id");
          const part = deleteEdgesInTransaction(db, [{ id, expected_rev: op.expected_rev }]);
          mergeItems(part.items);
          summaries.push(part.summary);
          break;
        }
        case "board.update": {
          const expectedRev = op.expected_rev ?? input.expected_rev;
          if (expectedRev === undefined) {
            throw new BoardError(
              "invalid",
              "expected_rev is required for board.update on the op or the patch_board call.",
            );
          }
          const parsed = parseUpdateBoardInput({ ...op.patch, expected_rev: expectedRev });
          const applied = applyBoardUpdateInTransaction(db, boardId, parsed, nowMsValue, stamp);
          mergeItems(applied.items);
          summaries.push(applied.summary);
          break;
        }
      }
    }

    const items: EntitySnapshot[] = [...merged.values()].filter(
      (item) => item.before !== null || item.after !== null,
    );
    const ids: string[] = [];
    for (const item of items) {
      if (!ids.includes(item.id)) ids.push(item.id);
    }
    const summary = summaries.length > 0 ? summaries.join(" ") : "Patched board.";
    const change = recordChange(db, {
      actor,
      op: "board.patch",
      board_id: boardId,
      node_id: items.find((item) => item.type === "card")?.id ?? null,
      patch: {
        summary,
        items,
        orders: diffOrders(beforeOrders, captureOrders(db)),
      },
      createdAt: stamp,
    });
    return { ids, summary, change, event: eventForChange(change) };
  });
}
