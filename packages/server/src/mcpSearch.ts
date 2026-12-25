import type { SearchResponse } from "@atrium/core";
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

/** Register `search`: compact full-text search scoped to one Garden. */
export function registerSearchTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "search",
    {
      title: "Search Garden",
      description:
        "Full-text search inside one Garden across Boards (titles) and Cards (text, filename, status, tags). Returns compact results with ids, kinds, status, tags and snippets — never full Card bodies. Uses the Garden for the current project folder unless garden_id is given. Filter with board_id, kinds (board, card, or Card kinds), tags (a Card must carry every listed tag) and limit (1-100, default 20).",
      inputSchema: {
        query: z.string().describe("Words to search for. Each word matches as a prefix."),
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to search instead of the Garden for the current project folder."),
        board_id: z.string().optional().describe("Only return results on this Board."),
        kinds: z
          .array(z.string())
          .optional()
          .describe(
            "Result kinds to include: board, card, or Card kinds such as note, sticky, source, diagram. Defaults to Boards and Cards.",
          ),
        tags: z
          .array(z.string())
          .optional()
          .describe("Only return Cards that carry every listed tag."),
        limit: z
          .number()
          .optional()
          .describe("Maximum results to return, 1 to 100. Defaults to 20."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, garden_id, board_id, kinds, tags, limit }) => {
      try {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const params = new URLSearchParams();
        params.set("q", query);
        if (board_id !== undefined) params.set("board_id", board_id);
        for (const kind of kinds ?? []) params.append("kinds", kind);
        for (const tag of tags ?? []) params.append("tags", tag);
        if (limit !== undefined) params.set("limit", String(limit));
        const result = await deps.request<SearchResponse>(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/search?${params.toString()}`,
        );
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
