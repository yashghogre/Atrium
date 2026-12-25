import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { assertGardenWritable } from "./gardenSettings";
import { MAX_GIF_HEIGHT, MAX_GIF_PIXELS, MAX_GIF_WIDTH, parseGifDimensions } from "./gifDecoder";

/** Largest single Asset accepted into a Garden. */
export const MAX_ASSET_BYTES = 50 * 1024 * 1024;

export const ASSET_ID_RE = /^[0-9a-f]{64}$/;

export type AssetErrorCode = "invalid" | "not_found";

/** Structured error for Asset reads and uploads; the daemon maps the code to an HTTP status. */
export class AssetError extends Error {
  readonly code: AssetErrorCode;

  constructor(code: AssetErrorCode, message: string) {
    super(message);
    this.name = "AssetError";
    this.code = code;
  }
}

export interface AssetMetaDto {
  /** SHA-256 hex digest of the bytes. */
  id: string;
  mime: string;
  /** Byte length of the stored content. */
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  alt: string | null;
  transcript: string | null;
  filename: string | null;
  source: Record<string, unknown>;
  created_at: string;
}

export interface AssetBytesDto {
  asset: AssetMetaDto;
  bytes: Uint8Array;
}

interface AssetMetaRow {
  id: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  alt: string | null;
  transcript: string | null;
  source_json: string;
  created_at: string;
}

interface AssetBytesRow extends AssetMetaRow {
  bytes: Uint8Array;
}

const META_COLUMNS = `id, mime, length(bytes) AS size, width, height, duration_ms, alt, transcript,
  source_json, created_at`;

const BLOCKED_MIME = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/javascript",
  "text/javascript",
  "application/x-javascript",
  "application/xml",
  "text/xml",
  "text/css",
]);

/** Strict media allowlist: stored MIME types are embedded in SVG data URIs and Content-Type headers. */
const ALLOWED_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/ogg",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/mp4",
  "audio/flac",
  "audio/webm",
  "audio/aac",
  "audio/x-wav",
  "audio/x-m4a",
  "application/pdf",
  "application/zip",
  "application/json",
  "application/octet-stream",
  "text/plain",
  "text/markdown",
  "text/csv",
]);

const MIME_TOKEN_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
const RAW_MIME_RE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:\s*;\s*[a-z0-9!#$&^_.+-]+=(?:[a-z0-9!#$&^_.+-]+|"[a-z0-9!#$&^_.+ -]*"))*$/i;

const EXTENSION_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/mp4",
  ".flac": "audio/flac",
  ".weba": "audio/webm",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".zip": "application/zip",
};

export function isAssetId(value: unknown): value is string {
  return typeof value === "string" && ASSET_ID_RE.test(value);
}

export function assertAssetId(value: unknown): string {
  if (!isAssetId(value)) {
    throw new AssetError(
      "invalid",
      "asset id must be a 64-character lowercase SHA-256 hex string.",
    );
  }
  return value;
}

function startsWithBytes(bytes: Uint8Array, expected: number[]): boolean {
  if (bytes.length < expected.length) return false;
  return expected.every((byte, index) => bytes[index] === byte);
}

function sniffMime(bytes: Uint8Array): string | null {
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61])) return "image/gif";
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return "image/gif";
  if (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes.length >= 12) {
    const riffType = String.fromCharCode(...bytes.subarray(8, 12));
    if (riffType === "WEBP") return "image/webp";
    if (riffType === "WAVE") return "audio/wav";
  }
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand === "M4A " || brand === "M4B ") return "audio/mp4";
    return "video/mp4";
  }
  if (startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  if (startsWithBytes(bytes, [0x4f, 0x67, 0x67, 0x53])) return "audio/ogg";
  if (startsWithBytes(bytes, [0x66, 0x4c, 0x61, 0x43])) return "audio/flac";
  if (startsWithBytes(bytes, [0x49, 0x44, 0x33])) return "audio/mpeg";
  if (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] as number) & 0xe0) === 0xe0) {
    return "audio/mpeg";
  }
  return null;
}

