import { timingSafeEqual } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import {
  BoardError,
  type ChangeEventData,
  createBoard,
  type GardenRecord,
  type GardenStore,
  getBoard,
  getGarden,
  listBoards,
  listBuiltinTemplates,
  listGardens,
  openGardenStore,
  ReadOnlyError,
  updateBoard,
} from "@atrium/core";
import type { Server, ServerWebSocket } from "bun";
import type { ConfirmationStore } from "./confirmations";
import type { StoredUiContext } from "./context";
import { actorFromRequest, broadcastChange, broadcastPresence, originFromRequest } from "./events";
import { handleAssetRoute } from "./httpAssets";
import { handleCardRoute } from "./httpCards";
import { handleChangeRoute } from "./httpChanges";
import { handleControlRoute } from "./httpControls";
import { handleDiagramRoute } from "./httpDiagrams";
import { handleEdgeRoute } from "./httpEdges";
import { handleExportRoute } from "./httpExports";
import { handleGifRoute } from "./httpGifs";
import { handleIconRoute } from "./httpIcons";
import { handlePresenceRoute } from "./httpPresence";
import { handleSearchRoute } from "./httpSearch";
import { handleTemplateRoute } from "./httpTemplates";
import { handleUnderstandRoute } from "./httpUnderstand";
import { handleValidateRoute } from "./httpValidate";
import type { PresenceRegistry } from "./presence";

export interface WsPresence {
  sessionId: string;
  label: string;
  clientName: string | null;
  clientVersion: string | null;
}

export interface WsData {
  client: string;
  presence?: WsPresence;
}

export interface DaemonContext {
  token: string;
  pid: number;
  startedAt: number;
  lastActivity: number;
  webDist: string | null;
  stores: Map<string, GardenStore>;
  confirmations: ConfirmationStore;
  wsClients: Set<ServerWebSocket<WsData>>;
  presence: PresenceRegistry;
  /** Daemon-memory live UI context per Garden id; never persisted. */
  contexts: Map<string, StoredUiContext>;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

export function resolveWebDist(): string | null {
  const candidates = [
    process.env.ATRIUM_WEB_DIST,
    path.resolve(import.meta.dir, "../../../apps/web/dist"),
    path.resolve(path.dirname(process.execPath), "web"),
    path.resolve(process.cwd(), "apps/web/dist"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(path.join(candidate, "index.html"))) return path.resolve(candidate);
  }
  return null;
}

function tokensEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function getStore(ctx: DaemonContext, garden: GardenRecord): GardenStore | null {
  if (!existsSync(garden.db_path)) return null;
  const key = `${garden.id}:${garden.db_path}`;
  let store = ctx.stores.get(key);
  if (!store) {
    store = openGardenStore(garden.db_path);
    ctx.stores.set(key, store);
  }
  return store;
}

function serveStatic(ctx: DaemonContext, request: Request, pathname: string): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  if (!ctx.webDist) {
    return new Response(
      "Atrium Web UI is not built. Run `bun run build:web` or set ATRIUM_WEB_DIST.",
      { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } },
    );
  }
  const dist = ctx.webDist;
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  const target = path.resolve(dist, `.${rel}`);
  if (target !== dist && !target.startsWith(dist + path.sep)) {
    return new Response("Forbidden", { status: 403 });
  }
  let file = target;
  if (!existsSync(file) || statSync(file).isDirectory()) {
    // SPA fallback: extension-less paths load the app shell.
    if (path.extname(rel) !== "") return new Response("Not Found", { status: 404 });
    file = path.join(dist, "index.html");
  }
  const ext = path.extname(file).toLowerCase();
  const headers: Record<string, string> = {
    "content-type": CONTENT_TYPES[ext] ?? "application/octet-stream",
    "cache-control": "no-cache",
  };
  if (request.method === "HEAD") return new Response(null, { headers });
  return new Response(Bun.file(file), { headers });
}

