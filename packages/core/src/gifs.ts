import type { Database } from "bun:sqlite";
import { AssetError, type AssetMetaDto, readAssetMeta, storeAsset } from "./assets";
import { assertGardenWritable } from "./gardenSettings";
import { GIF_PROVIDER, getGifProviderKey } from "./settings";

export const DEFAULT_GIF_PROVIDER_URL = "https://api.giphy.com";
export const DEFAULT_GIF_LIMIT = 12;
export const MAX_GIF_LIMIT = 50;
export const MAX_GIF_BYTES = 10 * 1024 * 1024;
export const DEFAULT_GIF_TIMEOUT_MS = 8_000;

export type GifErrorCode = "invalid" | "not_found";

export class GifError extends Error {
  readonly code: GifErrorCode;

  constructor(code: GifErrorCode, message: string) {
    super(message);
    this.name = "GifError";
    this.code = code;
  }
}

export interface GifSearchResult {
  id: string;
  title: string;
  previewUrl: string;
  url: string;
  width: number | null;
  height: number | null;
  /** SHA-256 Asset id when these bytes are already cached in the Garden; null otherwise. */
  assetId: string | null;
}

export interface GifSearchResponse {
  provider: typeof GIF_PROVIDER;
  query: string;
  results: GifSearchResult[];
}

export interface GifCacheResult {
  asset: AssetMetaDto;
  deduped: boolean;
}

export type GifSource =
  | string
  | {
      providerId?: string;
      id?: string;
      url?: string;
    };

interface ProviderGif {
  id: string;
  title: string;
  url: string;
  previewUrl: string;
  width: number | null;
  height: number | null;
}

interface GifCacheIndex {
  byProviderId: Map<string, string>;
  byUrl: Map<string, string>;
}

function gifProviderBaseUrl(): string {
  const raw = process.env.ATRIUM_GIF_PROVIDER_URL?.trim();
  return (raw || DEFAULT_GIF_PROVIDER_URL).replace(/\/+$/, "");
}

