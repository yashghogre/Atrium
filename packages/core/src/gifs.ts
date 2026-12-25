import type { Database } from "bun:sqlite";
import { lookup as lookupDns } from "node:dns/promises";
import { isIP } from "node:net";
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

function providerOrigin(): string | null {
  try {
    return new URL(gifProviderBaseUrl()).origin;
  } catch {
    return null;
  }
}

function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, "");
}

function isKnownGiphyHost(hostname: string): boolean {
  const host = bareHost(hostname);
  return (
    host === "giphy.com" ||
    host.endsWith(".giphy.com") ||
    host === "giphyusercontent.com" ||
    host.endsWith(".giphyusercontent.com")
  );
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isBlockedIpv4(octets: number[]): boolean {
  const [a, b, c] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv6Bytes(address: string): number[] | null {
  let value = address.toLowerCase().split("%")[0] ?? "";
  if (!value.includes(":")) return null;
  let trailingV4: number[] = [];
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    const v4 = parseIpv4(value.slice(lastColon + 1));
    if (!v4) return null;
    trailingV4 = v4;
    value = `${value.slice(0, lastColon + 1)}0:0`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const group of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0] ?? "");
  const tail = halves.length === 2 ? parseGroups(halves[1] ?? "") : [];
  if (!head || !tail) return null;
  if (halves.length === 1 && head.length !== 8) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  const groups = [...head, ...Array.from({ length: missing }, () => 0), ...tail];
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of groups) bytes.push((group >> 8) & 0xff, group & 0xff);
  if (trailingV4.length === 4) {
    bytes[12] = trailingV4[0] as number;
    bytes[13] = trailingV4[1] as number;
    bytes[14] = trailingV4[2] as number;
    bytes[15] = trailingV4[3] as number;
  }
  return bytes;
}

function isBlockedIpv6(address: string): boolean {
  const bytes = parseIpv6Bytes(address);
  if (!bytes) return true;
  const allZeroThrough = (end: number) => bytes.slice(0, end).every((byte) => byte === 0);
  if (allZeroThrough(16)) return true; // ::
  if (allZeroThrough(15) && bytes[15] === 1) return true; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) addresses.
  if (allZeroThrough(10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIpv4(bytes.slice(12));
  }
  if (allZeroThrough(12)) return isBlockedIpv4(bytes.slice(12));
  // NAT64 64:ff9b::/96 carries an IPv4 address.
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    allZeroThrough(12)
  ) {
    return isBlockedIpv4(bytes.slice(12));
  }
  const first = bytes[0] ?? 0;
  const second = bytes[1] ?? 0;
  if ((first & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (first === 0xfe && ((second & 0xc0) === 0x80 || (second & 0xc0) === 0xc0)) {
    return true; // fe80::/10 link-local and fec0::/10 site-local
  }
  if (first === 0xff) return true; // multicast
  if (first === 0x20 && second === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) {
    return true; // documentation 2001:db8::/32
  }
  if (first === 0x01 && second === 0x00 && bytes.slice(2, 8).every((byte) => byte === 0)) {
    return true; // discard-only 100::/64
  }
  return false;
}

function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const octets = parseIpv4(address);
    return !octets || isBlockedIpv4(octets);
  }
  if (family === 6) return isBlockedIpv6(address);
  return true;
}

/**
 * Only the configured provider origin and Giphy asset hosts may be fetched, and
 * non-provider hosts must resolve exclusively to public addresses. Test mock providers
 * are allowed through the configured provider origin.
 */
async function assertSafeGifUrl(rawUrl: string, label: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GifError("invalid", `${label} URL is not a valid URL.`);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    throw new GifError("invalid", `${label} URL must use http or https without credentials.`);
  }
  const configuredOrigin = providerOrigin();
  const isConfiguredProvider = configuredOrigin !== null && parsed.origin === configuredOrigin;
  if (!isConfiguredProvider && !isKnownGiphyHost(parsed.hostname)) {
    throw new GifError("invalid", `${label} URL host is not allowed.`);
  }
  if (isConfiguredProvider) return parsed;
  const host = bareHost(parsed.hostname);
  let addresses: string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    try {
      const records = await lookupDns(host, { all: true, verbatim: true });
      addresses = records.map((record) => record.address);
    } catch {
      throw new GifError("not_found", `${label} host could not be resolved.`);
    }
  }
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) {
    throw new GifError("invalid", `${label} URL resolves to a private or reserved address.`);
  }
  return parsed;
}

async function downloadGif(url: string): Promise<Uint8Array> {
  const MAX_REDIRECTS = 5;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    await assertSafeGifUrl(current, hop === 0 ? "GIF download" : "GIF redirect");
    let response: Response;
    try {
      response = await fetch(current, {
        headers: { accept: "image/gif" },
        signal: AbortSignal.timeout(gifTimeoutMs()),
        redirect: "manual",
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new GifError("not_found", "GIF download timed out.");
      }
      throw new GifError("not_found", "GIF download could not reach the server.");
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancel errors on an already closed body.
      }
      if (!location) {
        throw new GifError("not_found", `GIF download failed with HTTP ${response.status}.`);
      }
      if (hop === MAX_REDIRECTS) {
        throw new GifError("not_found", "GIF download redirected too many times.");
      }
      try {
        current = new URL(location, current).toString();
      } catch {
        throw new GifError("invalid", "GIF redirect URL is not valid.");
      }
      continue;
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
  throw new GifError("not_found", "GIF download redirected too many times.");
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
  if (parsed.url !== null) await assertSafeGifUrl(parsed.url, "GIF source");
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
    await assertSafeGifUrl(url, "GIF download");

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
