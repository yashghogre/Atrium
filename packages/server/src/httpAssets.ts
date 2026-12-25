import { existsSync } from "node:fs";
import {
  AssetError,
  assertAssetId,
  type GardenRecord,
  type GardenStore,
  getGarden,
  listAssets,
  listGardens,
  openGardenStore,
  readAssetBytes,
  readAssetMeta,
  storeAsset,
} from "@atrium/core";
import type { DaemonContext } from "./http";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function storeForGarden(ctx: DaemonContext, garden: GardenRecord): GardenStore | null {
  if (!existsSync(garden.db_path)) return null;
  const key = `${garden.id}:${garden.db_path}`;
  let store = ctx.stores.get(key);
  if (!store) {
    store = openGardenStore(garden.db_path);
    ctx.stores.set(key, store);
  }
  return store;
}

function registeredStores(ctx: DaemonContext): GardenStore[] {
  const stores: GardenStore[] = [];
  for (const garden of listGardens()) {
    const store = storeForGarden(ctx, garden);
    if (store) stores.push(store);
  }
  return stores;
}

function assetErrorResponse(error: unknown): Response | null {
  if (!(error instanceof AssetError)) return null;
  return jsonError(error.code === "invalid" ? 400 : 404, error.code, error.message);
}

function optionalInt(url: URL, name: string): number | null {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return null;
  if (!/^\d+$/.test(raw)) {
    throw new AssetError("invalid", `${name} must be a non-negative integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new AssetError("invalid", `${name} is out of range.`);
  }
  return value;
}

interface UploadParts {
  bytes: Uint8Array;
  mime: string | null;
  filename: string | null;
}

async function readUpload(request: Request, url: URL): Promise<UploadParts> {
  const contentType = request.headers.get("content-type") ?? "";
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await request.arrayBuffer());
  } catch {
    throw new AssetError("invalid", "Upload body could not be read.");
  }
  return {
    bytes,
    mime: contentType.trim() ? contentType : null,
    filename: url.searchParams.get("filename"),
  };
}

function assetHeaders(mime: string, filename: string | null, size: number): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": mime,
    "content-length": String(size),
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
  };
  if (filename) {
    const safeName = filename.replace(/["\\\r\n]/g, "_");
    headers["content-disposition"] = `inline; filename="${safeName}"`;
  }
  return headers;
}

/** Asset upload and read routes. Returns null when the request is not for these routes. */
export async function handleAssetRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const uploadMatch = /^\/api\/gardens\/([^/]+)\/assets$/.exec(pathname);
    if (uploadMatch) {
      if (method !== "GET" && method !== "POST") {
        return jsonError(405, "method_not_allowed", "Use GET or POST.");
      }
      const gardenId = decodePart(uploadMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      if (method === "GET") {
        const mime = url.searchParams.get("mime")?.trim() || undefined;
        return json({ assets: listAssets(store.database, { mime }) });
      }
      const parts = await readUpload(request, url);
      const width = optionalInt(url, "width");
      const height = optionalInt(url, "height");
      const durationMs = optionalInt(url, "duration_ms");
      const result = storeAsset(store.database, {
        bytes: parts.bytes,
        mime: parts.mime,
        filename: parts.filename,
        width,
        height,
        durationMs,
        alt: url.searchParams.get("alt"),
      });
      return json({ asset: result.asset, deduped: result.deduped }, 201);
    }

    const gardenAssetMatch = /^\/api\/gardens\/([^/]+)\/assets\/([^/]+)(\/meta)?$/.exec(pathname);
    if (gardenAssetMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const gardenId = decodePart(gardenAssetMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      const assetId = assertAssetId(decodePart(gardenAssetMatch[2] as string));
      if (gardenAssetMatch[3]) {
        const asset = readAssetMeta(store.database, assetId);
        if (!asset) {
          return jsonError(404, "not_found", `Asset ${assetId} was not found in this Garden.`);
        }
        return json({ asset });
      }
      const found = readAssetBytes(store.database, assetId);
      if (!found) {
        return jsonError(404, "not_found", `Asset ${assetId} was not found in this Garden.`);
      }
      const body = new Blob([found.bytes as BlobPart], { type: found.asset.mime });
      return new Response(body, {
        headers: assetHeaders(found.asset.mime, found.asset.filename, found.bytes.length),
      });
    }

    const metaMatch = /^\/api\/assets\/([^/]+)\/meta$/.exec(pathname);
    if (metaMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const assetId = assertAssetId(decodePart(metaMatch[1] as string));
      for (const store of registeredStores(ctx)) {
        const asset = readAssetMeta(store.database, assetId);
        if (asset) return json({ asset });
      }
      return jsonError(404, "not_found", `Asset ${assetId} was not found.`);
    }

    const bytesMatch = /^\/api\/assets\/([^/]+)$/.exec(pathname);
    if (bytesMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const assetId = assertAssetId(decodePart(bytesMatch[1] as string));
      for (const store of registeredStores(ctx)) {
        const found = readAssetBytes(store.database, assetId);
        if (found) {
          const body = new Blob([found.bytes as BlobPart], { type: found.asset.mime });
          return new Response(body, {
            headers: assetHeaders(found.asset.mime, found.asset.filename, found.bytes.length),
          });
        }
      }
      return jsonError(404, "not_found", `Asset ${assetId} was not found.`);
    }

    return null;
  } catch (error) {
    const response = assetErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
