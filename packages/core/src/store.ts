import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { migrate } from "./migrations";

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

  /** SQLite handle for feature modules that own their own queries (boards, cards, diagrams). */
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
}

export function openGardenStore(dbPath: string): GardenStore {
  return new GardenStore(dbPath);
}
