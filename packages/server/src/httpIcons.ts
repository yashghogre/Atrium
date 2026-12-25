import { existsSync } from "node:fs";
import {
  type GardenStore,
  getCustomIcon,
  getGarden,
  IconError,
  listCustomIcons,
  listGardens,
  openGardenStore,
  searchIcons,
  storeCustomIcon,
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
  if (!garden) throw new IconError("not_found", `Garden ${gardenId} is not registered.`);
  if (!existsSync(garden.db_path)) {
    throw new IconError("not_found", `Garden database is missing at ${garden.db_path}.`);
  }
  const key = `${garden.id}:${garden.db_path}`;
  let store = ctx.stores.get(key);
  if (!store) {
    store = openGardenStore(garden.db_path);
    ctx.stores.set(key, store);
  }
  return store;
}

/** Optional Garden for flat `/api/icons` routes: explicit id, else the first registered Garden. */
function optionalStore(ctx: DaemonContext, explicitGardenId: string | null): GardenStore | null {
  if (explicitGardenId) return storeForGarden(ctx, explicitGardenId);
  for (const garden of listGardens()) {
    if (!existsSync(garden.db_path)) continue;
    const key = `${garden.id}:${garden.db_path}`;
    let store = ctx.stores.get(key);
    if (!store) {
      store = openGardenStore(garden.db_path);
      ctx.stores.set(key, store);
    }
    return store;
  }
  return null;
}

async function readUploadBody(
  request: Request,
  url: URL,
  gardenId: string | null,
): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    throw new IconError("invalid", "Request body could not be read.");
  }
  const trimmed = raw.trim();
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json") || trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new IconError("invalid", "Request body must be valid JSON.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new IconError("invalid", "Request body must be a JSON object.");
    }
    return parsed as Record<string, unknown>;
  }
  const body: Record<string, unknown> = { svg: raw };
  const name = url.searchParams.get("name");
  if (name) body.name = name;
  if (gardenId) body.garden_id = gardenId;
  return body;
}

function parseLimit(url: URL): number | undefined {
  const raw = url.searchParams.get("limit");
  if (raw === null || raw.trim() === "") return undefined;
  if (!/^\d+$/.test(raw.trim())) {
    throw new IconError("invalid", "limit must be an integer from 1 to 100.");
  }
  const limit = Number(raw.trim());
  if (limit < 1 || limit > 100) {
    throw new IconError("invalid", "limit must be an integer from 1 to 100.");
  }
  return limit;
}

function searchResponse(store: GardenStore | null, url: URL): Response {
  const query = url.searchParams.get("q") ?? url.searchParams.get("query") ?? "";
  const limit = parseLimit(url) ?? 40;
  const icons = searchIcons(store ? store.database : null, query, limit);
  return json({
    query,
    icons,
    results: icons,
    custom_count: store ? listCustomIcons(store.database).length : 0,
  });
}

function uploadResponse(store: GardenStore | null, body: Record<string, unknown>): Response {
  if (!store) {
    throw new IconError("not_found", "No Garden is registered to store custom icons.");
  }
  const { garden_id: _gardenId, ...input } = body;
  const result = storeCustomIcon(store.database, input);
  return json({ icon: result.icon }, 201);
}

/** Icon catalog search, custom SVG upload and custom icon reads. */
export async function handleIconRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const customMatch = /^\/api\/gardens\/([^/]+)\/icons\/custom\/([^/]+)$/.exec(pathname);
    if (customMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const store = storeForGarden(ctx, decodePart(customMatch[1] as string));
      const icon = getCustomIcon(store.database, decodePart(customMatch[2] as string));
      if (!icon) return jsonError(404, "not_found", "Custom icon was not found.");
      return json({ icon });
    }

    if (
      pathname === "/api/icons" ||
      pathname === "/api/icons/search" ||
      pathname === "/api/icons/custom" ||
      pathname === "/api/icons/upload"
    ) {
      if (pathname === "/api/icons" || pathname === "/api/icons/search") {
        if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
        return searchResponse(optionalStore(ctx, url.searchParams.get("garden_id")), url);
      }
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const body = await readUploadBody(request, url, null);
      const explicit =
        typeof body.garden_id === "string"
          ? body.garden_id
          : (url.searchParams.get("garden_id") ?? null);
      return uploadResponse(optionalStore(ctx, explicit), body);
    }

    const iconsMatch = /^\/api\/gardens\/([^/]+)\/icons(?:\/(search|upload))?$/.exec(pathname);
    if (!iconsMatch) return null;
    const gardenId = decodePart(iconsMatch[1] as string);
    const action = iconsMatch[2];
    const store = storeForGarden(ctx, gardenId);

    if (method === "GET" && action !== "upload") {
      return searchResponse(store, url);
    }

    if (method === "POST" && action !== "search") {
      const body = await readUploadBody(request, url, gardenId);
      return uploadResponse(store, body);
    }

    return jsonError(405, "method_not_allowed", "Use GET or POST.");
  } catch (error) {
    if (error instanceof IconError) {
      return jsonError(error.code === "invalid" ? 400 : 404, error.code, error.message);
    }
    throw error;
  }
}
