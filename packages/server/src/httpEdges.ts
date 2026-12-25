import { CardError, createEdges, deleteEdges, type GardenStore, getEdge } from "@atrium/core";
import type { DaemonContext } from "./http";
import {
  cardErrorResponse,
  decodePart,
  findStoreForBoard,
  readJsonObject,
  registeredStores,
} from "./httpCards";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function findStoreForEdge(ctx: DaemonContext, edgeId: string): GardenStore | null {
  for (const store of registeredStores(ctx)) {
    if (getEdge(store.database, edgeId)) return store;
  }
  return null;
}

/** Card edge routes. Returns null when the request is not for these routes. */
export async function handleEdgeRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const boardEdgesMatch = /^\/api\/boards\/([^/]+)\/edges$/.exec(pathname);
    if (boardEdgesMatch) {
      const boardId = decodePart(boardEdgesMatch[1] as string);
      if (method !== "POST") {
        return jsonError(405, "method_not_allowed", "Only POST is supported.");
      }
      const body = await readJsonObject(request);
      const store = findStoreForBoard(ctx, boardId);
      if (!store) throw new CardError("not_found", `Board ${boardId} was not found.`);
      const edges = createEdges(store.database, boardId, body.edges);
      return json({ edges }, 201);
    }

    if (pathname === "/api/edges") {
      if (method !== "DELETE") {
        return jsonError(405, "method_not_allowed", "Only DELETE is supported.");
      }
      const body = await readJsonObject(request);
      const rawIds = body.ids;
      const firstId =
        Array.isArray(rawIds) && typeof rawIds[0] === "string" ? (rawIds[0] as string) : null;
      const store =
        (firstId ? findStoreForEdge(ctx, firstId) : null) ?? registeredStores(ctx)[0] ?? null;
      if (!store) throw new CardError("not_found", "No Garden is registered.");
      const ids = deleteEdges(store.database, rawIds);
      return json({ ok: true, ids });
    }

    const edgeMatch = /^\/api\/edges\/([^/]+)$/.exec(pathname);
    if (edgeMatch) {
      const edgeId = decodePart(edgeMatch[1] as string);
      if (method !== "DELETE") {
        return jsonError(405, "method_not_allowed", "Only DELETE is supported.");
      }
      const store = findStoreForEdge(ctx, edgeId);
      if (!store) throw new CardError("not_found", `Edge ${edgeId} was not found.`);
      deleteEdges(store.database, [edgeId]);
      return json({ ok: true, id: edgeId });
    }

    return null;
  } catch (error) {
    const response = cardErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