function gifTimeoutMs(): number {
  const raw = process.env.ATRIUM_GIF_TIMEOUT_MS;
  if (!raw) return DEFAULT_GIF_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_GIF_TIMEOUT_MS;
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function parseDimension(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

function imageRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseProviderGif(raw: unknown): ProviderGif | null {
  const record = imageRecord(raw);
  if (!record) return null;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return null;
  const images = imageRecord(record.images);
  if (!images) return null;

  let original: Record<string, unknown> | null = null;
  for (const key of ["original", "downsized_medium", "downsized", "fixed_height", "fixed_width"]) {
    const candidate = imageRecord(images[key]);
    if (candidate && isHttpUrl(candidate.url)) {
      original = candidate;
      break;
    }
  }
  if (!original) return null;
  const url = original.url as string;

  let previewUrl = url;
  for (const key of ["fixed_width", "fixed_width_downsampled", "fixed_height", "preview_gif"]) {
    const candidate = imageRecord(images[key]);
    if (candidate && isHttpUrl(candidate.url)) {
      previewUrl = candidate.url;
      break;
    }
  }

  const rawTitle = typeof record.title === "string" ? record.title.trim().slice(0, 200) : "";
  return {
    id,
    title: rawTitle || id,
    url,
    previewUrl,
    width: parseDimension(original.width),
    height: parseDimension(original.height),
  };
}

async function providerJson(
  pathname: string,
  params: Record<string, string>,
  label: string,
): Promise<unknown> {
  const query = new URLSearchParams(params).toString();
  const url = `${gifProviderBaseUrl()}${pathname}?${query}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(gifTimeoutMs()),
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new GifError("not_found", `${label} timed out.`);
    }
    throw new GifError("not_found", `${label} could not reach Giphy.`);
  }
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // Ignore cancel errors on an already closed body.
    }
    throw new GifError("not_found", `${label} failed with HTTP ${response.status}.`);
  }
  try {
    return await response.json();
  } catch {
    throw new GifError("not_found", `${label} returned an unexpected response.`);
  }
}

/** Check that downloaded bytes are a GIF before they reach the Asset store. */
export function validateGifBytes(bytes: Uint8Array, contentType?: string | null): void {
  const mime = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    mime !== "" &&
    mime !== "image/gif" &&
    mime !== "application/octet-stream" &&
    mime !== "binary/octet-stream"
  ) {
    throw new GifError("invalid", `Downloaded content is ${mime.slice(0, 80)}, not a GIF.`);
  }
  const magic = bytes.length >= 6 ? String.fromCharCode(...bytes.subarray(0, 6)) : "";
  if (magic !== "GIF87a" && magic !== "GIF89a") {
    throw new GifError("invalid", "Downloaded content is not a valid GIF.");
  }
}

async function downloadGif(url: string): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "image/gif" },
      signal: AbortSignal.timeout(gifTimeoutMs()),
      redirect: "follow",
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new GifError("not_found", "GIF download timed out.");
    }
    throw new GifError("not_found", "GIF download could not reach the server.");
  }
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // Ignore cancel errors on an already closed body.
    }
    throw new GifError("not_found", `GIF download failed with HTTP ${response.status}.`);
  }
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_GIF_BYTES) {
    try {
      await response.body?.cancel();
    } catch {
      // Ignore cancel errors on an already closed body.
    }
    throw new GifError("invalid", `GIF is larger than ${MAX_GIF_BYTES} bytes.`);
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new GifError("not_found", "GIF download failed.");
  }
  if (bytes.length === 0) throw new GifError("invalid", "Downloaded GIF is empty.");
  if (bytes.length > MAX_GIF_BYTES) {
    throw new GifError("invalid", `GIF is larger than ${MAX_GIF_BYTES} bytes.`);
  }
  validateGifBytes(bytes, response.headers.get("content-type"));
  return bytes;
}

function parseSourceJson(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Corrupt stored source metadata is ignored.
  }
  return {};
}

function addGifAlias(map: GifCacheIndex, rawEntry: unknown, assetId: string): void {
  const entry = imageRecord(rawEntry);
  if (!entry || entry.provider !== GIF_PROVIDER) return;
  if (typeof entry.providerId === "string") map.byProviderId.set(entry.providerId, assetId);
  if (typeof entry.sourceUrl === "string") map.byUrl.set(entry.sourceUrl, assetId);
}

function loadGifCacheIndex(db: Database): GifCacheIndex {
  const index: GifCacheIndex = { byProviderId: new Map(), byUrl: new Map() };
  const rows = db
    .query<{ id: string; source_json: string }, []>("SELECT id, source_json FROM assets")
    .all();
  for (const row of rows) {
    const source = parseSourceJson(row.source_json);
    addGifAlias(index, source, row.id);
    if (Array.isArray(source.sources)) {
      for (const alias of source.sources) addGifAlias(index, alias, row.id);
    }
  }
  return index;
}

function parseGifSource(raw: unknown): { providerId: string | null; url: string | null } {
  let providerId: string | null = null;
  let url: string | null = null;

  if (typeof raw === "string") {
    const value = raw.trim();
    if (!value) {
      throw new GifError("invalid", "GIF source must be a Giphy GIF id or an http(s) URL.");
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) url = value;
    else providerId = value;
  } else {
    const record = imageRecord(raw);
    if (!record) {
      throw new GifError("invalid", "GIF source must be a Giphy GIF id or an http(s) URL.");
    }
    if (record.url !== undefined) {
      if (typeof record.url !== "string") {
        throw new GifError("invalid", "GIF source url must be a string.");
      }
      if (record.url.trim()) url = record.url.trim();
    }
    const rawId = record.providerId ?? record.id;
    if (rawId !== undefined) {
      if (typeof rawId !== "string") {
        throw new GifError("invalid", "GIF source id must be a string.");
      }
      if (rawId.trim()) providerId = rawId.trim();
    }
    if (!providerId && !url) {
      throw new GifError("invalid", "GIF source needs a provider id or an http(s) URL.");
    }
  }

  if (providerId !== null && !/^[A-Za-z0-9_-]{1,100}$/.test(providerId)) {
    throw new GifError(
      "invalid",
      "GIF provider id may contain only letters, digits, dashes and underscores.",
    );
  }
  if (url !== null) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new GifError("invalid", "GIF source URL is not a valid URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new GifError("invalid", "GIF source URL must use http or https.");
    }
    if (url.length > 2048) throw new GifError("invalid", "GIF source URL is too long.");
  }
  return { providerId, url };
}

function urlFilename(url: string): string {
  try {
    const segment = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    const decoded = decodeURIComponent(segment);
    const cleaned = decoded.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100);
    if (cleaned) return /\.gif$/i.test(cleaned) ? cleaned : `${cleaned}.gif`;
  } catch {
    // Fall back to a neutral name when the URL path cannot be decoded.
  }
  return "online.gif";
}

/** Remember another provider id or URL for an Asset whose identical bytes were already cached. */
function mergeGifSourceAlias(
  db: Database,
  asset: AssetMetaDto,
  incoming: { providerId?: string; sourceUrl?: string },
): AssetMetaDto {
  const source = { ...asset.source };
  const existingAliases = Array.isArray(source.sources) ? source.sources : [];
  const alreadyRecorded = existingAliases.some((raw) => {
    const entry = imageRecord(raw);
    if (!entry || entry.provider !== GIF_PROVIDER) return false;
    return (
      (incoming.providerId !== undefined && entry.providerId === incoming.providerId) ||
      (incoming.sourceUrl !== undefined && entry.sourceUrl === incoming.sourceUrl)
    );
  });
  if (alreadyRecorded) return asset;
  const next = {
    ...source,
    sources: [...existingAliases, { provider: GIF_PROVIDER, ...incoming }],
  };
  db.query("UPDATE assets SET source_json = ? WHERE id = ?").run(JSON.stringify(next), asset.id);
  return readAssetMeta(db, asset.id) ?? asset;
}

function cachedById(db: Database, id: string): AssetMetaDto | null {
  return readAssetMeta(db, id);
}

/** Search the configured GIF provider and mark results whose bytes are already cached. */
export async function searchGifs(
  db: Database,
  rawQuery: unknown,
  rawLimit?: unknown,
): Promise<GifSearchResponse> {
  if (typeof rawQuery !== "string") throw new GifError("invalid", "query must be a string.");
  const query = rawQuery.trim();
  if (!query) throw new GifError("invalid", "query must not be empty.");
  if (query.length > 100) throw new GifError("invalid", "query must be 100 characters or fewer.");

  let limit = DEFAULT_GIF_LIMIT;
  if (rawLimit !== undefined && rawLimit !== null) {
    if (
      typeof rawLimit !== "number" ||
      !Number.isInteger(rawLimit) ||
      rawLimit < 1 ||
      rawLimit > MAX_GIF_LIMIT
    ) {
      throw new GifError("invalid", `limit must be an integer from 1 to ${MAX_GIF_LIMIT}.`);
    }
    limit = rawLimit;
  }

  const key = getGifProviderKey();
  if (!key) {
    throw new GifError("invalid", "Add a Giphy API key in Settings to search for GIFs.");
  }

  const payload = await providerJson(
    "/v1/gifs/search",
    { api_key: key, q: query, limit: String(limit), rating: "pg-13" },
    "Giphy search",
  );
  const record = imageRecord(payload);
  const data = record?.data;
  if (!Array.isArray(data)) {
    throw new GifError("not_found", "Giphy search returned an unexpected response.");
  }

  const items = data
    .map(parseProviderGif)
    .filter((item): item is ProviderGif => item !== null)
    .slice(0, limit);
  const cache = loadGifCacheIndex(db);
  const results: GifSearchResult[] = items.map((item) => ({
    id: item.id,
    title: item.title,
    previewUrl: item.previewUrl,
    url: item.url,
    width: item.width,
    height: item.height,
    assetId: cache.byProviderId.get(item.id) ?? cache.byUrl.get(item.url) ?? null,
  }));
  return { provider: GIF_PROVIDER, query, results };
}

/** Download a chosen GIF once into the content-addressed Asset store. */
export async function cacheGif(db: Database, rawSource: unknown): Promise<GifCacheResult> {
  assertGardenWritable(db);
  const parsed = parseGifSource(rawSource);
  const cache = loadGifCacheIndex(db);

  if (parsed.providerId !== null) {
    const cachedId = cache.byProviderId.get(parsed.providerId);
    const asset = cachedId ? cachedById(db, cachedId) : null;
    if (asset) return { asset, deduped: true };
  }
  if (parsed.url !== null) {
    const cachedId = cache.byUrl.get(parsed.url);
    let asset = cachedId ? cachedById(db, cachedId) : null;
    if (asset) {
      if (parsed.providerId !== null) {
        asset = mergeGifSourceAlias(db, asset, {
          providerId: parsed.providerId,
          sourceUrl: parsed.url,
        });
      }
      return { asset, deduped: true };
    }
  }

  let providerId = parsed.providerId;
  let url = parsed.url;
  let title: string | null = null;

  if (providerId !== null) {
    const key = getGifProviderKey();
    if (!key) {
      throw new GifError("invalid", "Add a Giphy API key in Settings to search for GIFs.");
    }
    const payload = await providerJson(
      `/v1/gifs/${encodeURIComponent(providerId)}`,
      { api_key: key },
      "Giphy GIF lookup",
    );
    const record = imageRecord(payload);
    const item = parseProviderGif(record?.data);
    if (!item) throw new GifError("not_found", `GIF ${providerId} was not found on Giphy.`);
    providerId = item.id;
    title = item.title;
    url = item.url;

    const cachedByUrlId = cache.byUrl.get(url);
    const cachedByUrl = cachedByUrlId ? cachedById(db, cachedByUrlId) : null;
    if (cachedByUrl) {
      return {
        asset: mergeGifSourceAlias(db, cachedByUrl, { providerId, sourceUrl: url }),
        deduped: true,
      };
    }
  }
  if (url === null) throw new GifError("invalid", "GIF source needs a provider id or a URL.");

  const bytes = await downloadGif(url);
  const source: Record<string, unknown> = {
    provider: GIF_PROVIDER,
    sourceUrl: url,
    ...(providerId !== null ? { providerId } : {}),
    ...(title !== null ? { title } : {}),
  };
  let stored: GifCacheResult;
  try {
    stored = storeAsset(db, {
      bytes,
      mime: "image/gif",
      filename: providerId !== null ? `${providerId}.gif` : urlFilename(url),
      source,
    });
  } catch (error) {
    if (error instanceof AssetError) throw new GifError(error.code, error.message);
    throw error;
  }
  let asset = stored.asset;
  if (stored.deduped) {
    asset = mergeGifSourceAlias(db, asset, {
      ...(providerId !== null ? { providerId } : {}),
      sourceUrl: url,
    });
  }
  return { asset, deduped: stored.deduped };
}
