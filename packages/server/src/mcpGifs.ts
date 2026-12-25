import type { AssetMetaDto } from "@atrium/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CardToolDeps } from "./mcpCards";
import { ToolError, type ToolErrorCode } from "./toolError";

interface GifSearchResult {
  id: string;
  title: string;
  previewUrl: string;
  url: string;
  width: number | null;
  height: number | null;
  assetId: string | null;
}

interface GifSearchResponse {
  provider: string;
  query: string;
  results: GifSearchResult[];
}

interface GifCacheResponse {
  asset: AssetMetaDto;
  deduped: boolean;
}

function errorResult(error: unknown): {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
} {
  const code: ToolErrorCode = error instanceof ToolError ? error.code : "internal";
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }],
  };
}

/** Register online GIF search and cache tools backed by the daemon's provider settings. */
export function registerGifTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "search_gifs",
    {
      title: "Search GIFs",
      description:
        "Search the online GIF provider (Giphy) using the user's locally stored provider key in Settings. Returns provider id, title, preview URL, GIF URL, dimensions and `assetId` when identical bytes are already cached in the Garden's Assets. Uses the Garden for the current project folder unless garden_id is given. Reports a structured invalid error when no provider key is configured and not_found when the provider fails.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        query: z.string().describe("What to search for."),
        limit: z
          .number()
          .int()
          .optional()
          .describe("Maximum number of results (1 to 50; default 12)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, query, limit }) => {
      try {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const params = new URLSearchParams({ query });
        if (limit !== undefined) params.set("limit", String(limit));
        const payload = await deps.request<GifSearchResponse>(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/gifs/search?${params.toString()}`,
        );
        return {
          content: [{ type: "text", text: JSON.stringify(payload) }],
          structuredContent: payload as unknown as Record<string, unknown>,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "cache_gif",
    {
      title: "Cache GIF",
      description:
        "Download one online GIF once into the Garden's content-addressed Assets and return its `assetId` (deduped by SHA-256 and by provider id or URL). Pass `source` as a Giphy GIF id, a direct http(s) GIF URL, or { providerId?, url? }. Rejects non-GIF downloads and reports structured invalid/not_found errors for bad input or provider failures. Uses the Garden for the current project folder unless garden_id is given.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        source: z
          .union([
            z.string(),
            z.object({
              providerId: z.string().optional(),
              id: z.string().optional(),
              url: z.string().optional(),
            }),
          ])
          .describe("Giphy GIF id, direct http(s) GIF URL, or { providerId?, url? }."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    async ({ garden_id, source }) => {
      try {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<GifCacheResponse>(
          runtime,
          "POST",
          `/api/gardens/${encodeURIComponent(garden.id)}/gifs/cache`,
          { source },
        );
        const result = {
          ok: true,
          assetId: payload.asset.id,
          deduped: payload.deduped,
          asset: payload.asset,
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
