import {
  type CardDto,
  CardError,
  createCards,
  deleteCard,
  getCardGraph,
  listCards,
  updateBoardCamera,
  updateCards,
} from "@atrium/core";
import type { DaemonContext } from "./http";
import { actorFromRequest, broadcastChange, originFromRequest } from "./events";
import {
  decodePart,
  errorResponse,
  findGardenForBoard,
  findGardenForCard,
  findStoreForBoard,
  findStoreForCard,
  json,
  jsonError,
  readJsonObject,
  registeredStores,
  scopedGarden,
} from "./httpShared";
import { prepareCardCreateInputs } from "./mediaInput";

/** Card and camera routes. Returns null when the request is not for these routes. */
export async function handleCardRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const scope = scopedGarden(ctx, request);
    const boardCardsMatch = /^\/api\/boards\/([^/]+)\/cards$/.exec(pathname);
    if (boardCardsMatch) {
      const boardId = decodePart(boardCardsMatch[1] as string);
      if (method === "GET") {
        const store = findStoreForBoard(ctx, boardId, scope);
        if (!store) throw new CardError("not_found", `Board ${boardId} was not found.`);
        return json({ cards: listCards(store.database, boardId) });
      }
      if (method === "POST") {
        const body = await readJsonObject(request);
        const match = findGardenForBoard(ctx, boardId, scope);
        if (!match) throw new CardError("not_found", `Board ${boardId} was not found.`);
        const prepared = prepareCardCreateInputs(
          match.store.database,
          match.garden.path,
          body.cards,
        );
        const result = createCards(
          match.store.database,
          boardId,
          prepared,
          actorFromRequest(request),
        );
        broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
        return json({ cards: result.cards, change_rev: result.change.rev }, 201);
      }
      return jsonError(405, "method_not_allowed", "Method not allowed.");
    }

    const cameraMatch = /^\/api\/boards\/([^/]+)\/camera$/.exec(pathname);
    if (cameraMatch) {
      if (method !== "PATCH")
        return jsonError(405, "method_not_allowed", "Only PATCH is supported.");
      const boardId = decodePart(cameraMatch[1] as string);
      const body = await readJsonObject(request);
      const match = findGardenForBoard(ctx, boardId, scope);
      if (!match) throw new CardError("not_found", `Board ${boardId} was not found.`);
      const result = updateBoardCamera(
        match.store.database,
        boardId,
        body.camera,
        body.expected_rev,
        actorFromRequest(request),
      );
      broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
      return json({ camera: result.camera, rev: result.rev });
    }

    if (pathname === "/api/cards") {
      if (method !== "PATCH")
        return jsonError(405, "method_not_allowed", "Only PATCH is supported.");
      const body = await readJsonObject(request);
      const rawUpdates = body.updates;
      const firstId =
        Array.isArray(rawUpdates) && rawUpdates[0] && typeof rawUpdates[0] === "object"
          ? (rawUpdates[0] as { id?: unknown }).id
          : undefined;
      const match = typeof firstId === "string" ? findGardenForCard(ctx, firstId, scope) : null;
      const store = match?.store ?? scope?.store ?? registeredStores(ctx)[0] ?? null;
      if (!store) throw new CardError("not_found", "No Garden is registered.");
      const result = updateCards(store.database, rawUpdates, actorFromRequest(request));
      const gardenId = match?.garden.id ?? scope?.garden.id;
      if (gardenId) {
        broadcastChange(ctx, gardenId, originFromRequest(request), result.event);
      }
      return json({ cards: result.cards, change_rev: result.change.rev });
    }

    const cardMatch = /^\/api\/cards\/([^/]+)$/.exec(pathname);
    if (cardMatch) {
      const cardId = decodePart(cardMatch[1] as string);
      if (method === "GET") {
        const store = findStoreForCard(ctx, cardId, scope);
        const detail = store ? getCardGraph(store.database, cardId) : null;
        if (!detail) throw new CardError("not_found", `Card ${cardId} was not found.`);
        return json({
          card: detail.card,
          edges: detail.edges,
          backlinks: detail.backlinks,
          neighbours: detail.neighbours,
        });
      }
      if (method === "PATCH") {
        const body = await readJsonObject(request);
        const match = findGardenForCard(ctx, cardId, scope);
        if (!match) throw new CardError("not_found", `Card ${cardId} was not found.`);
        const result = updateCards(
          match.store.database,
          [{ id: cardId, patch: body.patch, expected_rev: body.expected_rev }],
          actorFromRequest(request),
        );
        broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
        return json({
          card: result.cards[0] as CardDto,
          cards: result.cards,
          change_rev: result.change.rev,
        });
      }
      if (method === "DELETE") {
        const rawExpected = url.searchParams.get("expected_rev");
        if (rawExpected === null || rawExpected === "") {
          throw new CardError("invalid", "expected_rev is required.");
        }
        if (!/^\d+$/.test(rawExpected)) {
          throw new CardError("invalid", "expected_rev must be a positive integer.");
        }
        const expectedRev = Number(rawExpected);
        const match = findGardenForCard(ctx, cardId, scope);
        if (!match) throw new CardError("not_found", `Card ${cardId} was not found.`);
        const result = deleteCard(
          match.store.database,
          cardId,
          expectedRev,
          actorFromRequest(request),
        );
        broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
        return json({ ok: true, id: cardId, change_rev: result.change.rev });
      }
      return jsonError(405, "method_not_allowed", "Method not allowed.");
    }

    return null;
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
