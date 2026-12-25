import {
  type BoardSummary,
  findGardenByDir,
  findGardenDirFor,
  type GardenRecord,
  getGarden,
} from "@atrium/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { registerCardTools } from "./mcpCards";
import { type DaemonRuntime, ensureDaemon, type SpawnSpec } from "./runtime";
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

async function apiGet<T>(runtime: DaemonRuntime, apiPath: string): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${runtime.port}${apiPath}`, {
    headers: { authorization: `Bearer ${runtime.token}` },
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { error?: { message?: string } })
    | null;
  if (!response.ok) {
    throw new ToolError(
      "internal",
      body?.error?.message ?? `Daemon request failed (${response.status})`,
    );
  }
  if (!body) throw new ToolError("internal", "Daemon returned an empty response.");
  return body;
}

/** Send a mutating or read request and map daemon structured errors to tool errors. */
async function apiRequest<T>(
  runtime: DaemonRuntime,
  method: string,
  apiPath: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${runtime.token}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`http://127.0.0.1:${runtime.port}${apiPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    const known: ToolErrorCode[] = ["not_found", "invalid", "forbidden", "stale_rev", "internal"];
    const code: ToolErrorCode =
      error?.code && (known as string[]).includes(error.code)
        ? (error.code as ToolErrorCode)
        : "internal";
    throw new ToolError(code, error?.message ?? `Daemon request failed (${response.status})`);
  }
  if (payload === null) throw new ToolError("internal", "Daemon returned an empty response.");
  return payload as T;
}

export async function runMcpServer(options: { spawnSpec: SpawnSpec }): Promise<void> {
  const server = new McpServer({ name: "atrium", version: "0.1.0" });
  let keepalive: WebSocket | null = null;

  /** Ensure the daemon is up and hold one WebSocket so it counts this MCP session as active. */
  async function connectDaemon(): Promise<DaemonRuntime> {
    const runtime = await ensureDaemon(options.spawnSpec);
    if (
      !keepalive ||
      keepalive.readyState === WebSocket.CLOSED ||
      keepalive.readyState === WebSocket.CLOSING
    ) {
      try {
        const socket = new WebSocket(
          `ws://127.0.0.1:${runtime.port}/ws?token=${encodeURIComponent(runtime.token)}&client=mcp`,
        );
        socket.addEventListener("error", () => {});
        socket.addEventListener("close", () => {
          if (keepalive === socket) keepalive = null;
        });
        keepalive = socket;
      } catch {
        keepalive = null;
      }
    }
    return runtime;
  }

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
    card_count: z.number().int(),
  });

  server.registerTool(
    "list_boards",
    {
      title: "List boards",
      description:
        "List the Garden's Boards (Map and Inbox) with IDs, Spaces, types and card counts. Uses the Garden for the current project folder unless garden_id is given.",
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
        const payload = await apiGet<{ garden: GardenRecord; boards: BoardSummary[] }>(
          runtime,
          `/api/gardens/${encodeURIComponent(garden.id)}/boards`,
        );
        const result = {
          garden: {
            id: payload.garden.id,
            name: payload.garden.name,
            path: payload.garden.path,
          },
          boards: payload.boards.map((board) => ({
            id: board.id,
            space: board.space,
            type: board.type,
            title: board.title,
            card_count: board.card_count,
          })),
        };
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch (error) {
        const code: ToolErrorCode = error instanceof ToolError ? error.code : "internal";
        const message = error instanceof Error ? error.message : String(error);
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }],
        };
      }
    },
  );

  registerCardTools(server, {
    resolveGarden: resolveGardenForCall,
    connectDaemon,
    request: apiRequest,
  });

  const transport = new StdioServerTransport();
  const exitCleanly = () => {
    keepalive?.close();
    keepalive = null;
    process.exit(0);
  };
  server.server.onclose = exitCleanly;
  process.stdin.on("end", exitCleanly);
  process.once("SIGTERM", exitCleanly);
  process.once("SIGINT", exitCleanly);
  await server.connect(transport);

  try {
    await connectDaemon();
  } catch (error) {
    // Tool calls retry; keep the stdio server alive even if the daemon is slow to start.
    console.error(
      `[atrium mcp] daemon not ready yet: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
