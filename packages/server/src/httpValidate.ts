import { getGarden, validateBoard } from "@atrium/core";
import type { DaemonContext } from "./http";
import { decodePart, errorResponse, json, jsonError, storeForGarden } from "./httpShared";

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
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
