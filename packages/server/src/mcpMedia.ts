import { type AssetMetaDto, isAssetId } from "@atrium/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CardToolDeps } from "./mcpCards";
import type { DaemonRuntime } from "./runtime";
import { ToolError, type ToolErrorCode } from "./toolError";

function mediaClass(meta: AssetMetaDto): "gif" | "image" | "audio" | "video" | "pdf" | "file" {
  if (meta.mime === "image/gif") return "gif";
  if (meta.mime.startsWith("image/")) return "image";
  if (meta.mime.startsWith("audio/")) return "audio";
  if (meta.mime.startsWith("video/")) return "video";
  if (meta.mime === "application/pdf") return "pdf";
  return "file";
}

type MediaContentBlock =
  { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

async function fetchAssetBytes(
  runtime: DaemonRuntime,
  gardenId: string,
  assetId: string,
): Promise<Uint8Array> {
  const response = await fetch(
    `http://127.0.0.1:${runtime.port}/api/gardens/${encodeURIComponent(gardenId)}/assets/${assetId}`,
    {
      headers: { authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    const code: ToolErrorCode =
      payload?.error?.code === "invalid" || payload?.error?.code === "not_found"
        ? payload.error.code
        : "internal";
    throw new ToolError(
      code,
      payload?.error?.message ?? `Daemon request failed (${response.status})`,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** Register `get_media`: Asset metadata plus an image block for image and GIF Assets. */
export function registerMediaTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "get_media",
    {
      title: "Get media Asset",
      description:
        "Read one media Asset by its SHA-256 id: metadata (mime, size, width, height, duration_ms, filename, media_class) plus an image content block for image and GIF Assets. Audio Assets (voice notes) return metadata with duration_ms and media_class audio; v0.1.0 does not transcribe audio, so transcript is always null. Video, PDF and other files return metadata only.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        asset_id: z
          .string()
          .describe(
            "Asset id: the SHA-256 hex digest stored on media Cards and returned by create_nodes.",
          ),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, asset_id }) => {
      try {
        const garden = deps.resolveGarden(garden_id);
        if (!isAssetId(asset_id)) {
          throw new ToolError(
            "invalid",
            "asset_id must be a 64-character lowercase SHA-256 hex string.",
          );
        }
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ asset: AssetMetaDto }>(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/assets/${asset_id}/meta`,
        );
        const meta = payload.asset;
        const summary = { ...meta, media_class: mediaClass(meta) };
        const content: MediaContentBlock[] = [{ type: "text", text: JSON.stringify(summary) }];
        if (meta.mime.startsWith("image/")) {
          const bytes = await fetchAssetBytes(runtime, garden.id, asset_id);
          content.push({
            type: "image",
            data: Buffer.from(bytes).toString("base64"),
            mimeType: meta.mime,
          });
        }
        return {
          content,
          structuredContent: summary as unknown as Record<string, unknown>,
        };
      } catch (error) {
        const code: ToolErrorCode = error instanceof ToolError ? error.code : "internal";
        const message = error instanceof Error ? error.message : String(error);
        return {
          isError: true,
          content: [{ type: "text" as const, text: JSON.stringify({ error: { code, message } }) }],
        };
      }
    },
  );
}
