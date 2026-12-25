import { existsSync } from "node:fs";
import {
  type GardenRecord,
  type GardenStore,
  getGarden,
  openGardenStore,
  ValidationError,
  validateBoard,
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

/** Deterministic read-only Board validation route. Never writes or auto-fixes anything. */
export async function handleValidateRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const match = /^\/api\/gardens\/([^/]+)\/boards\/([^/]+)\/validate$/.exec(url.pathname);
  if (!match) return null;
  if (request.method !== "GET") {
    return jsonError(405, "method_not_allowed", "Use GET.");
  }
  const gardenId = decodePart(match[1] as string);
  const garden = getGarden(gardenId);
  if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
  const store = storeForGarden(ctx, garden);
  if (!store) {
    return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
  }
  const boardId = decodePart(match[2] as string);
  try {
    const result = validateBoard(store.database, garden.path, boardId);
    return json({
      garden: { id: garden.id, name: garden.name, path: garden.path },
      ...result,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return jsonError(error.code === "invalid" ? 400 : 404, error.code, error.message);
    }
    throw error;
  }
}
