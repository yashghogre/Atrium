import { type AssetMetaDto, type CardDto, type GardenRecord, isMediaCardKind } from "@atrium/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DaemonRuntime } from "./runtime";
import { ToolError, type ToolErrorCode } from "./toolError";

export interface CardToolDeps {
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

/** Register the Card read/write tools. Validation lives in the daemon's card routes. */
export function registerCardTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "get_node",
    {
      title: "Get card",
      description:
        'Read one Card by id: kind, full body, position, size, rotation, style, status, tags, source link (paths and verified commit), Frame parent, Portal target, revision, timestamps, outgoing edges, incoming backlinks and neighbouring Cards. Text Cards return `body.text`; Chart Cards return inline `body = { chartType: "bar" | "line" | "pie", columns: [labelColumn, valueColumn], rows: [{ label, value }] }`; Media Cards (image, gif, voice, video, file/pdf) also include a `media` field with their Asset metadata (mime, size, dimensions, duration_ms, filename); diagram Cards include their `diagram` graph, source and theme. Uses the Garden for the current project folder unless garden_id is given; Cards in another Garden are never returned unless garden_id names that Garden.',
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        id: z.string().describe("Card id."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, id }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          card: CardDto;
          edges: unknown[];
          backlinks: unknown[];
          neighbours: unknown[];
          diagram: unknown;
        }>(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/cards/${encodeURIComponent(id)}`,
        );
        const card = payload.card;
        const graph = {
          ...card,
          edges: payload.edges,
          backlinks: payload.backlinks,
          neighbours: payload.neighbours,
          diagram: payload.diagram ?? null,
        };
        if (isMediaCardKind(card.kind) && card.body.asset_id) {
          try {
            const meta = await deps.request<{ asset: AssetMetaDto }>(
              runtime,
              "GET",
              `/api/gardens/${encodeURIComponent(garden.id)}/assets/${card.body.asset_id}/meta`,
            );
            return { ...graph, media: meta.asset };
          } catch {
            return { ...graph, media: null };
          }
        }
        return graph;
      }),
  );

  server.registerTool(
    "create_nodes",
    {
      title: "Create cards",
      description:
        'Create one or more Cards on a Board. Text kinds take { kind, body?: { text }, x?, y?, w?, h?, rot?, style?, status?, tags?, source_paths?, verified_commit?, parent_id? }: sticky, note, question, decision, source, link, heading, code, table. Chart Cards take { kind: "chart", body: { chartType: "bar" | "line" | "pie", columns: [labelColumn, valueColumn], rows: [{ label, value }] }, x?, y?, ... }: exactly two non-empty column names, at least one row with a non-empty label and finite numeric value; pie values must be zero or greater with a positive total, and rows have no extra fields. Frame and Portal kinds also take body { text }; Portals need body.target_board_id pointing at another Board; parent_id attaches a Card to a Frame on the same Board. Media kinds (image, gif, voice, video, file/pdf) take { kind, asset_id?, file_path?, caption?, filename?, x?, y?, w?, h?, rot?, style?, status?, tags?, source_paths?, verified_commit?, parent_id? } or body { asset_id, text?, filename? }. Relative file_path resolves against the Garden folder; the file is read, stored once by SHA-256 and linked as an Asset. Voice Cards reference an audio Asset and have no transcript. Status is todo, in progress, blocked, done or null; tags are non-empty strings; a source link is source_paths plus the verified_commit it was checked at (a commit needs at least one path).',
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        board_id: z.string().describe("Board id to add the Cards to."),
        nodes: z
          .unknown()
          .describe(
            'Array of Cards to create. Text: { kind, body?: { text }, x?, y?, w?, h?, rot?, style?, status?, tags?, source_paths?, verified_commit?, parent_id? }. Chart: { kind: "chart", body: { chartType: "bar" | "line" | "pie", columns: [labelColumn, valueColumn], rows: [{ label, value }] }, ... }. Frame/Portal: { kind, body?: { text, target_board_id? }, x?, y?, w?, h?, rot?, style?, status?, tags?, source_paths?, verified_commit?, parent_id? }. Media: { kind: image|gif|voice|video|file/pdf, asset_id? or file_path?, caption?, filename?, x?, y?, w?, h?, rot?, style?, status?, tags?, source_paths?, verified_commit?, parent_id? }.',
          ),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ garden_id, board_id, nodes }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ cards: CardDto[]; change_rev: number }>(
          runtime,
          "POST",
          `/api/boards/${encodeURIComponent(board_id)}/cards`,
          { cards: nodes },
        );
        return {
          ok: true,
          ids: payload.cards.map((card) => card.id),
          cards: payload.cards,
          rev: payload.change_rev,
          change_rev: payload.change_rev,
        };
      }),
  );

  server.registerTool(
    "update_nodes",
    {
      title: "Update cards",
      description:
        'Update one or more Cards. Each update takes { id, patch: { body?, x?, y?, w?, h?, rot?, style?, parent_id?, status?, tags?, source_paths?, verified_commit? }, expected_rev } where expected_rev is required and must match the loaded Card revision. Text Cards replace `body` with { text }; Portal Cards use { text?, target_board_id? }; Chart Cards replace `body` with the full inline data { chartType: "bar" | "line" | "pie", columns: [labelColumn, valueColumn], rows: [{ label, value }] } using the same strict validation as create_nodes. Media Card bodies (image, gif, voice, video, file/pdf) may change text (caption), filename or asset_id. parent_id sets or clears Frame membership; moving a Frame moves its member Cards. Set status to null to clear it, tags or source_paths to [] to clear them, or verified_commit to null to clear the commit; changing a source path clears its old verified commit unless a new one is given. Rejects missing, stale or invalid revisions and invalid values with structured errors.',
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        nodes: z
          .unknown()
          .describe("Array of updates: { id, patch, expected_rev } with expected_rev required."),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ garden_id, nodes }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ cards: CardDto[]; change_rev: number }>(
          runtime,
          "PATCH",
          "/api/cards",
          { updates: nodes },
        );
        return {
          ok: true,
          ids: payload.cards.map((card) => card.id),
          cards: payload.cards,
          rev: payload.change_rev,
          change_rev: payload.change_rev,
        };
      }),
  );
}
