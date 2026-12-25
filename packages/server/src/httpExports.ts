import {
  diagramExists,
  type ExportFile,
  exportBoard,
  exportDiagram,
  exportGarden,
  type GardenRecord,
  type GardenStore,
  getGarden,
  listGardens,
} from "@atrium/core";
import type { DaemonContext } from "./http";
import {
  decodePart,
  errorResponse,
  findGardenForBoard,
  jsonError,
  storeForGarden,
} from "./httpShared";

function fileResponse(file: ExportFile, kind: "board" | "garden" | "diagram"): Response {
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

function findGardenForDiagram(
  ctx: DaemonContext,
  diagramRef: string,
): { store: GardenStore; garden: GardenRecord } | null {
  for (const garden of listGardens()) {
    const store = storeForGarden(ctx, garden);
    if (store && diagramExists(store.database, diagramRef)) return { store, garden };
  }
  return null;
}

/**
 * Read-only export downloads: GET /api/boards/:boardId/export/:format,
 * GET /api/gardens/:gardenId/export/:format and
 * GET /api/diagrams/:diagramId/export/:format. Exports work in read-only Gardens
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

    const diagramMatch = /^\/api\/diagrams\/([^/]+)\/export\/([^/]+)$/.exec(pathname);
    if (diagramMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const diagramId = decodePart(diagramMatch[1] as string);
      const format = decodePart(diagramMatch[2] as string);
      const match = findGardenForDiagram(ctx, diagramId);
      if (!match) return jsonError(404, "not_found", `Diagram ${diagramId} was not found.`);
      const file = await exportDiagram(match.store.database, diagramId, format, {
        garden: { id: match.garden.id, name: match.garden.name },
      });
      return fileResponse(file, "diagram");
    }

    return null;
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
