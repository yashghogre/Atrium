import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { DaemonContext } from "./http";
import { createAtriumMcpServer, type AtriumMcpHandle } from "./mcpServer";

interface HttpMcpSession {
  transport: WebStandardStreamableHTTPServerTransport;
  handle: AtriumMcpHandle;
  sessionId: string | null;
}

const sessionsByContext = new WeakMap<DaemonContext, Map<string, HttpMcpSession>>();

function jsonRpcError(status: number, code: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function selfRuntime(ctx: DaemonContext) {
  return {
    pid: ctx.pid,
    port: ctx.port,
    token: ctx.token,
    startedAt: ctx.startedAt,
  };
}

/**
 * Handle one authenticated loopback HTTP MCP request on the daemon. Sessions are stateful:
 * initialization creates an MCP server + transport keyed by `mcp-session-id`; the same
 * shared factory registers the exact same tools as stdio.
 */
export async function handleMcpRoute(ctx: DaemonContext, request: Request): Promise<Response> {
  let sessions = sessionsByContext.get(ctx);
  if (!sessions) {
    sessions = new Map();
    sessionsByContext.set(ctx, sessions);
  }
  const headerSessionId = request.headers.get("mcp-session-id");
  if (headerSessionId) {
    const existing = sessions.get(headerSessionId);
    if (!existing) return jsonRpcError(404, -32001, "Session not found");
    return existing.transport.handleRequest(request);
  }

  let session: HttpMcpSession | null = null;
  const handle = createAtriumMcpServer({
    connectDaemon: async () => selfRuntime(ctx),
    onClose: () => {
      if (session?.sessionId) sessions?.delete(session.sessionId);
    },
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    enableJsonResponse: true,
    onsessioninitialized: (id) => {
      if (session) {
        session.sessionId = id;
        sessions?.set(id, session);
      }
    },
    onsessionclosed: (id) => {
      sessions?.delete(id);
      if (session?.sessionId === id) session.sessionId = null;
      void handle.notifyPresence("/api/presence/disconnect");
    },
  });
  session = { transport, handle, sessionId: null };
  await handle.server.connect(transport);
  const response = await transport.handleRequest(request);
  if (!session.sessionId) {
    await handle.server.close().catch(() => {});
  }
  return response;
}
