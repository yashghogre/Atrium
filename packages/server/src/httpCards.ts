import { existsSync } from "node:fs";
import {
  boardExists,
  type CardDto,
  CardError,
  createCards,
  deleteCard,
  type GardenRecord,
  type GardenStore,
  getCard,
  getCardGraph,
  listCards,
  listGardens,
  openGardenStore,
  updateBoardCamera,
  updateCards,
} from "@atrium/core";
import type { DaemonContext } from "./http";
import { actorFromRequest, broadcastChange, originFromRequest } from "./events";
import { prepareCardCreateInputs } from "./mediaInput";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

export function decodePart(value: string): string {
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

export function registeredStores(ctx: DaemonContext): GardenStore[] {
  const stores: GardenStore[] = [];
  for (const garden of listGardens()) {
    const store = storeForGarden(ctx, garden);
    if (store) stores.push(store);
  }
  return stores;
}

export function findStoreForBoard(ctx: DaemonContext, boardId: string): GardenStore | null {
  for (const store of registeredStores(ctx)) {
    if (boardExists(store.database, boardId)) return store;
  }
  return null;
}

export function findGardenForBoard(
  ctx: DaemonContext,
  boardId: string,
): { store: GardenStore; garden: GardenRecord } | null {
  for (const garden of listGardens()) {
    const store = storeForGarden(ctx, garden);
    if (store && boardExists(store.database, boardId)) return { store, garden };
  }
  return null;
}

function findStoreForCard(ctx: DaemonContext, cardId: string): GardenStore | null {
  for (const store of registeredStores(ctx)) {
    if (getCard(store.database, cardId)) return store;
  }
  return null;
}

export function findGardenForCard(
  ctx: DaemonContext,
  cardId: string,
): { store: GardenStore; garden: GardenRecord } | null {
  for (const garden of listGardens()) {
    const store = storeForGarden(ctx, garden);
    if (store && getCard(store.database, cardId)) return { store, garden };
  }
  return null;
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new CardError("invalid", "Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CardError("invalid", "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export function cardErrorResponse(error: unknown): Response | null {
  if (!(error instanceof CardError)) return null;
  const status = error.code === "invalid" ? 400 : error.code === "not_found" ? 404 : 409;
  return jsonError(status, error.code, error.message);
}

/** Card and camera routes. Returns null when the request is not for these routes. */
export async function handleCardRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const boardCardsMatch = /^\/api\/boards\/([^/]+)\/cards$/.exec(pathname);
    if (boardCardsMatch) {
      const boardId = decodePart(boardCardsMatch[1] as string);
      if (method === "GET") {
        const store = findStoreForBoard(ctx, boardId);
        if (!store) throw new CardError("not_found", `Board ${boardId} was not found.`);
        return json({ cards: listCards(store.database, boardId) });
      }
      if (method === "POST") {
        const body = await readJsonObject(request);
        const match = findGardenForBoard(ctx, boardId);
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
      const match = findGardenForBoard(ctx, boardId);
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
      const match = typeof firstId === "string" ? findGardenForCard(ctx, firstId) : null;
      const store = match?.store ?? registeredStores(ctx)[0] ?? null;
      if (!store) throw new CardError("not_found", "No Garden is registered.");
      const result = updateCards(store.database, rawUpdates, actorFromRequest(request));
      if (match) {
        broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
      }
      return json({ cards: result.cards, change_rev: result.change.rev });
    }

    const cardMatch = /^\/api\/cards\/([^/]+)$/.exec(pathname);
    if (cardMatch) {
      const cardId = decodePart(cardMatch[1] as string);
      if (method === "GET") {
        const store = findStoreForCard(ctx, cardId);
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
        const match = findGardenForCard(ctx, cardId);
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
        const match = findGardenForCard(ctx, cardId);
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
    const response = cardErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