/** Normalize a declared media type, reject active content and enforce the strict MIME allowlist. */
export function normalizeMime(raw: string | null | undefined, bytes: Uint8Array): string {
  const rawValue = (raw ?? "").trim();
  if (rawValue.length > 300 || (rawValue.length > 0 && !RAW_MIME_RE.test(rawValue))) {
    throw new AssetError("invalid", "Content type is not a valid media type.");
  }
  const declared = rawValue.split(";")[0]?.trim().toLowerCase() ?? "";
  let mime = declared;
  if (!mime || mime === "application/octet-stream" || mime === "binary/octet-stream") {
    mime = sniffMime(bytes) ?? "application/octet-stream";
  }
  if (!MIME_TOKEN_RE.test(mime)) {
    throw new AssetError("invalid", "Content type is not a valid media type.");
  }
  if (BLOCKED_MIME.has(mime) || !ALLOWED_MIME.has(mime)) {
    throw new AssetError("invalid", `Content type ${mime} is not allowed for media Assets.`);
  }
  return mime;
}

export function mimeFromFilename(filename: string): string | null {
  return EXTENSION_MIME[path.extname(filename).toLowerCase()] ?? null;
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  if (!startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function readGifDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const dims = parseGifDimensions(bytes);
  return dims.width > 0 && dims.height > 0 ? dims : null;
}

function sniffDimensions(
  bytes: Uint8Array,
  mime: string,
): { width: number; height: number } | null {
  if (mime === "image/png") return readPngDimensions(bytes);
  if (mime === "image/gif") return readGifDimensions(bytes);
  return null;
}

function parseSource(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Stored JSON that cannot be parsed falls back to an empty source object.
  }
  return {};
}

function toMeta(row: AssetMetaRow): AssetMetaDto {
  const source = parseSource(row.source_json);
  const filename = typeof source.filename === "string" ? source.filename : null;
  return {
    id: row.id,
    mime: row.mime,
    size: row.size,
    width: row.width,
    height: row.height,
    duration_ms: row.duration_ms,
    alt: row.alt,
    transcript: row.transcript,
    filename,
    source,
    created_at: row.created_at,
  };
}

export interface StoreAssetInput {
  bytes: Uint8Array;
  mime?: string | null;
  filename?: string | null;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  alt?: string | null;
  transcript?: string | null;
  source?: Record<string, unknown>;
}

export interface StoreAssetResult {
  asset: AssetMetaDto;
  /** True when identical bytes were already stored and the existing Asset is reused. */
  deduped: boolean;
}

/**
 * Store bytes once, keyed by the SHA-256 hex digest of their content. Identical bytes
 * return the existing Asset row. Unreferenced Assets are never deleted in v0.1.0.
 */
