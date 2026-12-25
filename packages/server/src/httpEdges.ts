import { CardError, createEdges, deleteEdges, type GardenStore, getEdge } from "@atrium/core";
import { actorFromRequest, broadcastChange, originFromRequest } from "./events";
import type { DaemonContext } from "./http";
import {
  cardErrorResponse,
  decodePart,
  findGardenForBoard,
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
      const match = findGardenForBoard(ctx, boardId);
      if (!match) throw new CardError("not_found", `Board ${boardId} was not found.`);
      const result = createEdges(
        match.store.database,
        boardId,
        body.edges,
        actorFromRequest(request),
      );
      broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
      return json({ edges: result.edges, change_rev: result.change.rev }, 201);
    }

    if (pathname === "/api/edges") {
      if (method !== "DELETE") {
        return jsonError(405, "method_not_allowed", "Only DELETE is supported.");
      }
      const body = await readJsonObject(request);
      const rawEdges = body.edges;
      const firstId =
        Array.isArray(rawEdges) &&
        rawEdges[0] &&
        typeof rawEdges[0] === "object" &&
        typeof (rawEdges[0] as { id?: unknown }).id === "string"
          ? ((rawEdges[0] as { id: string }).id ?? null)
          : null;
      let match: { store: GardenStore; garden: { id: string } } | null = null;
      if (firstId) {
        const edgeStore = findStoreForEdge(ctx, firstId);
        if (edgeStore) {
          const edge = getEdge(edgeStore.database, firstId);
          if (edge) match = findGardenForBoard(ctx, edge.board_id);
        }
      }
      const store = match?.store ?? registeredStores(ctx)[0] ?? null;
      if (!store) throw new CardError("not_found", "No Garden is registered.");
      const result = deleteEdges(store.database, rawEdges, actorFromRequest(request));
      if (match) {
        broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
      }
      return json({ ok: true, ids: result.ids, change_rev: result.change.rev });
    }

    const edgeMatch = /^\/api\/edges\/([^/]+)$/.exec(pathname);
    if (edgeMatch) {
      const edgeId = decodePart(edgeMatch[1] as string);
      if (method !== "DELETE") {
        return jsonError(405, "method_not_allowed", "Only DELETE is supported.");
      }
      const rawExpected = url.searchParams.get("expected_rev");
      if (rawExpected === null || rawExpected === "") {
        throw new CardError("invalid", "expected_rev is required.");
      }
      if (!/^\d+$/.test(rawExpected)) {
        throw new CardError("invalid", "expected_rev must be a positive integer.");
      }
      const store = findStoreForEdge(ctx, edgeId);
      if (!store) throw new CardError("not_found", `Edge ${edgeId} was not found.`);
      const edge = getEdge(store.database, edgeId);
      const match = edge ? findGardenForBoard(ctx, edge.board_id) : null;
      const result = deleteEdges(
        store.database,
        [{ id: edgeId, expected_rev: Number(rawExpected) }],
        actorFromRequest(request),
      );
      if (match) {
        broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
      }
      return json({ ok: true, id: edgeId, change_rev: result.change.rev });
    }

    return null;
  } catch (error) {
    const response = cardErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
