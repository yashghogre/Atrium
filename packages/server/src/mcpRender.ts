import {
  type AssetMetaDto,
  type CardDto,
  collectDiagramDecorations,
  type DiagramDto,
  type DiagramGraph,
  parseStoredGraph,
  renderBoardPng,
  renderCardPng,
  renderDiagramPng,
  type RenderAsset,
  type RenderBoardEdge,
  type RenderDiagramRef,
} from "@atrium/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CardToolDeps } from "./mcpCards";
import type { DaemonRuntime } from "./runtime";
import { ToolError, type ToolErrorCode } from "./toolError";
import { errorResult } from "./mcpTool";

type RenderTargetType = "board" | "card" | "diagram";

interface RenderTarget {
  type: RenderTargetType;
  id: string;
}

interface RenderDecorationView {
  element_type: "node" | "edge";
  element_id: string;
  gifAssetId: string;
  placement: string;
  diagram_id: string;
  card_id: string;
}

interface RenderMetadata {
  target: RenderTarget;
  mime: "image/png";
  width: number;
  height: number;
  bytes: number;
  scale: number;
  single_frame: true;
  decorations: RenderDecorationView[];
}

function errorCode(value: unknown): ToolErrorCode {
  return value === "invalid" ||
    value === "not_found" ||
    value === "forbidden" ||
    value === "stale_rev"
    ? value
    : "internal";
}

async function fetchJson<T>(runtime: DaemonRuntime, gardenId: string, path: string): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${runtime.port}${path}`, {
    headers: {
      authorization: `Bearer ${runtime.token}`,
      "x-atrium-garden-id": gardenId,
    },
    signal: AbortSignal.timeout(10_000),
  });
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: { code?: string; message?: string } })
    | null;
  if (!response.ok) {
    throw new ToolError(
      errorCode(payload?.error?.code),
      payload?.error?.message ?? `Daemon request failed (${response.status})`,
    );
  }
  if (!payload) throw new ToolError("internal", "Daemon returned an empty response.");
  return payload;
}

async function fetchAsset(
  runtime: DaemonRuntime,
  gardenId: string,
  assetId: string,
): Promise<RenderAsset | null> {
  const metaResponse = await fetchJson<{ asset: AssetMetaDto }>(
    runtime,
    gardenId,
    `/api/gardens/${encodeURIComponent(gardenId)}/assets/${encodeURIComponent(assetId)}/meta`,
  );
  const mime = metaResponse.asset.mime;
  if (mime !== "image/gif" && !mime.startsWith("image/")) return null;
  const response = await fetch(
    `http://127.0.0.1:${runtime.port}/api/gardens/${encodeURIComponent(gardenId)}/assets/${encodeURIComponent(assetId)}`,
    {
      headers: {
        authorization: `Bearer ${runtime.token}`,
        "x-atrium-garden-id": gardenId,
      },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new ToolError(
      errorCode(payload?.error?.code),
      payload?.error?.message ?? `Asset request failed (${response.status})`,
    );
  }
  return { bytes: new Uint8Array(await response.arrayBuffer()), mime };
}

async function loadAssets(
  runtime: DaemonRuntime,
  gardenId: string,
  assetIds: Iterable<string>,
): Promise<Map<string, RenderAsset>> {
  const assets = new Map<string, RenderAsset>();
  for (const assetId of new Set(assetIds)) {
    const asset = await fetchAsset(runtime, gardenId, assetId);
    if (asset) assets.set(assetId, asset);
  }
  return assets;
}

function decorationAssetIds(graph: DiagramGraph): string[] {
  const ids: string[] = [];
  for (const node of graph.nodes) if (node.gifAssetId) ids.push(node.gifAssetId);
  for (const edge of graph.edges) if (edge.gifAssetId) ids.push(edge.gifAssetId);
  return ids;
}

function diagramDecorations(diagram: {
  id: string;
  card_id: string;
  graph: DiagramGraph;
}): RenderDecorationView[] {
  return collectDiagramDecorations(diagram.graph).map((decoration) => ({
    ...decoration,
    diagram_id: diagram.id,
    card_id: diagram.card_id,
  }));
}

function normalizeDiagramGraph(raw: unknown): DiagramGraph {
  return parseStoredGraph(JSON.stringify(raw ?? { nodes: [], edges: [] }));
}

