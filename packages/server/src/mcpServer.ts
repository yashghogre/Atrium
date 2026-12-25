import {
  ATRIUM_VERSION,
  type BoardSummary,
  findGardenByDir,
  findGardenDirFor,
  type GardenRecord,
  getGarden,
} from "@atrium/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerCardTools } from "./mcpCards";
import { registerControlTools } from "./mcpControls";
import { registerDiagramTools } from "./mcpDiagrams";
import { registerEdgeTools } from "./mcpEdges";
import { registerGifTools } from "./mcpGifs";
import { registerHistoryTools } from "./mcpHistory";
import { registerIconTools } from "./mcpIcons";
import { registerMediaTools } from "./mcpMedia";
import { registerRenderTools } from "./mcpRender";
import { registerSearchTools } from "./mcpSearch";
import { registerUnderstandingTools } from "./mcpUnderstand";
import { registerValidationTools } from "./mcpValidate";
import { errorResult } from "./mcpTool";
import type { DaemonRuntime } from "./runtime";
import { ToolError, type ToolErrorCode } from "./toolError";

/** Resolve the Garden from the project folder, or from an explicit garden_id. Reads never create one. */
export function resolveGardenForCall(explicitGardenId?: string): GardenRecord {
  if (explicitGardenId) {
    const garden = getGarden(explicitGardenId);
    if (!garden) {
      throw new ToolError(
        "not_found",
        `Garden "${explicitGardenId}" is not registered on this machine.`,
      );
    }
    return garden;
  }
  const dir = findGardenDirFor(process.cwd());
  if (!dir) {
    throw new ToolError(
      "not_found",
      `No Garden found for ${process.cwd()}. Run \`atrium init\` there or pass garden_id.`,
    );
  }
  const garden = findGardenByDir(dir);
  if (!garden) {
    throw new ToolError(
      "not_found",
      `The Garden at ${dir} is not registered. Run \`atrium init\` there.`,
    );
  }
  return garden;
}

function toolErrorCode(code: unknown): ToolErrorCode {
  return code === "invalid" || code === "not_found" || code === "forbidden" || code === "stale_rev"
    ? code
    : "internal";
}

async function apiRequest<T>(
  runtime: DaemonRuntime,
  method: string,
  apiPath: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${runtime.token}`,
    ...extraHeaders,
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`http://127.0.0.1:${runtime.port}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: { code?: string; message?: string } })
    | null;
  if (!response.ok) {
    throw new ToolError(
      toolErrorCode(payload?.error?.code),
      payload?.error?.message ?? `Daemon request failed (${response.status})`,
    );
  }
  if (!payload) throw new ToolError("internal", "Daemon returned an empty response.");
  return payload;
}

function spaceLabel(space: string): string {
  return space.charAt(0).toUpperCase() + space.slice(1);
}

function boardView(board: BoardSummary) {
  return {
    id: board.id,
    space: board.space,
    type: board.type,
    title: board.title,
    status: board.status,
    temporary: board.temporary,
    temp_until: board.temp_until,
    sort_order: board.sort_order,
    rev: board.rev,
    card_count: board.card_count,
    updated_at: board.updated_at,
  };
}
export interface AtriumMcpOptions {
  sessionId?: string;
  /** Ensure the daemon runtime is reachable; called before every daemon request. */
  connectDaemon: () => Promise<DaemonRuntime>;
  /** Stdio sessions hold one WebSocket so the daemon counts them as active. */
  keepalive?: boolean;
  onInitialized?: () => void | Promise<void>;
  onClose?: () => void;
}

export interface AtriumMcpHandle {
  server: McpServer;
  sessionId: string;
  connectDaemon: () => Promise<DaemonRuntime>;
  request: <T>(
    runtime: DaemonRuntime,
    method: string,
    apiPath: string,
    body?: unknown,
    gardenId?: string,
  ) => Promise<T>;
  notifyPresence: (apiPath: string, extra?: Record<string, unknown>) => Promise<void>;
  closeKeepalive: () => void;
}

