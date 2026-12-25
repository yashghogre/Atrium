import { existsSync } from "node:fs";
import {
  AssetError,
  cacheGif,
  clearGifProviderKey,
  findGifPackItem,
  type GardenStore,
  GifError,
  getGarden,
  isGifPackEnabled,
  listGifPackItems,
  openGardenStore,
  publicSettings,
  readGifPackItemBytes,
  SettingsError,
  searchGifs,
  setGifPackEnabled,
  setGifProviderKey,
  storeGifPackItem,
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

function storeForGarden(ctx: DaemonContext, gardenId: string): GardenStore {
  const garden = getGarden(gardenId);
  if (!garden) throw new GifError("not_found", `Garden ${gardenId} is not registered.`);
  if (!existsSync(garden.db_path)) {
    throw new GifError("not_found", `Garden database is missing at ${garden.db_path}.`);
  }
  const key = `${garden.id}:${garden.db_path}`;
  let store = ctx.stores.get(key);
  if (!store) {
    store = openGardenStore(garden.db_path);
    ctx.stores.set(key, store);
  }
  return store;
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new GifError("invalid", "Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GifError("invalid", "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function routeErrorResponse(error: unknown): Response | null {
  if (error instanceof GifError) {
    return jsonError(error.code === "invalid" ? 400 : 404, error.code, error.message);
  }
  if (error instanceof SettingsError) return jsonError(400, "invalid", error.message);
  if (error instanceof AssetError) {
    return jsonError(error.code === "invalid" ? 400 : 404, error.code, error.message);
  }
  return null;
}

/** Settings, local GIF pack and online GIF routes. Returns null for other routes. */
export async function handleGifRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    if (pathname === "/api/settings") {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      return json({ settings: publicSettings() });
    }

    if (pathname === "/api/settings/gif-provider/key") {
      if (method === "PUT") {
        const body = await readJsonObject(request);
        return json({ settings: setGifProviderKey(body.apiKey) });
      }
      if (method === "DELETE") {
        return json({ settings: clearGifProviderKey() });
      }
      return jsonError(405, "method_not_allowed", "Use PUT or DELETE.");
    }

    if (pathname === "/api/settings/gif-pack") {
      if (method !== "PUT") return jsonError(405, "method_not_allowed", "Use PUT.");
      const body = await readJsonObject(request);
      return json({ settings: setGifPackEnabled(body.enabled) });
    }

    if (pathname === "/api/gif-pack") {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      return json({ enabled: isGifPackEnabled(), items: listGifPackItems() });
    }

    const previewMatch = /^\/api\/gif-pack\/items\/([^/]+)\/preview$/.exec(pathname);
    if (previewMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const itemId = decodePart(previewMatch[1] as string);
      if (!findGifPackItem(itemId)) {
        return jsonError(404, "not_found", `Local GIF pack item "${itemId}" was not found.`);
      }
      const bytes = await readGifPackItemBytes(itemId);
      return new Response(new Blob([bytes as BlobPart], { type: "image/gif" }), {
        headers: {
          "content-type": "image/gif",
          "content-length": String(bytes.length),
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    }

    const packCacheMatch = /^\/api\/gardens\/([^/]+)\/gif-pack\/([^/]+)\/cache$/.exec(pathname);
    if (packCacheMatch) {
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const store = storeForGarden(ctx, decodePart(packCacheMatch[1] as string));
      const result = await storeGifPackItem(
        store.database,
        decodePart(packCacheMatch[2] as string),
      );
      return json(result);
    }

    const searchMatch = /^\/api\/gardens\/([^/]+)\/gifs\/search$/.exec(pathname);
    if (searchMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const store = storeForGarden(ctx, decodePart(searchMatch[1] as string));
      const query = url.searchParams.get("query") ?? url.searchParams.get("q") ?? "";
      const rawLimit = url.searchParams.get("limit");
      let limit: number | undefined;
      if (rawLimit !== null && rawLimit !== "") {
        if (!/^\d+$/.test(rawLimit)) {
          throw new GifError("invalid", "limit must be an integer from 1 to 50.");
        }
        limit = Number(rawLimit);
      }
      const result = await searchGifs(store.database, query, limit);
      return json(result);
    }

    const cacheMatch = /^\/api\/gardens\/([^/]+)\/gifs\/cache$/.exec(pathname);
    if (cacheMatch) {
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const store = storeForGarden(ctx, decodePart(cacheMatch[1] as string));
      const body = await readJsonObject(request);
      const result = await cacheGif(store.database, body.source);
      return json(result);
    }

    return null;
  } catch (error) {
    const response = routeErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
