import { existsSync } from "node:fs";
import {
  type GardenRecord,
  type GardenStore,
  getBoardOutline,
  getCardDetail,
  getCardSubgraph,
  getGarden,
  openGardenStore,
  UnderstandingError,
} from "@atrium/core";
import { ContextError, parseUiContextInput, readGardenContext } from "./context";
import type { DaemonContext } from "./http";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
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

function publicGarden(garden: GardenRecord): { id: string; name: string; path: string } {
  return { id: garden.id, name: garden.name, path: garden.path };
}

function missingGarden(gardenId: string): Response {
  return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
}

function missingDatabase(garden: GardenRecord): Response {
  return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
}

/**
 * Garden-scoped understanding reads (outline, subgraph, full Card) plus the daemon-memory
 * live UI context routes. Reads never write domain data.
 */
export async function handleUnderstandRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const outlineMatch = /^\/api\/gardens\/([^/]+)\/boards\/([^/]+)\/outline$/.exec(pathname);
    if (outlineMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const gardenId = decodePart(outlineMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return missingGarden(gardenId);
      const store = storeForGarden(ctx, garden);
      if (!store) return missingDatabase(garden);
      const boardId = decodePart(outlineMatch[2] as string);
      const outline = getBoardOutline(store, garden.id, boardId);
      if (!outline) {
        return jsonError(404, "not_found", `Board ${boardId} was not found in this Garden.`);
      }
      return json({ garden: publicGarden(garden), ...outline });
    }

    const subgraphMatch = /^\/api\/gardens\/([^/]+)\/cards\/([^/]+)\/subgraph$/.exec(pathname);
    if (subgraphMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const gardenId = decodePart(subgraphMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return missingGarden(gardenId);
      const store = storeForGarden(ctx, garden);
      if (!store) return missingDatabase(garden);
      const rawDepth = url.searchParams.get("depth");
      let depth: number | undefined;
      if (rawDepth !== null && rawDepth !== "") {
        if (!/^\d+$/.test(rawDepth)) {
          throw new UnderstandingError("invalid", "depth must be 1 or 2.");
        }
        depth = Number(rawDepth);
      }
      const cardId = decodePart(subgraphMatch[2] as string);
      const subgraph = getCardSubgraph(store.database, cardId, depth);
      if (!subgraph) {
        return jsonError(404, "not_found", `Card ${cardId} was not found in this Garden.`);
      }
      return json({ garden: publicGarden(garden), ...subgraph });
    }

    const cardMatch = /^\/api\/gardens\/([^/]+)\/cards\/([^/]+)$/.exec(pathname);
    if (cardMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const gardenId = decodePart(cardMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return missingGarden(gardenId);
      const store = storeForGarden(ctx, garden);
      if (!store) return missingDatabase(garden);
      const cardId = decodePart(cardMatch[2] as string);
      const detail = getCardDetail(store.database, cardId);
      if (!detail) {
        return jsonError(404, "not_found", `Card ${cardId} was not found in this Garden.`);
      }
      return json({
        garden: publicGarden(garden),
        card: detail.card,
        edges: detail.edges,
        backlinks: detail.backlinks,
        neighbours: detail.neighbours,
        diagram: detail.diagram,
      });
    }

    const contextMatch = /^\/api\/gardens\/([^/]+)\/context$/.exec(pathname);
    if (contextMatch) {
      const gardenId = decodePart(contextMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return missingGarden(gardenId);
      if (method === "GET") {
        const store = storeForGarden(ctx, garden);
        if (!store) return missingDatabase(garden);
        const boardId = url.searchParams.get("board_id") || undefined;
        const stored = ctx.contexts.get(garden.id);
        return json(readGardenContext(store, garden, boardId, stored));
      }
      if (method === "PUT") {
        let raw: unknown;
        try {
          raw = await request.json();
        } catch {
          throw new ContextError("invalid", "Request body must be valid JSON.");
        }
        const input = parseUiContextInput(raw);
        const stored = { ...input, updated_at: new Date().toISOString() };
        ctx.contexts.set(garden.id, stored);
        return json({ ok: true, context: stored });
      }
      return jsonError(405, "method_not_allowed", "Use GET or PUT.");
    }

    return null;
  } catch (error) {
    if (error instanceof UnderstandingError || error instanceof ContextError) {
      return jsonError(error.code === "invalid" ? 400 : 404, error.code, error.message);
    }
    throw error;
  }
}
