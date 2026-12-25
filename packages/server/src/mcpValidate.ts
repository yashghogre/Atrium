import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CardToolDeps } from "./mcpCards";
import { ToolError, type ToolErrorCode } from "./toolError";

interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function errorResult(error: unknown): ToolResult {
  const code: ToolErrorCode = error instanceof ToolError ? error.code : "internal";
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }],
  };
}

/** Register `validate_board`: deterministic, read-only Board checks through the daemon. */
export function registerValidationTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "validate_board",
    {
      title: "Validate board",
      description:
        "Run deterministic read-only checks on one Board: broken Card edges and diagram edges, missing or unknown diagram icons and shapes, dangling source paths, stale or invalid verified commits, and overlapping sibling diagram nodes (layout warnings). Returns a stable sorted findings list plus ok and summary counts. Never changes data or auto-fixes anything; works in read-only Gardens. Uses the Garden for the current project folder unless garden_id is given.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to validate instead of the Garden for the current project folder."),
        board_id: z.string().describe("Board id to validate."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, board_id }) => {
      try {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<Record<string, unknown>>(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/boards/${encodeURIComponent(board_id)}/validate`,
        );
        return {
          content: [{ type: "text", text: JSON.stringify(payload) }],
          structuredContent: payload,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
