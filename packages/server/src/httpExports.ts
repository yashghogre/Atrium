import { existsSync } from "node:fs";
import {
  ExportError,
  type ExportFile,
  exportBoard,
  exportGarden,
  type GardenRecord,
  type GardenStore,
  getGarden,
  openGardenStore,
} from "@atrium/core";
import type { DaemonContext } from "./http";
import { findGardenForBoard } from "./httpCards";

function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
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

function fileResponse(file: ExportFile, kind: "board" | "garden"): Response {
  const safeName = file.filename.replace(/["\\\r\n]/g, "_");
  const body = new Blob([file.bytes as BlobPart], { type: file.mime });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": file.mime,
      "content-length": String(file.bytes.length),
      "content-disposition": `attachment; filename="${safeName}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-atrium-export": kind,
    },
  });
}

function exportErrorResponse(error: unknown): Response | null {
  if (!(error instanceof ExportError)) return null;
  return jsonError(error.code === "invalid" ? 400 : 404, error.code, error.message);
}

/**
 * Read-only export downloads: GET /api/boards/:boardId/export/:format and
 * GET /api/gardens/:gardenId/export/:format. Exports work in read-only Gardens
 * and never write domain rows, revisions or change-log entries.
 */
export async function handleExportRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const boardMatch = /^\/api\/boards\/([^/]+)\/export\/([^/]+)$/.exec(pathname);
    if (boardMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const boardId = decodePart(boardMatch[1] as string);
      const format = decodePart(boardMatch[2] as string);
      const match = findGardenForBoard(ctx, boardId);
      if (!match) return jsonError(404, "not_found", `Board ${boardId} was not found.`);
      const file = await exportBoard(match.store.database, boardId, format, {
        garden: { id: match.garden.id, name: match.garden.name },
      });
      return fileResponse(file, "board");
    }

    const gardenMatch = /^\/api\/gardens\/([^/]+)\/export\/([^/]+)$/.exec(pathname);
    if (gardenMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const gardenId = decodePart(gardenMatch[1] as string);
      const format = decodePart(gardenMatch[2] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      const file = await exportGarden(store.database, { id: garden.id, name: garden.name }, format);
      return fileResponse(file, "garden");
    }

    return null;
  } catch (error) {
    const response = exportErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
