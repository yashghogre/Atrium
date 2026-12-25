import type { Database } from "bun:sqlite";
import { type CardStatus, CARD_STATUSES } from "./cardProperties";
import { CARD_KINDS, FRAME_CARD_KIND } from "./cards";
import type { GardenStore } from "./store";
import type { Space } from "./types";

export type SearchErrorCode = "invalid" | "not_found";

/** Structured search error; the daemon maps the code to an HTTP status. */
export class SearchError extends Error {
  readonly code: SearchErrorCode;

  constructor(code: SearchErrorCode, message: string) {
    super(message);
    this.name = "SearchError";
    this.code = code;
  }
}

export const SEARCH_RESULT_KINDS = ["board", "card"] as const;
export type SearchResultKind = (typeof SEARCH_RESULT_KINDS)[number];

export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 100;

const CARD_KIND_VALUES: readonly string[] = [...CARD_KINDS, FRAME_CARD_KIND];

export interface SearchResult {
  kind: SearchResultKind;
  id: string;
  board_id: string;
  board_title: string;
  board_space: Space;
  card_kind: string | null;
  status: CardStatus | null;
  tags: string[];
  snippet: string;
}

export interface SearchCounts {
  boards: number;
  cards: number;
  total: number;
}

export interface SearchResponse {
  garden_id: string;
  query: string;
  counts: SearchCounts;
  results: SearchResult[];
}

export interface SearchInput {
  query?: unknown;
  board_id?: unknown;
  kinds?: unknown;
  tags?: unknown;
  limit?: unknown;
}

interface KindFilter {
  includeBoards: boolean;
  includeAllCards: boolean;
  cardKinds: string[];
}

interface NormalizedSearch {
  query: string;
  tokens: string[];
  boardId?: string;
  kinds?: KindFilter;
  tags?: string[];
  limit: number;
}

interface SearchRow {
  kind: SearchResultKind;
  id: string;
  board_id: string;
  board_title: string;
  board_space: Space;
  card_kind: string | null;
  status: string | null;
  tags_json: string;
  body_snippet: string;
  title_snippet: string;
}

function invalid(message: string): never {
  throw new SearchError("invalid", message);
}

function parseQuery(raw: unknown): string {
  if (typeof raw !== "string") invalid("query must be a non-empty string.");
  const query = raw.trim();
  if (query.length === 0) invalid("query must be a non-empty string.");
  if (query.length > 500) invalid("query must be 500 characters or fewer.");
  return query;
}

/** Split a query into plain word tokens so FTS5 operators in user text are never executed. */
export function tokenizeSearchQuery(query: string): string[] {
  const matches = query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return [...new Set(matches)];
}

function parseStringList(raw: unknown, field: "kinds" | "tags"): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) invalid(`${field} must be an array of strings.`);
  const values: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") invalid(`${field} must be an array of strings.`);
    const value = item.trim();
    if (value.length === 0) invalid(`${field} entries must be non-empty strings.`);
    if (field === "tags" && value.length > 80) {
      invalid("tags entries must be 80 characters or fewer.");
    }
    values.push(value);
  }
  if (values.length === 0) return undefined;
  if (values.length > 100) invalid(`${field} accepts at most 100 entries.`);
  return values;
}

function parseKinds(raw: unknown): KindFilter | undefined {
  const values = parseStringList(raw, "kinds");
  if (!values) return undefined;
  let includeBoards = false;
  let includeAllCards = false;
  const cardKinds: string[] = [];
  for (const rawKind of values) {
    const kind = rawKind.toLowerCase();
    if (kind === "board") {
      includeBoards = true;
    } else if (kind === "card") {
      includeAllCards = true;
    } else if (CARD_KIND_VALUES.includes(kind)) {
      if (!cardKinds.includes(kind)) cardKinds.push(kind);
    } else {
      invalid(
        `Unknown search kind "${rawKind}". Use board, card, or a Card kind (${CARD_KIND_VALUES.join(", ")}).`,
      );
    }
  }
  if (!includeBoards && !includeAllCards && cardKinds.length === 0) return undefined;
  return { includeBoards, includeAllCards, cardKinds };
}

function parseTags(raw: unknown): string[] | undefined {
  const values = parseStringList(raw, "tags");
  if (!values) return undefined;
  const normalized: string[] = [];
  for (const value of values) {
    const tag = value.toLowerCase();
    if (!normalized.includes(tag)) normalized.push(tag);
  }
  return normalized;
}

function parseLimit(raw: unknown): number {
  if (raw === undefined) return SEARCH_DEFAULT_LIMIT;
  if (typeof raw !== "number" || !Number.isInteger(raw)) {
    invalid(`limit must be an integer from 1 to ${SEARCH_MAX_LIMIT}.`);
  }
  if (raw < 1 || raw > SEARCH_MAX_LIMIT) {
    invalid(`limit must be an integer from 1 to ${SEARCH_MAX_LIMIT}.`);
  }
  return raw;
}

function normalizeInput(input: SearchInput): NormalizedSearch {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    invalid("Search input must be an object.");
  }
  const query = parseQuery(input.query);
  let boardId: string | undefined;
  if (input.board_id !== undefined) {
    if (typeof input.board_id !== "string" || input.board_id.trim() === "") {
      invalid("board_id must be a non-empty string.");
    }
    boardId = input.board_id.trim();
  }
  return {
    query,
    tokens: tokenizeSearchQuery(query),
    boardId,
    kinds: parseKinds(input.kinds),
    tags: parseTags(input.tags),
    limit: parseLimit(input.limit),
  };
}