/** Build one MCP server session with every Atrium tool, shared by stdio and loopback HTTP. */
export function createAtriumMcpServer(options: AtriumMcpOptions): AtriumMcpHandle {
  const server = new McpServer({ name: "atrium", version: ATRIUM_VERSION });
  const sessionId = options.sessionId ?? crypto.randomUUID();
  let keepalive: WebSocket | null = null;

  /** Agent label from ATRIUM_AGENT_LABEL override, then the MCP handshake client name, then "Agent". */
  function agentLabel(): string {
    const override = process.env.ATRIUM_AGENT_LABEL?.trim();
    if (override) return override.slice(0, 120);
    const name = server.server.getClientVersion()?.name?.trim();
    return name ? name.slice(0, 120) : "Agent";
  }

  function presenceMeta() {
    const client = server.server.getClientVersion();
    return {
      session_id: sessionId,
      label: agentLabel(),
      client_name: client?.name?.trim() || null,
      client_version: client?.version?.trim() || null,
    };
  }

  /** Every daemon call from MCP carries the trusted agent actor headers for the change log. */
  function request<T>(
    runtime: DaemonRuntime,
    method: string,
    apiPath: string,
    body?: unknown,
    gardenId?: string,
  ): Promise<T> {
    return apiRequest<T>(runtime, method, apiPath, body, {
      "x-atrium-actor-kind": "agent",
      "x-atrium-actor": encodeURIComponent(agentLabel()),
      ...(gardenId ? { "x-atrium-garden-id": gardenId } : {}),
    });
  }

  /** Presence notifications are best effort and must never block or fail a tool call. */
  async function notifyPresence(
    apiPath: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    try {
      const runtime = await connectDaemon();
      await apiRequest(runtime, "POST", apiPath, { ...presenceMeta(), ...extra });
    } catch {
      // The daemon may still be starting; the next tool call retries.
    }
  }

  /** The Garden association of a tool call is the Garden resolved by its garden_id (or folder). */
  function presenceGardenId(args: Record<string, unknown> | undefined): string | null {
    const gardenId = typeof args?.garden_id === "string" ? args.garden_id : undefined;
    try {
      return resolveGardenForCall(gardenId).id;
    } catch {
      return null;
    }
  }

  /** Ensure the daemon is up; stdio sessions also hold one WebSocket as a live client. */
  async function connectDaemon(): Promise<DaemonRuntime> {
    const runtime = await options.connectDaemon();
    if (options.keepalive) {
      if (
        !keepalive ||
        keepalive.readyState === WebSocket.CLOSED ||
        keepalive.readyState === WebSocket.CLOSING
      ) {
        try {
          const meta = presenceMeta();
          const params = new URLSearchParams({
            token: runtime.token,
            client: "mcp",
            presence_session: meta.session_id,
            presence_label: meta.label,
          });
          if (meta.client_name) params.set("presence_client", meta.client_name);
          if (meta.client_version) params.set("presence_version", meta.client_version);
          const socket = new WebSocket(`ws://127.0.0.1:${runtime.port}/ws?${params.toString()}`);
          socket.addEventListener("error", () => {});
          socket.addEventListener("close", () => {
            if (keepalive === socket) keepalive = null;
          });
          keepalive = socket;
        } catch {
          keepalive = null;
        }
      }
    }
    return runtime;
  }

  // Every registered tool refreshes this session's presence before doing its work.
  type ToolCallback = (args: Record<string, unknown>, extra: unknown) => Promise<unknown>;
  const registerTool = server.registerTool.bind(server) as (
    name: string,
    config: unknown,
    callback: ToolCallback,
  ) => unknown;
  (server as unknown as { registerTool: typeof registerTool }).registerTool = (
    name,
    config,
    callback,
  ) =>
    registerTool(name, config, async (args, extra) => {
      const gardenId = presenceGardenId(args);
      await notifyPresence("/api/presence/activity", {
        ...(gardenId ? { garden_id: gardenId } : {}),
        tool: name,
      });
      return callback(args ?? {}, extra);
    });

  const gardenOutput = z.object({
    id: z.string(),
    name: z.string(),
    path: z.string(),
  });
  const boardOutput = z.object({
    id: z.string(),
    space: z.string(),
    type: z.string(),
    title: z.string(),
    status: z.string(),
    temporary: z.boolean(),
    temp_until: z.string().nullable(),
    sort_order: z.number().int(),
    rev: z.number().int(),
    card_count: z.number().int(),
    updated_at: z.string(),
  });
  const writeOutput = {
    ok: z.boolean(),
    board: boardOutput,
    ids: z.array(z.string()),
    rev: z.number().int(),
    change_rev: z.number().int().nullable().optional(),
    summary: z.string(),
  };

  server.registerTool(
    "list_boards",
    {
      title: "List boards",
      description:
        "List the Garden's Boards across Map, Brain, Work, Inbox and Archive with IDs, Spaces, types, temporary state, order, card counts and updated_at. Uses the Garden for the current project folder unless garden_id is given.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
      },
      outputSchema: {
        garden: gardenOutput,
        boards: z.array(boardOutput),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id }) => {
      try {
        const garden = resolveGardenForCall(garden_id);
        const runtime = await connectDaemon();
        const payload = await request<{ garden: GardenRecord; boards: BoardSummary[] }>(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/boards`,
          undefined,
          garden.id,
        );
        const result = {
          garden: {
            id: payload.garden.id,
            name: payload.garden.name,
            path: payload.garden.path,
          },
          boards: payload.boards.map(boardView),
        };
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "create_board",
    {
      title: "Create board",
      description:
        "Create a typed Board in Brain or Work from a built-in Template (brain, plan, research, decision, tracker, temporary) or a user-saved Template (by name or id) with its copied Cards, Frames and edges. Built-in ids are resolved first. Optionally set its title, order or temporary flag.",
      inputSchema: {
        type: z
          .string()
          .optional()
          .describe(
            "Board type: brain, plan, research or decision. Optional when template is given.",
          ),
        template: z
          .string()
          .optional()
          .describe(
            "Built-in template id: brain, plan, research, decision, tracker or temporary. Or a saved template's id or name; its Cards, Frames, edges, properties and diagram graphs are copied with new ids.",
          ),
        space: z
          .string()
          .optional()
          .describe("Space for the new Board: brain or work. Defaults to the template's Space."),
        title: z.string().optional().describe("Board title. Defaults to the template's title."),
        temporary: z
          .boolean()
          .optional()
          .describe("Mark the Board temporary (archives after 7 days without activity)."),
        order: z
          .number()
          .int()
          .optional()
          .describe("Zero-based position in the Space. Defaults to the end of the list."),
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write to instead of the Garden for the current project folder."),
      },
      outputSchema: writeOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, type, template, space, title, temporary, order }) => {
      try {
        const garden = resolveGardenForCall(garden_id);
        const runtime = await connectDaemon();
        const payload = await request<{ board: BoardSummary; change_rev: number | null }>(
          runtime,
          "POST",
          `/api/gardens/${encodeURIComponent(garden.id)}/boards`,
          { type, template, space, title, temporary, order },
          garden.id,
        );
        const board = boardView(payload.board);
        const result = {
          ok: true,
          board,
          ids: [board.id],
          rev: board.rev,
          change_rev: payload.change_rev ?? null,
          summary: `Created ${board.type} board "${board.title}" in ${spaceLabel(board.space)}.`,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "update_board",
    {
      title: "Update board",
      description:
        "Update a Board: rename, move or reorder between Brain and Work, archive it to Archive, set or clear the Temporary flag, or Keep a temporary Board. expected_rev is required and must match the loaded Board revision; mismatches fail with stale_rev. Uses the Garden for the current project folder unless garden_id is given; a Board in another Garden is not found.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write to instead of the Garden for the current project folder."),
        board_id: z.string().describe("Board id to update."),
        patch: z
          .object({
            title: z.string().optional().describe("New title."),
            space: z.string().optional().describe("Move to brain or work."),
            order: z.number().int().optional().describe("Zero-based position in the target Space."),
            archive: z
              .boolean()
              .optional()
              .describe("true archives the Board to the Archive Space."),
            temporary: z
              .boolean()
              .optional()
              .describe("true sets the Temporary flag; false clears it."),
            keep: z
              .boolean()
              .optional()
              .describe("true clears the Temporary flag and keeps the Board active."),
          })
          .describe("Board changes to apply in one revision."),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe("Required expected Board revision; mismatches fail with stale_rev."),
      },
      outputSchema: writeOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, board_id, patch, expected_rev }) => {
      try {
        if (expected_rev === undefined) {
          throw new ToolError("invalid", "expected_rev is required.");
        }
        const garden = resolveGardenForCall(garden_id);
        const runtime = await connectDaemon();
        const payload = await request<{
          board: BoardSummary;
          summary: string;
          change_rev: number | null;
        }>(
          runtime,
          "PATCH",
          `/api/boards/${encodeURIComponent(board_id)}`,
          {
            ...patch,
            expected_rev,
          },
          garden.id,
        );
        const board = boardView(payload.board);
        const result = {
          ok: true,
          board,
          ids: [board.id],
          rev: board.rev,
          change_rev: payload.change_rev ?? null,
          summary: payload.summary,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  const cardToolDeps = {
    resolveGarden: resolveGardenForCall,
    connectDaemon,
    request,
  };
  registerCardTools(server, cardToolDeps);
  registerMediaTools(server, cardToolDeps);
  registerEdgeTools(server, cardToolDeps);
  registerGifTools(server, cardToolDeps);
  registerSearchTools(server, cardToolDeps);
  registerHistoryTools(server, cardToolDeps);
  registerUnderstandingTools(server, cardToolDeps);
  registerDiagramTools(server, cardToolDeps);
  registerControlTools(server, cardToolDeps);
  registerRenderTools(server, cardToolDeps);
  registerIconTools(server, cardToolDeps);
  registerValidationTools(server, cardToolDeps);

  server.server.onclose = () => {
    keepalive?.close();
    keepalive = null;
    options.onClose?.();
  };
  server.server.oninitialized = () => {
    void options.onInitialized?.();
    void notifyPresence("/api/presence/connect");
  };

  return {
    server,
    sessionId,
    connectDaemon,
    request,
    notifyPresence,
    closeKeepalive: () => {
      keepalive?.close();
      keepalive = null;
    },
  };
}
