import type { Database } from "bun:sqlite";
import {
  type Actor,
  type ChangeEventData,
  type ChangeRecord,
  eventForChange,
  PERSON_ACTOR,
  recordChange,
} from "./history";

export interface GardenSettings {
  read_only: boolean;
  updated_at: string | null;
}

export interface GardenSettingsUpdate {
  settings: GardenSettings;
  change: ChangeRecord;
  event: ChangeEventData;
}

/**
 * Raised when a write targets a Garden whose read-only switch is on. The HTTP layer maps
 * it to 403 `forbidden`; nothing is written before it is thrown.
 */
export class ReadOnlyError extends Error {
  readonly code = "forbidden" as const;

  constructor(
    message = "This Garden is read-only; writes are forbidden. Turn off read-only mode in Settings to allow edits.",
  ) {
    super(message);
    this.name = "ReadOnlyError";
  }
}

interface GardenSettingsRow {
  read_only: number;
  updated_at: string;
}

/** Read a Garden's persisted settings. Missing row means defaults (writable). */
export function getGardenSettings(db: Database): GardenSettings {
  const row = db
    .query<GardenSettingsRow, []>("SELECT read_only, updated_at FROM garden_settings WHERE id = 1")
    .get();
  return row
    ? { read_only: row.read_only === 1, updated_at: row.updated_at }
    : {
        read_only: false,
        updated_at: null,
      };
}

export function isGardenReadOnly(db: Database): boolean {
  return getGardenSettings(db).read_only;
}

/**
 * Flip the per-Garden read-only switch. Always allowed, including while read-only.
 * Logs one change row and returns the event; the change row is not revertable.
 */
export function setGardenReadOnly(
  db: Database,
  rawReadOnly: unknown,
  actor: Actor = PERSON_ACTOR,
): GardenSettingsUpdate {
  if (typeof rawReadOnly !== "boolean") {
    throw new TypeError("read_only must be true or false.");
  }
  const stamp = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.query(
      `INSERT INTO garden_settings (id, read_only, updated_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET read_only = excluded.read_only, updated_at = excluded.updated_at`,
    ).run(rawReadOnly ? 1 : 0, stamp);
    const settings = getGardenSettings(db);
    const change = recordChange(db, {
      actor,
      op: "garden.settings.update",
      board_id: null,
      node_id: null,
      patch: {
        summary: rawReadOnly
          ? "Turned read-only mode on. Writes are now forbidden."
          : "Turned read-only mode off. Writes are allowed again.",
        items: [],
        orders: [],
      },
      createdAt: stamp,
    });
    db.exec("COMMIT");
    return { settings, change, event: eventForChange(change) };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Guard every Garden write. Reads stay allowed while read-only; the only read side effects
 * kept are the existing system maintenance sweeps (temporary-board activity refresh and
 * expiry to Archive), which are not user writes and are documented as deliberate exceptions.
 */
export function assertGardenWritable(db: Database): void {
  if (isGardenReadOnly(db)) throw new ReadOnlyError();
}
