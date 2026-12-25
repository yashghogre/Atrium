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

interface IconResultView {
  name: string;
  label: string;
  source: string;
  body: string;
  viewBox: string;
  id?: string;
  svg?: string;
}

interface IconSearchResponse {
  query: string;
  icons: IconResultView[];
}

/** Register `search_icons`: search the offline curated catalog plus the Garden's custom SVG icons. */
export function registerIconTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "search_icons",
    {
      title: "Search icons",
      description:
        'Search diagram icons by name, label or keyword. Matches the curated offline Iconify-style catalog (for example "logos:postgres", "logos:docker", "logos:aws") and the custom SVG icons uploaded to the current Garden (names like "custom:<id>"). Returns each icon name, human label, source ("iconify" or "custom"), SVG body/viewBox for rendering, and the full sanitized SVG for custom icons. Icons work offline; no network call is made. Use the returned name in add_diagram_nodes/update_diagram_nodes for kind "icon".',
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to search instead of the Garden for the current project folder."),
        query: z
          .string()
          .describe('Words to search for, such as "postgres", "cloud" or an icon name.'),
        limit: z
          .number()
          .int()
          .optional()
          .describe("Maximum number of icons (1 to 100; default 40)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, query, limit }) => {
      try {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const params = new URLSearchParams({ q: query });
        if (limit !== undefined) params.set("limit", String(limit));
        const payload = await deps.request<IconSearchResponse>(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/icons?${params.toString()}`,
        );
        const result = {
          ok: true,
          query: payload.query,
          icons: payload.icons,
          results: payload.icons,
          count: payload.icons.length,
        };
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