function boardError(error: BoardError): Response {
  const status =
    error.code === "invalid"
      ? 400
      : error.code === "forbidden"
        ? 403
        : error.code === "not_found"
          ? 404
          : 409;
  return jsonError(status, error.code, error.message);
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new BoardError("invalid", "Request body must be valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BoardError("invalid", "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

async function handleApi(ctx: DaemonContext, request: Request, url: URL): Promise<Response> {
  const method = request.method;
  const pathname = url.pathname;
  if (pathname === "/api/health") {
    if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
    return json({ ok: true, pid: ctx.pid, startedAt: ctx.startedAt, version: "0.1.0" });
  }
  if (pathname === "/api/gardens") {
    if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
    return json({ gardens: listGardens() });
  }
  if (pathname === "/api/templates") {
    if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
    return json({ templates: listBuiltinTemplates() });
  }
  const boardsMatch = /^\/api\/gardens\/([^/]+)\/boards$/.exec(pathname);
  if (boardsMatch) {
    const gardenId = decodeURIComponent(boardsMatch[1] as string);
    const garden = getGarden(gardenId);
    if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
    const store = getStore(ctx, garden);
    if (!store) {
      return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
    }
    if (method === "GET") {
      const events: ChangeEventData[] = [];
      const boards = listBoards(store, garden.id, events);
      for (const data of events) {
        broadcastChange(ctx, garden.id, originFromRequest(request), data);
      }
      return json({ garden, boards });
    }
    if (method === "POST") {
      try {
        const body = await readJsonObject(request);
        const events: ChangeEventData[] = [];
        const result = createBoard(store, garden.id, body, actorFromRequest(request), events);
        const origin = originFromRequest(request);
        for (const data of events) broadcastChange(ctx, garden.id, origin, data);
        broadcastChange(ctx, garden.id, origin, result.event);
        return json(
          {
            board: result.detail.board,
            cards: result.detail.cards,
            edges: result.detail.edges,
            camera: result.detail.camera,
            change_rev: result.change.rev,
          },
          201,
        );
      } catch (error) {
        if (error instanceof BoardError) return boardError(error);
        throw error;
      }
    }
    return jsonError(405, "method_not_allowed", "Use GET or POST.");
  }
  const boardMatch = /^\/api\/boards\/([^/]+)$/.exec(pathname);
  if (boardMatch) {
    const boardId = decodeURIComponent(boardMatch[1] as string);
    if (method === "GET") {
      for (const garden of listGardens()) {
        const store = getStore(ctx, garden);
        if (!store) continue;
        const events: ChangeEventData[] = [];
        const detail = getBoard(store, garden.id, boardId, { events });
        const origin = originFromRequest(request);
        for (const data of events) broadcastChange(ctx, garden.id, origin, data);
        if (detail) {
          return json({
            garden,
            board: detail.board,
            cards: detail.cards,
            edges: detail.edges,
            camera: detail.camera,
          });
        }
      }
      return jsonError(404, "not_found", `Board ${boardId} was not found.`);
    }
    if (method === "PATCH") {
      let body: Record<string, unknown>;
      try {
        body = await readJsonObject(request);
      } catch (error) {
        if (error instanceof BoardError) return boardError(error);
        throw error;
      }
      const actor = actorFromRequest(request);
      const origin = originFromRequest(request);
      for (const garden of listGardens()) {
        const store = getStore(ctx, garden);
        if (!store) continue;
        const events: ChangeEventData[] = [];
        try {
          const result = updateBoard(store, garden.id, boardId, body, actor, events);
          for (const data of events) broadcastChange(ctx, garden.id, origin, data);
          if (result.event) broadcastChange(ctx, garden.id, origin, result.event);
          return json({
            board: result.board,
            summary: result.summary,
            change_rev: result.change?.rev ?? null,
          });
        } catch (error) {
          for (const data of events) broadcastChange(ctx, garden.id, origin, data);
          if (error instanceof BoardError && error.code === "not_found") continue;
          if (error instanceof BoardError) return boardError(error);
          throw error;
        }
      }
      return jsonError(404, "not_found", `Board ${boardId} was not found.`);
    }
    return jsonError(405, "method_not_allowed", "Use GET or PATCH.");
  }
  const presenceResponse = await handlePresenceRoute(ctx, request, url);
  if (presenceResponse) return presenceResponse;
  const searchResponse = await handleSearchRoute(ctx, request, url);
  if (searchResponse) return searchResponse;
  const changeResponse = await handleChangeRoute(ctx, request, url);
  if (changeResponse) return changeResponse;
  const cardResponse = await handleCardRoute(ctx, request, url);
  if (cardResponse) return cardResponse;
  const assetResponse = await handleAssetRoute(ctx, request, url);
  if (assetResponse) return assetResponse;
  const edgeResponse = await handleEdgeRoute(ctx, request, url);
  if (edgeResponse) return edgeResponse;
  const diagramResponse = await handleDiagramRoute(ctx, request, url);
  if (diagramResponse) return diagramResponse;
  const iconResponse = await handleIconRoute(ctx, request, url);
  if (iconResponse) return iconResponse;
  const gifResponse = await handleGifRoute(ctx, request, url);
  if (gifResponse) return gifResponse;
  const templateResponse = await handleTemplateRoute(ctx, request, url);
  if (templateResponse) return templateResponse;
  const understandResponse = await handleUnderstandRoute(ctx, request, url);
  if (understandResponse) return understandResponse;
  const validateResponse = await handleValidateRoute(ctx, request, url);
  if (validateResponse) return validateResponse;
  const exportResponse = await handleExportRoute(ctx, request, url);
  if (exportResponse) return exportResponse;
  const controlResponse = await handleControlRoute(ctx, request, url);
  if (controlResponse) return controlResponse;
  return jsonError(404, "not_found", `Unknown API route: ${pathname}`);
}

export function createHandler(ctx: DaemonContext) {
  return {
    async fetch(request: Request, server: Server<WsData>): Promise<Response | undefined> {
      const url = new URL(request.url);

      if (url.pathname === "/ws") {
        const token = url.searchParams.get("token") ?? "";
        if (!token || !tokensEqual(token, ctx.token)) {
          return jsonError(401, "unauthorized", "A valid token is required.");
        }
        const client = url.searchParams.get("client") ?? "web";
        const sessionId = url.searchParams.get("presence_session")?.trim();
        const presence: WsPresence | undefined = sessionId
          ? {
              sessionId: sessionId.slice(0, 200),
              label: url.searchParams.get("presence_label") ?? "Agent",
              clientName: url.searchParams.get("presence_client"),
              clientVersion: url.searchParams.get("presence_version"),
            }
          : undefined;
        if (server.upgrade(request, { data: { client, presence } })) return undefined;
        return jsonError(400, "bad_request", "WebSocket upgrade required.");
      }

      if (url.pathname.startsWith("/api/")) {
        const token = bearerToken(request);
        if (!token || !tokensEqual(token, ctx.token)) {
          return jsonError(401, "unauthorized", "A valid token is required.");
        }
        ctx.lastActivity = Date.now();
        try {
          return await handleApi(ctx, request, url);
        } catch (error) {
          if (error instanceof ReadOnlyError) {
            return jsonError(403, "forbidden", error.message);
          }
          console.error("[atrium daemon] request failed:", error);
          return jsonError(500, "internal", "Internal daemon error.");
        }
      }

      return serveStatic(ctx, request, url.pathname);
    },
    websocket: {
      open(ws: ServerWebSocket<WsData>) {
        ctx.wsClients.add(ws);
        ctx.lastActivity = Date.now();
        if (ws.data.presence) {
          const presence = ws.data.presence;
          ctx.presence.attach(ws, {
            session_id: presence.sessionId,
            label: presence.label,
            client_name: presence.clientName,
            client_version: presence.clientVersion,
          });
        }
        ws.send(JSON.stringify({ type: "hello", client: ws.data.client }));
        if (ws.data.presence) broadcastPresence(ctx);
        else ws.send(JSON.stringify({ type: "presence", ...ctx.presence.snapshot() }));
      },
      message(ws: ServerWebSocket<WsData>, message: string | Buffer) {
        ctx.lastActivity = Date.now();
        if (String(message) === "ping") ws.send(JSON.stringify({ type: "pong" }));
      },
      close(ws: ServerWebSocket<WsData>) {
        ctx.wsClients.delete(ws);
        ctx.lastActivity = Date.now();
        if (ctx.presence.detach(ws)) broadcastPresence(ctx);
      },
    },
  };
}
