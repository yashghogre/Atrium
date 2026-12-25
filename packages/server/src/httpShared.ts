import { existsSync } from "node:fs";
import {
  boardExists,
  type GardenRecord,
  type GardenStore,
  getCard,
  getGarden,
  listGardens,
  openGardenStore,
} from "@atrium/core";
import type { DaemonContext } from "./http";

/** Structured 400 error for malformed request syntax such as bad percent-encoding. */
export class HttpRequestError extends Error {
  readonly code = "invalid" as const;

  constructor(message: string) {
    super(message);
    this.name = "HttpRequestError";
  }
}

/** Structured 404 error for an unknown or missing scoped Garden. */
export class GardenScopeError extends Error {
  readonly code = "not_found" as const;

  constructor(message: string) {
    super(message);
    this.name = "GardenScopeError";
  }
}

export interface ScopedGarden {
  garden: GardenRecord;
  store: GardenStore;
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

const ERROR_STATUS: Record<string, number> = {
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  stale_rev: 409,
};

export function statusForErrorCode(code: string): number | null {
  return ERROR_STATUS[code] ?? null;
}

/** Decode one URL path segment and fail with a structured 400 instead of a raw URIError. */
export function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpRequestError("Malformed URL path encoding.");
  }
}

/** Map a structured domain error (code invalid/forbidden/not_found/stale_rev) to HTTP. */
export function errorResponse(error: unknown): Response | null {
  if (!(error instanceof Error)) return null;
  const code = (error as Error & { code?: unknown }).code;
  if (typeof code !== "string") return null;
  const status = statusForErrorCode(code);
  if (status === null) return null;
  return jsonError(status, code, error.message);
}

export function storeForGarden(ctx: DaemonContext, garden: GardenRecord): GardenStore | null {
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

/**
 * Optional Garden scope carried by trusted MCP requests as `x-atrium-garden-id`.
 * Returns null when unscoped (browser UI), throws not_found when the scoped Garden
 * or its database is missing.
 */
export function scopedGarden(ctx: DaemonContext, request: Request): ScopedGarden | null {
  const id = request.headers.get("x-atrium-garden-id")?.trim();
  if (!id) return null;
  const garden = getGarden(id);
  if (!garden) throw new GardenScopeError(`Garden ${id} is not registered.`);
  const store = storeForGarden(ctx, garden);
  if (!store) throw new GardenScopeError(`Garden database is missing at ${garden.db_path}.`);
  return { garden, store };
}

export function findStoreForBoard(
  ctx: DaemonContext,
  boardId: string,
  scope?: ScopedGarden | null,
): GardenStore | null {
  if (scope) return boardExists(scope.store.database, boardId) ? scope.store : null;
  for (const store of registeredStores(ctx)) {
    if (boardExists(store.database, boardId)) return store;
  }
  return null;
}

export function findGardenForBoard(
  ctx: DaemonContext,
  boardId: string,
  scope?: ScopedGarden | null,
): { store: GardenStore; garden: GardenRecord } | null {
  if (scope) {
    return boardExists(scope.store.database, boardId)
      ? { store: scope.store, garden: scope.garden }
      : null;
  }
  for (const garden of listGardens()) {
    const store = storeForGarden(ctx, garden);
    if (store && boardExists(store.database, boardId)) return { store, garden };
  }
  return null;
}

export function findStoreForCard(
  ctx: DaemonContext,
  cardId: string,
  scope?: ScopedGarden | null,
): GardenStore | null {
  if (scope) return getCard(scope.store.database, cardId) ? scope.store : null;
  for (const store of registeredStores(ctx)) {
    if (getCard(store.database, cardId)) return store;
  }
  return null;
}

export function findGardenForCard(
  ctx: DaemonContext,
  cardId: string,
  scope?: ScopedGarden | null,
): { store: GardenStore; garden: GardenRecord } | null {
  if (scope) {
    return getCard(scope.store.database, cardId)
      ? { store: scope.store, garden: scope.garden }
      : null;
  }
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
    throw new HttpRequestError("Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpRequestError("Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}
