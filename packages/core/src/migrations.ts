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
    version: 2,
    name: "search_fts",
    sql: `
      CREATE VIRTUAL TABLE search_fts USING fts5(
        entity_kind UNINDEXED,
        entity_id UNINDEXED,
        board_id UNINDEXED,
        card_kind UNINDEXED,
        tags_json UNINDEXED,
        title,
        body,
        status,
        tags,
        tokenize = 'unicode61'
      );

      CREATE TRIGGER search_boards_insert AFTER INSERT ON boards BEGIN
        INSERT INTO search_fts (entity_kind, entity_id, board_id, card_kind, tags_json, title, body, status, tags)
        VALUES ('board', NEW.id, NEW.id, '', '[]', NEW.title, '', '', '');
      END;

      CREATE TRIGGER search_boards_title_update AFTER UPDATE OF title ON boards BEGIN
        DELETE FROM search_fts WHERE entity_kind = 'board' AND entity_id = OLD.id;
        INSERT INTO search_fts (entity_kind, entity_id, board_id, card_kind, tags_json, title, body, status, tags)
        VALUES ('board', NEW.id, NEW.id, '', '[]', NEW.title, '', '', '');
      END;

      CREATE TRIGGER search_boards_delete AFTER DELETE ON boards BEGIN
        DELETE FROM search_fts WHERE entity_id = OLD.id OR board_id = OLD.id;
      END;

      CREATE TRIGGER search_nodes_insert AFTER INSERT ON nodes BEGIN
        INSERT INTO search_fts (entity_kind, entity_id, board_id, card_kind, tags_json, title, body, status, tags)
        VALUES (
          'card',
          NEW.id,
          NEW.board_id,
          NEW.kind,
          NEW.tags_json,
          '',
          trim(
            COALESCE(json_extract(NEW.body_json, '$.text'), '') || ' ' ||
            COALESCE(json_extract(NEW.body_json, '$.filename'), '')
          ),
          COALESCE(NEW.status, ''),
          (SELECT COALESCE(group_concat(value, ' '), '') FROM json_each(NEW.tags_json))
        );
      END;

      CREATE TRIGGER search_nodes_update AFTER UPDATE ON nodes BEGIN
        DELETE FROM search_fts WHERE entity_kind = 'card' AND entity_id = OLD.id;
        INSERT INTO search_fts (entity_kind, entity_id, board_id, card_kind, tags_json, title, body, status, tags)
        VALUES (
          'card',
          NEW.id,
          NEW.board_id,
          NEW.kind,
          NEW.tags_json,
          '',
          trim(
            COALESCE(json_extract(NEW.body_json, '$.text'), '') || ' ' ||
            COALESCE(json_extract(NEW.body_json, '$.filename'), '')
          ),
          COALESCE(NEW.status, ''),
          (SELECT COALESCE(group_concat(value, ' '), '') FROM json_each(NEW.tags_json))
        );
      END;

      CREATE TRIGGER search_nodes_delete AFTER DELETE ON nodes BEGIN
        DELETE FROM search_fts WHERE entity_kind = 'card' AND entity_id = OLD.id;
      END;

      INSERT INTO search_fts (entity_kind, entity_id, board_id, card_kind, tags_json, title, body, status, tags)
      SELECT 'board', id, id, '', '[]', title, '', '', '' FROM boards;

      INSERT INTO search_fts (entity_kind, entity_id, board_id, card_kind, tags_json, title, body, status, tags)
      SELECT
        'card',
        id,
        board_id,
        kind,
        tags_json,
        '',
        trim(
          COALESCE(CASE WHEN json_valid(body_json) THEN json_extract(body_json, '$.text') END, '') || ' ' ||
          COALESCE(CASE WHEN json_valid(body_json) THEN json_extract(body_json, '$.filename') END, '')
        ),
        COALESCE(status, ''),
        (
          SELECT COALESCE(group_concat(value, ' '), '')
          FROM json_each(CASE WHEN json_valid(tags_json) THEN tags_json ELSE '[]' END)
        )
      FROM nodes;
    `,
  },
  {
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
  {
    version: 4,
    name: "change_actor_kind_and_revert_marker",
    sql: `
      ALTER TABLE changes ADD COLUMN actor_kind TEXT NOT NULL DEFAULT 'person';
      ALTER TABLE changes ADD COLUMN reverted_by_rev INTEGER;
      CREATE INDEX changes_board_idx ON changes(board_id, rev);
    `,
  },
  {
    version: 5,
    name: "garden_settings",
    sql: `
      CREATE TABLE garden_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        read_only INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 6,
    name: "custom_icons",
    sql: `
      CREATE TABLE custom_icons (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        svg TEXT NOT NULL,
        view_box TEXT NOT NULL DEFAULT '0 0 24 24',
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 7,
    name: "lookup_indexes",
    sql: `
      CREATE INDEX IF NOT EXISTS edges_from_idx ON edges(from_id);
      CREATE INDEX IF NOT EXISTS edges_to_idx ON edges(to_id);
      CREATE INDEX IF NOT EXISTS nodes_parent_idx ON nodes(parent_id);
      CREATE INDEX IF NOT EXISTS diagrams_node_idx ON diagrams(node_id);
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
