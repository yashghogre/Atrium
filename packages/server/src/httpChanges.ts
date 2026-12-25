import { existsSync } from "node:fs";
import {
  type GardenRecord,
  type GardenStore,
  getGarden,
  HistoryError,
  listChanges,
  openGardenStore,
  revertChange,
  undoPersonChange,
} from "@atrium/core";
import { actorFromRequest, broadcastChange, originFromRequest } from "./events";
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

function historyErrorResponse(error: unknown): Response | null {
  if (!(error instanceof HistoryError)) return null;
  const status =
    error.code === "invalid"
      ? 400
      : error.code === "forbidden"
        ? 403
        : error.code === "not_found"
          ? 404
          : 409;
  return jsonError(status, error.code, error.message);
}

function parseNonNegativeInt(raw: string | null, name: string): number | undefined {
  if (raw === null || raw === "") return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new HistoryError("invalid", `${name} must be a non-negative integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new HistoryError("invalid", `${name} is out of range.`);
  }
  return value;
}

/** Change log reads plus the agent revert and person undo endpoints. */
export async function handleChangeRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const changesMatch = /^\/api\/gardens\/([^/]+)\/changes$/.exec(pathname);
    if (changesMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const gardenId = decodePart(changesMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      const since = parseNonNegativeInt(url.searchParams.get("since"), "since") ?? 0;
      const limit = parseNonNegativeInt(url.searchParams.get("limit"), "limit");
      if (limit !== undefined && (limit < 1 || limit > 1000)) {
        throw new HistoryError("invalid", "limit must be an integer from 1 to 1000.");
      }
      const boardId = url.searchParams.get("board_id") || undefined;
      const result = listChanges(store.database, { since, limit, board_id: boardId });
      return json({
        garden_id: garden.id,
        latest_rev: result.latest_rev,
        changes: result.changes,
      });
    }

    const undoMatch = /^\/api\/gardens\/([^/]+)\/undo$/.exec(pathname);
    if (undoMatch) {
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const gardenId = decodePart(undoMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      const result = undoPersonChange(store.database);
      broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      return json({
        ok: true,
        reverted_rev: result.reverted_rev,
        rev: result.change.rev,
        ids: result.ids,
        summary: result.summary,
        change: result.change,
      });
    }

    const revertMatch = /^\/api\/gardens\/([^/]+)\/changes\/([^/]+)\/revert$/.exec(pathname);
    if (revertMatch) {
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const gardenId = decodePart(revertMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      const rawRev = decodePart(revertMatch[2] as string);
      if (!/^\d+$/.test(rawRev)) {
        throw new HistoryError("invalid", "rev must be a positive integer change revision.");
      }
      const actor = actorFromRequest(request);
      const result = revertChange(store.database, Number(rawRev), actor);
      broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      return json({
        ok: true,
        reverted_rev: result.reverted_rev,
        rev: result.change.rev,
        ids: result.ids,
        summary: result.summary,
        change: result.change,
      });
    }

    return null;
  } catch (error) {
    const response = historyErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
