import {
  getGarden,
  listBuiltinTemplates,
  listUserTemplates,
  saveBoardAsTemplate,
  UserTemplateError,
} from "@atrium/core";
import type { DaemonContext } from "./http";
import {
  decodePart,
  errorResponse,
  findStoreForBoard,
  json,
  jsonError,
  readJsonObject,
  storeForGarden,
} from "./httpShared";

/** Saved Template routes: list a Garden's built-in + user templates, save a Board as one. */
export async function handleTemplateRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const gardenTemplatesMatch = /^\/api\/gardens\/([^/]+)\/templates$/.exec(pathname);
    if (gardenTemplatesMatch) {
      if (method !== "GET") {
        return jsonError(405, "method_not_allowed", "Only GET is supported.");
      }
      const gardenId = decodePart(gardenTemplatesMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      return json({
        templates: [...listBuiltinTemplates(), ...listUserTemplates(store.database)],
      });
    }

    const boardTemplatesMatch = /^\/api\/boards\/([^/]+)\/templates$/.exec(pathname);
    if (boardTemplatesMatch) {
      if (method !== "POST") {
        return jsonError(405, "method_not_allowed", "Only POST is supported.");
      }
      const boardId = decodePart(boardTemplatesMatch[1] as string);
      const body = await readJsonObject(request);
      const store = findStoreForBoard(ctx, boardId);
      if (!store) throw new UserTemplateError("not_found", `Board ${boardId} was not found.`);
      const template = saveBoardAsTemplate(store.database, boardId, body.name);
      return json({ template }, 201);
    }

    return null;
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