function parseStoredTags(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // Stored JSON that cannot be parsed falls back to an empty tag list.
  }
  return [];
}

function cleanSnippet(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > 240 ? `${collapsed.slice(0, 239)}…` : collapsed;
}

function toCardStatus(raw: string | null): CardStatus | null {
  return raw !== null && (CARD_STATUSES as readonly string[]).includes(raw)
    ? (raw as CardStatus)
    : null;
}

function searchDatabase(db: Database, gardenId: string, params: NormalizedSearch): SearchResponse {
  const emptyCounts: SearchCounts = { boards: 0, cards: 0, total: 0 };
  if (params.tokens.length === 0) {
    return { garden_id: gardenId, query: params.query, counts: emptyCounts, results: [] };
  }

  const match = params.tokens.map((token) => `"${token.replaceAll('"', '""')}"*`).join(" AND ");
  const clauses: string[] = ["search_fts MATCH ?"];
  const bindings: Array<string | number> = [match];

  if (params.boardId !== undefined) {
    clauses.push("search_fts.board_id = ?");
    bindings.push(params.boardId);
  }
  if (params.kinds) {
    const parts: string[] = [];
    if (params.kinds.includeBoards) parts.push("search_fts.entity_kind = 'board'");
    if (params.kinds.includeAllCards) {
      parts.push("search_fts.entity_kind = 'card'");
    } else if (params.kinds.cardKinds.length > 0) {
      const placeholders = params.kinds.cardKinds.map(() => "?").join(", ");
      parts.push(`(search_fts.entity_kind = 'card' AND search_fts.card_kind IN (${placeholders}))`);
      bindings.push(...params.kinds.cardKinds);
    }
    if (parts.length > 0) clauses.push(`(${parts.join(" OR ")})`);
  }
  for (const tag of params.tags ?? []) {
    clauses.push(
      "EXISTS (SELECT 1 FROM json_each(search_fts.tags_json) AS tag_entry WHERE lower(trim(tag_entry.value)) = ?)",
    );
    bindings.push(tag);
  }

  const countsRow = db
    .query<{ boards: number | null; cards: number | null; total: number }, Array<string | number>>(
      `SELECT
         SUM(CASE WHEN search_fts.entity_kind = 'board' THEN 1 ELSE 0 END) AS boards,
         SUM(CASE WHEN search_fts.entity_kind = 'card' THEN 1 ELSE 0 END) AS cards,
         COUNT(*) AS total
       FROM search_fts
       JOIN boards b ON b.id = search_fts.board_id
       WHERE ${clauses.join(" AND ")}`,
    )
    .get(...bindings);
  const boards = Number(countsRow?.boards ?? 0);
  const cards = Number(countsRow?.cards ?? 0);
  const total = Number(countsRow?.total ?? 0);

  const rows = db
    .query<SearchRow, Array<string | number>>(
      `SELECT
         search_fts.entity_kind AS kind,
         search_fts.entity_id AS id,
         search_fts.board_id AS board_id,
         b.title AS board_title,
         b.space AS board_space,
         search_fts.card_kind AS card_kind,
         NULLIF(search_fts.status, '') AS status,
         search_fts.tags_json AS tags_json,
         snippet(search_fts, 6, '', '', '…', 16) AS body_snippet,
         snippet(search_fts, 5, '', '', '…', 16) AS title_snippet,
         bm25(search_fts) AS score
       FROM search_fts
       JOIN boards b ON b.id = search_fts.board_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY score ASC, search_fts.entity_kind ASC, search_fts.entity_id ASC
       LIMIT ?`,
    )
    .all(...bindings, params.limit);

  const results: SearchResult[] = [];
  for (const row of rows) {
    const tags = parseStoredTags(row.tags_json);
    const status = row.kind === "card" ? toCardStatus(row.status) : null;
    const cardKind = row.kind === "card" && row.card_kind ? row.card_kind : null;
    let snippet: string;
    if (row.kind === "board") {
      snippet = cleanSnippet(row.title_snippet || row.board_title);
    } else {
      snippet = cleanSnippet(row.body_snippet);
      if (!snippet) {
        snippet =
          cleanSnippet([status ?? "", ...tags.map((tag) => `#${tag}`)].join(" ").trim()) ||
          (cardKind ?? "");
      }
    }
    results.push({
      kind: row.kind,
      id: row.id,
      board_id: row.board_id,
      board_title: row.board_title,
      board_space: row.board_space,
      card_kind: cardKind,
      status,
      tags,
      snippet,
    });
  }

  return {
    garden_id: gardenId,
    query: params.query,
    counts: { boards, cards, total },
    results,
  };
}

/**
 * Full-text search inside one Garden's SQLite file only. Boards match on title;
 * Cards match on text content, filename, status and tags. Never crosses Garden files.
 */
export function searchGarden(
  store: GardenStore,
  gardenId: string,
  rawInput: SearchInput = {},
): SearchResponse {
  const params = normalizeInput(rawInput);
  const db = store.database;
  if (params.boardId !== undefined) {
    const board = db
      .query<{ id: string }, [string]>("SELECT id FROM boards WHERE id = ?")
      .get(params.boardId);
    if (!board) {
      throw new SearchError("not_found", `Board ${params.boardId} was not found in this Garden.`);
    }
  }
  return searchDatabase(db, gardenId, params);
}
