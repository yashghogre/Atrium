import { broadcastPresence } from "./events";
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

async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}

function presenceInput(body: Record<string, unknown>): {
  sessionId: string;
  label: string | null | undefined;
  clientName: string | null | undefined;
  clientVersion: string | null | undefined;
  gardenId: string | undefined;
  tool: string | undefined;
} | null {
  const sessionId = stringField(body, "session_id")?.trim();
  if (!sessionId) return null;
  return {
    sessionId: sessionId.slice(0, 200),
    label: stringField(body, "label"),
    clientName: stringField(body, "client_name"),
    clientVersion: stringField(body, "client_version"),
    gardenId: stringField(body, "garden_id"),
    tool: stringField(body, "tool"),
  };
}

/** Authenticated presence read and session lifecycle endpoints used by MCP sessions. */
export async function handlePresenceRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;

  if (pathname === "/api/presence") {
    if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
    return json(ctx.presence.snapshot());
  }

  if (
    pathname === "/api/presence/connect" ||
    pathname === "/api/presence/activity" ||
    pathname === "/api/presence/disconnect"
  ) {
    if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
    const body = await readObject(request);
    if (!body) return jsonError(400, "invalid", "Request body must be a JSON object.");
    const input = presenceInput(body);
    if (!input) return jsonError(400, "invalid", "session_id is required.");

    if (pathname === "/api/presence/connect") {
      ctx.presence.connect({
        session_id: input.sessionId,
        label: input.label,
        client_name: input.clientName,
        client_version: input.clientVersion,
        garden_id: input.gardenId,
      });
      broadcastPresence(ctx);
      return json({ ok: true, ...ctx.presence.snapshot() });
    }
    if (pathname === "/api/presence/activity") {
      ctx.presence.activity({
        session_id: input.sessionId,
        label: input.label,
        client_name: input.clientName,
        client_version: input.clientVersion,
        garden_id: input.gardenId,
        tool: input.tool,
      });
      broadcastPresence(ctx);
      return json({ ok: true, ...ctx.presence.snapshot() });
    }
    const removed = ctx.presence.disconnect(input.sessionId);
    if (removed) broadcastPresence(ctx);
    return json({ ok: true, ...ctx.presence.snapshot() });
  }

  return null;
}