export function storeAsset(db: Database, input: StoreAssetInput): StoreAssetResult {
  assertGardenWritable(db);
  const bytes = input.bytes;
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new AssetError("invalid", "Asset content is empty.");
  }
  if (bytes.length > MAX_ASSET_BYTES) {
    throw new AssetError(
      "invalid",
      `Asset is ${bytes.length} bytes; the limit is ${MAX_ASSET_BYTES} bytes.`,
    );
  }
  const filename = input.filename?.trim() ? input.filename.trim() : null;
  if (filename !== null && filename.length > 255) {
    throw new AssetError("invalid", "filename must be 255 characters or fewer.");
  }
  const mime = normalizeMime(input.mime, bytes);
  if (mime === "image/gif") {
    const dims = readGifDimensions(bytes);
    if (
      dims &&
      (dims.width > MAX_GIF_WIDTH ||
        dims.height > MAX_GIF_HEIGHT ||
        dims.width * dims.height > MAX_GIF_PIXELS)
    ) {
      throw new AssetError(
        "invalid",
        `GIF dimensions ${dims.width}x${dims.height} exceed the ${MAX_GIF_WIDTH}px side / ${MAX_GIF_PIXELS} pixel limit.`,
      );
    }
  }
  if (input.durationMs !== undefined && input.durationMs !== null) {
    if (!Number.isSafeInteger(input.durationMs) || input.durationMs < 0) {
      throw new AssetError("invalid", "durationMs must be a non-negative integer.");
    }
  }
  const id = createHash("sha256").update(bytes).digest("hex");

  const existing = readAssetMeta(db, id);
  if (existing) return { asset: existing, deduped: true };

  const sniffed = sniffDimensions(bytes, mime);
  const width = input.width ?? sniffed?.width ?? null;
  const height = input.height ?? sniffed?.height ?? null;
  const durationMs = input.durationMs ?? null;
  // v0.1.0 does not transcribe audio; never store a transcript for an audio Asset.
  const transcript = mime.startsWith("audio/") ? null : (input.transcript ?? null);
  const source: Record<string, unknown> = { ...(input.source ?? {}) };
  if (filename !== null) source.filename = filename;

  const result = db
    .query(
      `INSERT INTO assets (id, mime, bytes, width, height, duration_ms, alt, transcript, source_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    )
    .run(
      id,
      mime,
      bytes,
      width,
      height,
      durationMs,
      input.alt ?? null,
      transcript,
      JSON.stringify(source),
      new Date().toISOString(),
    );
  const stored = readAssetMeta(db, id);
  if (!stored) throw new AssetError("not_found", `Asset ${id} could not be read after storing.`);
  return { asset: stored, deduped: result.changes === 0 };
}

export interface StoreAssetFromPathInput {
  mime?: string | null;
  filename?: string | null;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  alt?: string | null;
  transcript?: string | null;
  source?: Record<string, unknown>;
}

function isInsideDir(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Read a Garden-local file and store its bytes. `rawPath` must be a relative path
 * resolving inside the Garden folder after symlinks; absolute paths and escapes fail.
 */
export function storeAssetFromPath(
  db: Database,
  rawPath: string,
  gardenDir: string,
  input: StoreAssetFromPathInput = {},
): StoreAssetResult {
  if (typeof rawPath !== "string" || rawPath.trim() === "") {
    throw new AssetError("invalid", "file_path must be a non-empty path.");
  }
  if (path.isAbsolute(rawPath)) {
    throw new AssetError("invalid", "file_path must be relative to the Garden folder.");
  }
  let gardenRoot: string;
  try {
    gardenRoot = realpathSync(gardenDir);
  } catch {
    gardenRoot = path.resolve(gardenDir);
  }
  const candidate = path.resolve(gardenRoot, rawPath);
  if (!isInsideDir(gardenRoot, candidate)) {
    throw new AssetError("invalid", `File ${rawPath} is outside the Garden folder.`);
  }
  let resolved: string;
  try {
    resolved = realpathSync(candidate);
  } catch {
    throw new AssetError("invalid", `File ${rawPath} could not be found or read.`);
  }
  if (!isInsideDir(gardenRoot, resolved)) {
    throw new AssetError("invalid", `File ${rawPath} is outside the Garden folder.`);
  }
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(resolved);
  } catch {
    throw new AssetError("invalid", `File ${rawPath} could not be found or read.`);
  }
  if (!stats.isFile()) {
    throw new AssetError("invalid", `Path ${rawPath} is not a file.`);
  }
  if (stats.size > MAX_ASSET_BYTES) {
    throw new AssetError(
      "invalid",
      `File ${rawPath} is ${stats.size} bytes; the limit is ${MAX_ASSET_BYTES} bytes.`,
    );
  }
  if (stats.size === 0) {
    throw new AssetError("invalid", `File ${rawPath} is empty.`);
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(resolved));
  } catch {
    throw new AssetError("invalid", `File ${rawPath} could not be read.`);
  }
  const filename = input.filename ?? path.basename(resolved);
  const mime = input.mime ?? mimeFromFilename(filename) ?? undefined;
  return storeAsset(db, { ...input, bytes, mime, filename });
}

/** List stored Asset metadata, newest first, optionally filtered by exact mime type. */
export function listAssets(
  db: Database,
  options: { mime?: string | null; limit?: number } = {},
): AssetMetaDto[] {
  const rawLimit = options.limit ?? 200;
  const limit = Number.isInteger(rawLimit) ? Math.min(500, Math.max(1, rawLimit)) : 200;
  const rows = options.mime
    ? db
        .query<AssetMetaRow, [string, number]>(
          `SELECT ${META_COLUMNS} FROM assets WHERE mime = ? ORDER BY created_at DESC, id ASC LIMIT ?`,
        )
        .all(options.mime, limit)
    : db
        .query<AssetMetaRow, [number]>(
          `SELECT ${META_COLUMNS} FROM assets ORDER BY created_at DESC, id ASC LIMIT ?`,
        )
        .all(limit);
  return rows.map(toMeta);
}

export function readAssetMeta(db: Database, id: string): AssetMetaDto | null {
  const row = db
    .query<AssetMetaRow, [string]>(`SELECT ${META_COLUMNS} FROM assets WHERE id = ?`)
    .get(id);
  return row ? toMeta(row) : null;
}

/** Return Asset metadata and a copy of its bytes, or null when the Asset does not exist. */
export function readAssetBytes(db: Database, id: string): AssetBytesDto | null {
  const row = db
    .query<AssetBytesRow, [string]>(`SELECT ${META_COLUMNS}, bytes FROM assets WHERE id = ?`)
    .get(id);
  if (!row) return null;
  const { bytes, ...metaRow } = row;
  return { asset: toMeta({ ...metaRow, id: row.id }), bytes: new Uint8Array(bytes) };
}
