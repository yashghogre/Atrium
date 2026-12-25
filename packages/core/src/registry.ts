import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { atriumHome, gardenDatabasePath, personalGardenDir, registryFile } from "./paths";
import { openGardenStore } from "./store";
import type { GardenRecord } from "./types";

export interface Registry {
  version: 1;
  gardens: GardenRecord[];
}

export function ensureAtriumHome(): string {
  const dir = atriumHome();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best effort: a filesystem that does not support chmod should not block startup.
  }
  return dir;
}

function normalizeDir(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function readRegistry(): Registry {
  const file = registryFile();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, gardens: [] };
    throw error;
  }
  const parsed: unknown = JSON.parse(text);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Array.isArray((parsed as Registry).gardens)
  ) {
    throw new Error(`Registry file is malformed: ${file}`);
  }
  return parsed as Registry;
}

export function writeRegistry(registry: Registry): void {
  ensureAtriumHome();
  const file = registryFile();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort, see ensureAtriumHome.
  }
}

export function listGardens(): GardenRecord[] {
  return readRegistry().gardens;
}

export function getGarden(id: string): GardenRecord | null {
  return listGardens().find((garden) => garden.id === id) ?? null;
}

export function findGardenByDir(dir: string): GardenRecord | null {
  const wanted = normalizeDir(dir);
  return listGardens().find((garden) => normalizeDir(garden.path) === wanted) ?? null;
}

/** Match a Garden by id, name (case-insensitive) or folder path. */
export function resolveGarden(query: string): GardenRecord | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const gardens = listGardens();
  const byId = gardens.find((garden) => garden.id === trimmed);
  if (byId) return byId;
  const byPath = gardens.find((garden) => normalizeDir(garden.path) === normalizeDir(trimmed));
  if (byPath) return byPath;
  const lower = trimmed.toLowerCase();
  return gardens.find((garden) => garden.name.toLowerCase() === lower) ?? null;
}

function registerGarden(record: GardenRecord): void {
  const registry = readRegistry();
  registry.gardens.push(record);
  writeRegistry(registry);
}

export function touchGarden(id: string): void {
  const registry = readRegistry();
  const garden = registry.gardens.find((item) => item.id === id);
  if (!garden) return;
  garden.last_opened_at = new Date().toISOString();
  writeRegistry(registry);
}

export interface InitGardenResult {
  garden: GardenRecord;
  created: boolean;
}

/** Create the Garden folder contents and register it. Re-running keeps existing data. */
function initGardenAt(gardenDir: string, name?: string): InitGardenResult {
  const absDir = path.resolve(gardenDir);
  const atriumDir = path.join(absDir, ".atrium");
  mkdirSync(atriumDir, { recursive: true });
  writeFileSync(path.join(atriumDir, ".gitignore"), "*\n");

  const dbPath = gardenDatabasePath(absDir);
  const existing = findGardenByDir(absDir);
  const store = openGardenStore(dbPath);
  try {
    store.ensureInitialBoards();
  } finally {
    store.close();
  }
  if (existing) return { garden: existing, created: false };

  const record: GardenRecord = {
    id: randomUUID(),
    name: name?.trim() || path.basename(absDir),
    path: absDir,
    db_path: dbPath,
    created_at: new Date().toISOString(),
    last_opened_at: null,
  };
  registerGarden(record);
  return { garden: record, created: true };
}

export function initGarden(dir: string, options: { name?: string } = {}): InitGardenResult {
  return initGardenAt(path.resolve(dir), options.name);
}

export function initPersonalGarden(name: string): InitGardenResult {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A personal Garden needs a name.");
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..") {
    throw new Error("A personal Garden name cannot contain path separators.");
  }
  return initGardenAt(personalGardenDir(trimmed), trimmed);
}

/** Find the Garden folder that contains startDir by walking up to the filesystem root. */
export function findGardenDirFor(startDir: string): string | null {
  let dir = normalizeDir(startDir);
  for (;;) {
    if (existsSync(gardenDatabasePath(dir))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
