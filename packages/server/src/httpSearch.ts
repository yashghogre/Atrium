import {
  getGarden,
  SEARCH_MAX_LIMIT,
  type SearchInput,
  SearchError,
  searchGarden,
} from "@atrium/core";
import type { DaemonContext } from "./http";
import { decodePart, errorResponse, json, jsonError, storeForGarden } from "./httpShared";

/** Accept repeated params and comma-separated lists for kinds/tags. */
function collectList(url: URL, name: string): string[] | undefined {
  const values: string[] = [];
  for (const raw of url.searchParams.getAll(name)) {
    for (const part of raw.split(",")) {
      values.push(part.trim());
    }
  }
  return values.length > 0 ? values : undefined;
}

function parseLimit(url: URL): number | undefined {
  const raw = url.searchParams.get("limit");
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new SearchError("invalid", `limit must be an integer from 1 to ${SEARCH_MAX_LIMIT}.`);
  }
  return Number(trimmed);
}

function parseSearchQuery(url: URL): SearchInput {
  const query = url.searchParams.get("q") ?? url.searchParams.get("query");
  const input: SearchInput = {};
  if (query !== null) input.query = query;
  const boardId = url.searchParams.get("board_id");
  if (boardId !== null) input.board_id = boardId;
  const kinds = collectList(url, "kinds");
  if (kinds !== undefined) input.kinds = kinds;
  const tags = collectList(url, "tags");
  if (tags !== undefined) input.tags = tags;
  const limit = parseLimit(url);
  if (limit !== undefined) input.limit = limit;
  return input;
}

/** Current-Garden search route: GET /api/gardens/:id/search?q=...&board_id=...&kinds=...&tags=...&limit=... */
export async function handleSearchRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const match = /^\/api\/gardens\/([^/]+)\/search$/.exec(url.pathname);
  if (!match) return null;
  try {
    if (request.method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
    const gardenId = decodePart(match[1] as string);
    const garden = getGarden(gardenId);
    if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
    const store = storeForGarden(ctx, garden);
    if (!store) {
      return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
    }
    const result = searchGarden(store, garden.id, parseSearchQuery(url));
    return json(result);
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
