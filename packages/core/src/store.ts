import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { migrate } from "./migrations";
import type { BoardDetail, BoardSummary, CardRow, Space } from "./types";

interface RawBoardRow {
  id: string;
  space: Space;
  type: BoardSummary["type"];
  title: string;
  temp_until: string | null;
  status: "active" | "archived";
  sort_order: number;
  rev: number;
  card_count: number;
  created_at: string;
  updated_at: string;
}

/** Run a write inside BEGIN IMMEDIATE so concurrent writers serialize or wait. */
export function withImmediateTransaction<T>(db: Database, fn: () => T): T {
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

/** A Garden's own SQLite file: boards, cards, edges, diagrams, assets and changes. */
export class GardenStore {
  readonly dbPath: string;
  private readonly db: Database;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA foreign_keys = ON");
    migrate(this.db);
  }

  close(): void {
    this.db.close();
  }

  /** Shared connection for domain modules that keep their own queries (books, cards, diagrams). */
  get database(): Database {
    return this.db;
  }

  schemaVersion(): number {
    const row = this.db
      .query<{ version: number | null }, []>(
        "SELECT MAX(version) AS version FROM schema_migrations",
      )
      .get();
    return row?.version ?? 0;
  }

  /** Create the fixed Map and Inbox boards once. Safe to call on every open. */
  ensureInitialBoards(): void {
    withImmediateTransaction(this.db, () => {
      const now = new Date().toISOString();
      const insert = this.db.query(
        `INSERT INTO boards (id, space, type, title, status, sort_order, rev, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', 0, 1, ?, ?)`,
      );
      for (const [space, type, title] of [
        ["map", "map", "Map"],
        ["inbox", "inbox", "Inbox"],
      ] as const) {
        const existing = this.db
          .query<{ id: string }, [string]>("SELECT id FROM boards WHERE space = ? LIMIT 1")
          .get(space);
        if (!existing) insert.run(randomUUID(), space, type, title, now, now);
      }
    });
  }

  listBoards(gardenId: string): BoardSummary[] {
    const rows = this.db
      .query<RawBoardRow, []>(
        `SELECT b.id, b.space, b.type, b.title, b.temp_until, b.status, b.sort_order, b.rev,
                b.created_at, b.updated_at,
                (SELECT COUNT(*) FROM nodes n WHERE n.board_id = b.id) AS card_count
         FROM boards b
         ORDER BY CASE b.space
                    WHEN 'map' THEN 0 WHEN 'brain' THEN 1 WHEN 'work' THEN 2
                    WHEN 'inbox' THEN 3 ELSE 4 END,
                  b.sort_order ASC, b.created_at ASC`,
      )
      .all();
    return rows.map((row) => ({
      ...row,
      garden_id: gardenId,
      temporary: row.temp_until !== null,
    }));
  }

  getBoard(gardenId: string, boardId: string): BoardDetail | null {
    const board = this.db
      .query<RawBoardRow, [string]>(
        `SELECT b.id, b.space, b.type, b.title, b.temp_until, b.status, b.sort_order, b.rev,
                b.created_at, b.updated_at,
                (SELECT COUNT(*) FROM nodes n WHERE n.board_id = b.id) AS card_count
         FROM boards b WHERE b.id = ?`,
      )
      .get(boardId);
    if (!board) return null;
    const cards = this.db
      .query<CardRow, [string]>(
        `SELECT id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
                rev, source_paths_json, verified_commit, status, tags_json, updated_by, updated_at
         FROM nodes WHERE board_id = ? ORDER BY z ASC, id ASC`,
      )
      .all(boardId);
    return {
      board: { ...board, garden_id: gardenId, temporary: board.temp_until !== null },
      cards,
    };
  }
}

export function openGardenStore(dbPath: string): GardenStore {
  return new GardenStore(dbPath);
}
