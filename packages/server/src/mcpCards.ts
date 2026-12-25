import type { CardDto, GardenRecord } from "@atrium/core";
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

/** Register the text Card read/write tools. Validation lives in the daemon's card routes. */
export function registerCardTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "get_node",
    {
      title: "Get card",
      description:
        "Read one Card by id: kind, text body, position, size, rotation, style, tags, status, Frame parent, Portal target, revision, outgoing edges, incoming backlinks and neighbouring Cards. Uses the Garden for the current project folder unless garden_id is given.",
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
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          card: CardDto;
          edges: unknown[];
          backlinks: unknown[];
          neighbours: unknown[];
        }>(runtime, "GET", `/api/cards/${encodeURIComponent(id)}`);
        return {
          ...payload.card,
          edges: payload.edges,
          backlinks: payload.backlinks,
          neighbours: payload.neighbours,
        };
      }),
  );

  server.registerTool(
    "create_nodes",
    {
      title: "Create cards",
      description:
        "Create one or more Cards on a Board. Each node takes { kind, body?: { text, target_board_id? }, x?, y?, w?, h?, rot?, style?, parent_id? }. Kinds: sticky, note, question, decision, source, link, heading, code, table, frame, portal. Portals need body.target_board_id pointing at another Board; parent_id attaches a Card to a Frame on the same Board.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        board_id: z.string().describe("Board id to add the Cards to."),
        nodes: z
          .unknown()
          .describe(
            "Array of Cards to create: { kind, body?: { text, target_board_id? }, x?, y?, w?, h?, rot?, style?, parent_id? }.",
          ),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ garden_id, board_id, nodes }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ cards: CardDto[] }>(
          runtime,
          "POST",
          `/api/boards/${encodeURIComponent(board_id)}/cards`,
          { cards: nodes },
        );
        return { ok: true, ids: payload.cards.map((card) => card.id), cards: payload.cards };
      }),
  );

  server.registerTool(
    "update_nodes",
    {
      title: "Update cards",
      description:
        "Update one or more Cards. Each update takes { id, patch: { body?: { text, target_board_id? }, x?, y?, w?, h?, rot?, style?, parent_id? }, expected_rev? }. parent_id sets or clears Frame membership; moving a Frame moves its member Cards. Rejects stale revisions.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        nodes: z.unknown().describe("Array of updates: { id, patch, expected_rev? }."),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ garden_id, nodes }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ cards: CardDto[] }>(runtime, "PATCH", "/api/cards", {
          updates: nodes,
        });
        return { ok: true, ids: payload.cards.map((card) => card.id), cards: payload.cards };
      }),
  );
}
