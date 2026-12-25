import type { Database } from "bun:sqlite";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Append-only list. Later work adds a new version; never edit an applied one. */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial",
    sql: `
      CREATE TABLE boards (
        id TEXT PRIMARY KEY,
        space TEXT NOT NULL CHECK (space IN ('map','brain','work','inbox','archive')),
        type TEXT NOT NULL CHECK (type IN ('map','brain','plan','research','decision','inbox')),
        title TEXT NOT NULL,
        temp_until TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
        sort_order INTEGER NOT NULL DEFAULT 0,
        camera_json TEXT NOT NULL DEFAULT '{}',
        rev INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE nodes (
        id TEXT PRIMARY KEY,
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        x REAL NOT NULL DEFAULT 0,
        y REAL NOT NULL DEFAULT 0,
        w REAL NOT NULL DEFAULT 240,
        h REAL NOT NULL DEFAULT 160,
        rot REAL NOT NULL DEFAULT 0,
        z INTEGER NOT NULL DEFAULT 0,
        parent_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
        body_json TEXT NOT NULL DEFAULT '{}',
        style_json TEXT NOT NULL DEFAULT '{}',
        rev INTEGER NOT NULL DEFAULT 1,
        source_paths_json TEXT NOT NULL DEFAULT '[]',
        verified_commit TEXT,
        status TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        updated_by TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX nodes_board_idx ON nodes(board_id);

      CREATE TABLE edges (
        id TEXT PRIMARY KEY,
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        from_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        to_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        label TEXT,
        style_json TEXT NOT NULL DEFAULT '{}',
        meta_json TEXT NOT NULL DEFAULT '{}',
        rev INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX edges_board_idx ON edges(board_id);

      CREATE TABLE diagrams (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        diagram_type TEXT NOT NULL,
        source_lang TEXT NOT NULL DEFAULT 'mermaid',
        source_text TEXT NOT NULL DEFAULT '',
        source_hash TEXT NOT NULL DEFAULT '',
        graph_json TEXT NOT NULL DEFAULT '{}',
        theme_json TEXT NOT NULL DEFAULT '{}',
        rev INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE assets (
        id TEXT PRIMARY KEY,
        mime TEXT NOT NULL,
        bytes BLOB NOT NULL,
        width INTEGER,
        height INTEGER,
        duration_ms INTEGER,
        alt TEXT,
        transcript TEXT,
        source_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE changes (
        rev INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT NOT NULL,
        op TEXT NOT NULL,
        board_id TEXT,
        node_id TEXT,
        patch_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    // Version 2 is reserved for FTS5 search; version 4 may be taken by later work.
    version: 3,
    name: "user_templates",
    sql: `
      CREATE TABLE user_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
];

/** Apply pending migrations in order. Each migration runs in its own immediate transaction. */
export function migrate(db: Database): number {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
  );
  const applied = new Set(
    db
      .query<{ version: number }, []>("SELECT version FROM schema_migrations")
      .all()
      .map((row) => row.version),
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      db.query("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const row = db
    .query<{ version: number | null }, []>("SELECT MAX(version) AS version FROM schema_migrations")
    .get();
  return row?.version ?? 0;
}
