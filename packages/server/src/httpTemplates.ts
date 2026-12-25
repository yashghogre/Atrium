import { existsSync } from "node:fs";
import {
  type GardenRecord,
  type GardenStore,
  getGarden,
  listBuiltinTemplates,
  listUserTemplates,
  openGardenStore,
  saveBoardAsTemplate,
  UserTemplateError,
} from "@atrium/core";
import type { DaemonContext } from "./http";
import { cardErrorResponse, decodePart, findStoreForBoard, readJsonObject } from "./httpCards";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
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

function templateErrorResponse(error: unknown): Response | null {
  if (!(error instanceof UserTemplateError)) return null;
  const status = error.code === "invalid" ? 400 : error.code === "not_found" ? 404 : 409;
  return jsonError(status, error.code, error.message);
}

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
    const templateResponse = templateErrorResponse(error);
    if (templateResponse) return templateResponse;
    const cardResponse = cardErrorResponse(error);
    if (cardResponse) return cardResponse;
    throw error;
  }
}
