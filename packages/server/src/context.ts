import {
  type BoardSummary,
  type Camera,
  DEFAULT_CAMERA,
  type GardenRecord,
  type GardenStore,
  latestChangeRev,
  listBoards,
  listCards,
  listRecentChanges,
  summarizeCard,
} from "@atrium/core";

export type ContextErrorCode = "invalid" | "not_found";

/** Structured error for live UI context reads and updates. */
export class ContextError extends Error {
  readonly code: ContextErrorCode;

  constructor(code: ContextErrorCode, message: string) {
    super(message);
    this.name = "ContextError";
    this.code = code;
  }
}

/** What the Web UI publishes: active Board, selection, diagram selection and camera. */
export interface UiContextInput {
  board_id: string | null;
  selected_card_ids: string[];
  selected_diagram_node_ids: string[];
  selected_diagram_id: string | null;
  camera: Camera;
}

/** Daemon-memory context for one Garden; never persisted to the Garden database. */
export interface StoredUiContext extends UiContextInput {
  updated_at: string;
}

function invalid(message: string): never {
  throw new ContextError("invalid", message);
}

function parseOptionalId(raw: unknown, name: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > 200) {
    invalid(`${name} must be a non-empty string or null.`);
  }
  return raw;
}

function parseIdList(raw: unknown, name: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) invalid(`${name} must be an array of strings.`);
  if (raw.length > 500) invalid(`${name} accepts at most 500 entries.`);
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim() === "" || item.length > 200) {
      invalid(`${name} entries must be non-empty strings.`);
    }
    if (!ids.includes(item)) ids.push(item);
  }
  return ids;
}

function parseCamera(raw: unknown): Camera {
  if (raw === undefined || raw === null) return { ...DEFAULT_CAMERA };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    invalid("camera must be an object with finite x, y and z.");
  }
  const { x, y, z } = raw as Record<string, unknown>;
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y) ||
    typeof z !== "number" ||
    !Number.isFinite(z) ||
    z < 0.05 ||
    z > 20
  ) {
    invalid("camera must have finite x, y and z with z between 0.05 and 20.");
  }
  return { x, y, z };
}

/** Validate and normalize a UI context publish body. */
export function parseUiContextInput(raw: unknown): UiContextInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    invalid("Context body must be a JSON object.");
  }
  const body = raw as Record<string, unknown>;
  return {
    board_id: parseOptionalId(body.board_id, "board_id"),
    selected_card_ids: parseIdList(body.selected_card_ids, "selected_card_ids"),
    selected_diagram_node_ids: parseIdList(
      body.selected_diagram_node_ids,
      "selected_diagram_node_ids",
    ),
    selected_diagram_id: parseOptionalId(body.selected_diagram_id, "selected_diagram_id"),
    camera: parseCamera(body.camera),
  };
}

export interface ContextBoard {
  id: string;
  space: string;
  type: string;
  title: string;
  status: string;
  temporary: boolean;
  temp_until: string | null;
  sort_order: number;
  rev: number;
  card_count: number;
  updated_at: string;
}

export interface ContextCard {
  id: string;
  board_id: string;
  kind: string;
  title: string;
  snippet: string;
  status: string | null;
  tags: string[];
  rev: number;
}

export interface RecentChangeView {
  rev: number;
  actor: string;
  actor_kind: string;
  op: string;
  board_id: string | null;
  node_id: string | null;
  summary: string;
  created_at: string;
}

export interface GardenContext {
  garden: { id: string; name: string; path: string };
  source: "ui" | "fallback";
  active_board: ContextBoard | null;
  selected_cards: ContextCard[];
  selected_diagram_id: string | null;
  selected_diagram_node_ids: string[];
  camera: Camera;
  recent_changes: RecentChangeView[];
  latest_rev: number;
  updated_at: string | null;
}

function boardView(board: BoardSummary): ContextBoard {
  return {
    id: board.id,
    space: board.space,
    type: board.type,
    title: board.title,
    status: board.status,
    temporary: board.temporary,
    temp_until: board.temp_until,
    sort_order: board.sort_order,
    rev: board.rev,
    card_count: board.card_count,
    updated_at: board.updated_at,
  };
}

/**
 * Resolve what the person is looking at from daemon-memory UI context, falling back to
 * the requested Board or the Garden's Map Board, an empty selection, default camera and
 * recent changes from the change log.
 */
export function readGardenContext(
  store: GardenStore,
  garden: GardenRecord,
  boardIdParam: string | undefined,
  stored: StoredUiContext | undefined,
): GardenContext {
  const boards = listBoards(store, garden.id);
  const byId = new Map(boards.map((board) => [board.id, board]));

  let requestedBoard: BoardSummary | null = null;
  if (boardIdParam !== undefined) {
    const requested = byId.get(boardIdParam);
    if (!requested) {
      throw new ContextError("not_found", `Board ${boardIdParam} was not found in this Garden.`);
    }
    requestedBoard = requested;
  }

  const storedBoard = stored?.board_id ? (byId.get(stored.board_id) ?? null) : null;
  const active =
    requestedBoard ??
    storedBoard ??
    boards.find((board) => board.space === "map") ??
    boards[0] ??
    null;
  const uiActive = Boolean(stored && storedBoard && active && storedBoard.id === active.id);

  const selectedCards: ContextCard[] = [];
  if (uiActive && active && stored && stored.selected_card_ids.length > 0) {
    const cards = new Map(listCards(store.database, active.id).map((card) => [card.id, card]));
    for (const id of stored.selected_card_ids) {
      const card = cards.get(id);
      if (!card) continue;
      const { title, snippet } = summarizeCard(card);
      selectedCards.push({
        id: card.id,
        board_id: card.board_id,
        kind: card.kind,
        title,
        snippet,
        status: card.status,
        tags: [...card.tags],
        rev: card.rev,
      });
    }
  }

  const recent = listRecentChanges(store.database, { limit: 10 });
  return {
    garden: { id: garden.id, name: garden.name, path: garden.path },
    source: uiActive ? "ui" : "fallback",
    active_board: active ? boardView(active) : null,
    selected_cards: selectedCards,
    selected_diagram_id: uiActive && stored ? stored.selected_diagram_id : null,
    selected_diagram_node_ids: uiActive && stored ? [...stored.selected_diagram_node_ids] : [],
    camera: uiActive && stored ? { ...stored.camera } : { ...DEFAULT_CAMERA },
    recent_changes: recent.map((change) => ({
      rev: change.rev,
      actor: change.actor,
      actor_kind: change.actor_kind,
      op: change.op,
      board_id: change.board_id,
      node_id: change.node_id,
      summary: change.patch.summary,
      created_at: change.created_at,
    })),
    latest_rev: latestChangeRev(store.database),
    updated_at: uiActive && stored ? stored.updated_at : null,
  };
}
