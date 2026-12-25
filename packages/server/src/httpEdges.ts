import { CardError, createEdges, deleteEdges, type GardenStore, getEdge } from "@atrium/core";
import { actorFromRequest, broadcastChange, originFromRequest } from "./events";
import type { DaemonContext } from "./http";
import {
  decodePart,
  errorResponse,
  findGardenForBoard,
  json,
  jsonError,
  readJsonObject,
  registeredStores,
  scopedGarden,
  type ScopedGarden,
} from "./httpShared";

function findStoreForEdge(
  ctx: DaemonContext,
  edgeId: string,
  scope: ScopedGarden | null,
): GardenStore | null {
  if (scope) return getEdge(scope.store.database, edgeId) ? scope.store : null;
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
    const scope = scopedGarden(ctx, request);
    const boardEdgesMatch = /^\/api\/boards\/([^/]+)\/edges$/.exec(pathname);
    if (boardEdgesMatch) {
      const boardId = decodePart(boardEdgesMatch[1] as string);
      if (method !== "POST") {
        return jsonError(405, "method_not_allowed", "Only POST is supported.");
      }
      const body = await readJsonObject(request);
      const match = findGardenForBoard(ctx, boardId, scope);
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
        const edgeStore = findStoreForEdge(ctx, firstId, scope);
        if (edgeStore) {
          const edge = getEdge(edgeStore.database, firstId);
          if (edge) match = findGardenForBoard(ctx, edge.board_id, scope);
        }
      }
      const store = match?.store ?? scope?.store ?? registeredStores(ctx)[0] ?? null;
      if (!store) throw new CardError("not_found", "No Garden is registered.");
      const result = deleteEdges(store.database, rawEdges, actorFromRequest(request));
      const gardenId = match?.garden.id ?? scope?.garden.id;
      if (gardenId) {
        broadcastChange(ctx, gardenId, originFromRequest(request), result.event);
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
      const store = findStoreForEdge(ctx, edgeId, scope);
      if (!store) throw new CardError("not_found", `Edge ${edgeId} was not found.`);
      const edge = getEdge(store.database, edgeId);
      const match = edge ? findGardenForBoard(ctx, edge.board_id, scope) : null;
      const result = deleteEdges(
        store.database,
        [{ id: edgeId, expected_rev: Number(rawExpected) }],
        actorFromRequest(request),
      );
      const gardenId = match?.garden.id ?? scope?.garden.id;
      if (gardenId) {
        broadcastChange(ctx, gardenId, originFromRequest(request), result.event);
      }
      return json({ ok: true, id: edgeId, change_rev: result.change.rev });
    }

    return null;
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
