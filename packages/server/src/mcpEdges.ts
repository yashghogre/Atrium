import type { EdgeDto, GardenRecord } from "@atrium/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DaemonRuntime } from "./runtime";
import { ToolError, type ToolErrorCode } from "./toolError";

export interface EdgeToolDeps {
  resolveGarden: (gardenId?: string) => GardenRecord;
  connectDaemon: () => Promise<DaemonRuntime>;
  request: <T>(runtime: DaemonRuntime, method: string, path: string, body?: unknown) => Promise<T>;
}

interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

async function runTool(action: () => Promise<unknown>): Promise<ToolResult> {
  try {
    const result = await action();
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result as Record<string, unknown>,
    };
  } catch (error) {
    const code: ToolErrorCode = error instanceof ToolError ? error.code : "internal";
    const message = error instanceof Error ? error.message : String(error);
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }],
    };
  }
}

/** Register Card edge read/write tools. Validation lives in the daemon's edge routes. */
export function registerEdgeTools(server: McpServer, deps: EdgeToolDeps): void {
  server.registerTool(
    "create_edges",
    {
      title: "Create edges",
      description:
        "Create labelled edges between existing Cards on the same Board. Each edge takes { from_id, to_id, label?, style?: { line?: 'solid' | 'dashed', arrow?: 'forward' | 'back' | 'both' | 'none' } }. Self-edges, missing Cards and cross-Board endpoints are rejected with structured errors.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        board_id: z.string().describe("Board id that owns the edges and both endpoint Cards."),
        edges: z
          .unknown()
          .describe(
            "Array of edges to create: { from_id, to_id, label?, style?: { line?: 'solid' | 'dashed', arrow?: 'forward' | 'back' | 'both' | 'none' } }.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, board_id, edges }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ edges: EdgeDto[]; change_rev: number }>(
          runtime,
          "POST",
          `/api/boards/${encodeURIComponent(board_id)}/edges`,
          { edges },
        );
        return {
          ok: true,
          ids: payload.edges.map((edge) => edge.id),
          edges: payload.edges,
          rev: payload.change_rev,
          change_rev: payload.change_rev,
        };
      }),
  );

  server.registerTool(
    "delete_edges",
    {
      title: "Delete edges",
      description:
        "Delete one or more edges by id at their expected revisions. Call with dry_run: true first: it validates targets and revisions, changes nothing, and returns a summary plus a single-use confirmation_token. Call again with the same edges and that confirmation_token to delete; revisions are checked again (stale_rev if anything changed since the dry run). Tokens are bound to the Garden, actor, operation and target ids/revisions and expire quickly; missing, invalid, expired or reused tokens fail with a structured error and nothing changes. Each entry takes { id, expected_rev } where expected_rev is required and must match the edge's loaded revision.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        edges: z
          .unknown()
          .describe("Array of edges to delete: { id, expected_rev } with expected_rev required."),
        dry_run: z
          .boolean()
          .optional()
          .describe(
            "true validates and returns a summary plus confirmation_token without deleting.",
          ),
        confirmation_token: z
          .string()
          .optional()
          .describe("Token from a dry_run call with the same edges; required for the real delete."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, edges, dry_run, confirmation_token }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          ok: boolean;
          dry_run?: boolean;
          ids?: string[];
          rev?: number;
          change_rev?: number;
          summary?: string;
          [key: string]: unknown;
        }>(runtime, "POST", `/api/gardens/${encodeURIComponent(garden.id)}/deletions`, {
          operation: "delete_edges",
          edges,
          ...(dry_run !== undefined ? { dry_run } : {}),
          ...(confirmation_token !== undefined ? { confirmation_token } : {}),
        });
        if (payload.dry_run) return payload;
        return {
          ok: true,
          ids: payload.ids ?? [],
          rev: payload.change_rev,
          change_rev: payload.change_rev,
          summary: payload.summary ?? "",
        };
      }),
  );
}