function parseTarget(raw: unknown): RenderTarget {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ToolError("invalid", "target must be an object like { type: 'diagram', id: '...' }.");
  }
  const record = raw as { type?: unknown; id?: unknown };
  if (record.type !== "board" && record.type !== "card" && record.type !== "diagram") {
    throw new ToolError("invalid", 'target.type must be "board", "card" or "diagram".');
  }
  if (typeof record.id !== "string" || record.id.trim().length === 0) {
    throw new ToolError("invalid", "target.id must be a non-empty id.");
  }
  return { type: record.type, id: record.id };
}

function parseScale(options: unknown): number {
  if (options === undefined || options === null) return 2;
  if (typeof options !== "object" || Array.isArray(options)) {
    throw new ToolError("invalid", "options must be an object like { scale: 2 }.");
  }
  const scale = (options as { scale?: unknown }).scale;
  if (scale === undefined) return 2;
  if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) {
    throw new ToolError("invalid", "options.scale must be a positive finite number.");
  }
  return scale;
}

function pngBlock(png: Uint8Array): { type: "image"; data: string; mimeType: string } {
  return { type: "image", data: Buffer.from(png).toString("base64"), mimeType: "image/png" };
}

/** Register `render_png`: single-frame PNG of a Board, Card or Diagram for visual checking. */
export function registerRenderTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "render_png",
    {
      title: "Render PNG",
      description:
        'Render a Board, Card or Diagram to a PNG for visual checking without changing any data. Pass target as { type: "board" | "card" | "diagram", id } and optional options { scale } (default 2, clamped 0.25 to 4). GIF Decorations are drawn on the canvas and shown as exactly one static frame (the first frame). Returns an image content block (image/png) plus metadata: target, width, height, byte size, single_frame: true and every GIF Decoration present (element type/id, gifAssetId, placement, diagram_id, card_id). Unknown targets fail with not_found; malformed targets or options fail with invalid.',
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        target: z
          .object({
            type: z.enum(["board", "card", "diagram"]),
            id: z.string().describe("Board id, Card id or Diagram id (or Diagram Card id)."),
          })
          .describe('What to render: { type: "board" | "card" | "diagram", id }.'),
        options: z
          .object({
            scale: z
              .number()
              .optional()
              .describe("Pixel scale multiplier (default 2; clamped between 0.25 and 4)."),
          })
          .optional()
          .describe("Rendering options."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, target, options }) => {
      try {
        const garden = deps.resolveGarden(garden_id);
        const parsedTarget = parseTarget(target);
        const scale = parseScale(options);
        const runtime = await deps.connectDaemon();

        if (parsedTarget.type === "diagram") {
          const payload = await fetchJson<{
            diagram: DiagramDto;
            icon_data?: Record<
              string,
              { name: string; label: string; body: string; viewBox: string; source: string }
            >;
          }>(runtime, garden.id, `/api/diagrams/${encodeURIComponent(parsedTarget.id)}`);
          const diagram = payload.diagram;
          const assets = await loadAssets(runtime, garden.id, decorationAssetIds(diagram.graph));
          const rendered = await renderDiagramPng(
            diagram.graph,
            new Map([...assets].map(([id, asset]) => [id, asset.bytes])),
            { scale, prefix: "diagram", theme: diagram.theme, icons: payload.icon_data },
          );
          const metadata: RenderMetadata = {
            target: { type: "diagram", id: diagram.id },
            mime: "image/png",
            width: rendered.width,
            height: rendered.height,
            bytes: rendered.png.length,
            scale: rendered.scale,
            single_frame: true,
            decorations: diagramDecorations(diagram),
          };
          return {
            content: [{ type: "text", text: JSON.stringify(metadata) }, pngBlock(rendered.png)],
            structuredContent: metadata as unknown as Record<string, unknown>,
          };
        }

        if (parsedTarget.type === "card") {
          const payload = await fetchJson<{
            card: CardDto;
            diagram: {
              id: string;
              diagram_type: string;
              graph: unknown;
              theme?: RenderDiagramRef["theme"];
              source_text?: string;
            } | null;
          }>(
            runtime,
            garden.id,
            `/api/gardens/${encodeURIComponent(garden.id)}/cards/${encodeURIComponent(parsedTarget.id)}`,
          );
          const card = payload.card;
          let diagramRef: RenderDiagramRef | null = null;
          if (payload.diagram) {
            diagramRef = {
              id: payload.diagram.id,
              graph: normalizeDiagramGraph(payload.diagram.graph),
              theme: payload.diagram.theme,
              source: payload.diagram.source_text,
              diagramType: payload.diagram.diagram_type,
            };
            try {
              const detail = await fetchJson<{
                diagram: DiagramDto;
                icon_data?: Record<
                  string,
                  { name: string; label: string; body: string; viewBox: string; source: string }
                >;
              }>(runtime, garden.id, `/api/diagrams/${encodeURIComponent(payload.diagram.id)}`);
              diagramRef = {
                id: detail.diagram.id,
                graph: detail.diagram.graph,
                theme: detail.diagram.theme,
                icons: detail.icon_data,
                source: detail.diagram.mermaid,
                readOnly: detail.diagram.read_only,
                diagramType: detail.diagram.diagram_type,
              };
            } catch (error) {
              if (!(error instanceof ToolError) || error.code !== "not_found") throw error;
            }
          }
          const assetIds = new Set<string>();
          if (card.kind === "gif" || card.kind === "image" || card.kind === "sticker") {
            if (card.body?.asset_id) assetIds.add(card.body.asset_id);
          }
          if (diagramRef?.graph) {
            for (const id of decorationAssetIds(diagramRef.graph)) assetIds.add(id);
          }
          const assets = await loadAssets(runtime, garden.id, assetIds);
          const rendered = await renderCardPng({ card, diagram: diagramRef, assets, scale });
          const metadata: RenderMetadata = {
            target: { type: "card", id: card.id },
            mime: "image/png",
            width: rendered.width,
            height: rendered.height,
            bytes: rendered.png.length,
            scale: rendered.scale,
            single_frame: true,
            decorations: rendered.decorations,
          };
          return {
            content: [{ type: "text", text: JSON.stringify(metadata) }, pngBlock(rendered.png)],
            structuredContent: metadata as unknown as Record<string, unknown>,
          };
        }

        const payload = await fetchJson<{
          board: { id: string };
          cards: CardDto[];
          edges?: RenderBoardEdge[];
        }>(runtime, garden.id, `/api/boards/${encodeURIComponent(parsedTarget.id)}?touch=false`);
        const diagrams = new Map<string, RenderDiagramRef>();
        for (const card of payload.cards) {
          if (card.kind !== "diagram") continue;
          try {
            const diagramPayload = await fetchJson<{
              diagram: DiagramDto;
              icon_data?: Record<
                string,
                { name: string; label: string; body: string; viewBox: string; source: string }
              >;
            }>(runtime, garden.id, `/api/diagrams/${encodeURIComponent(card.id)}`);
            diagrams.set(card.id, {
              id: diagramPayload.diagram.id,
              graph: diagramPayload.diagram.graph,
              theme: diagramPayload.diagram.theme,
              icons: diagramPayload.icon_data,
              source: diagramPayload.diagram.mermaid,
              readOnly: diagramPayload.diagram.read_only,
              diagramType: diagramPayload.diagram.diagram_type,
            });
          } catch (error) {
            if (error instanceof ToolError && error.code === "not_found") continue;
            throw error;
          }
        }
        const assetIds = new Set<string>();
        for (const card of payload.cards) {
          if (
            (card.kind === "gif" || card.kind === "image" || card.kind === "sticker") &&
            card.body?.asset_id
          ) {
            assetIds.add(card.body.asset_id);
          }
        }
        for (const diagram of diagrams.values()) {
          for (const id of decorationAssetIds(diagram.graph)) assetIds.add(id);
        }
        const assets = await loadAssets(runtime, garden.id, assetIds);
        const rendered = await renderBoardPng({
          cards: payload.cards,
          edges: payload.edges ?? [],
          diagrams,
          assets,
          scale,
        });
        const metadata: RenderMetadata = {
          target: { type: "board", id: payload.board.id },
          mime: "image/png",
          width: rendered.width,
          height: rendered.height,
          bytes: rendered.png.length,
          scale: rendered.scale,
          single_frame: true,
          decorations: rendered.decorations,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(metadata) }, pngBlock(rendered.png)],
          structuredContent: metadata as unknown as Record<string, unknown>,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
