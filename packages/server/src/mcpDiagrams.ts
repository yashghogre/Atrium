import type { CardDto, DiagramDto, DiagramEdge, DiagramNode, GardenRecord } from "@atrium/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DaemonRuntime } from "./runtime";
import { ToolError, type ToolErrorCode } from "./toolError";

export interface DiagramToolDeps {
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

const gardenIdSchema = z
  .string()
  .optional()
  .describe("Garden id to write to instead of the Garden for the current project folder.");

const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

/** Register the diagram read/write tools. Validation and storage live in the daemon's core. */
export function registerDiagramTools(server: McpServer, deps: DiagramToolDeps): void {
  server.registerTool(
    "create_diagram",
    {
      title: "Create diagram",
      description:
        'Create a native Diagram Card on a Board with an empty typed graph and generated Mermaid. diagram_type is a native type: "flowchart", "architecture" or "freeform" (other Mermaid types are rejected for now). Optionally set the card title and position. Returns the diagram id, card id, revision, generated Mermaid and diagram.',
      inputSchema: {
        garden_id: gardenIdSchema,
        board_id: z.string().describe("Board id that will own the Diagram Card."),
        diagram_type: z
          .string()
          .describe('Native diagram type: "flowchart", "architecture" or "freeform".'),
        title: z.string().optional().describe("Diagram Card title."),
        x: z.number().optional().describe("Card position on the board."),
        y: z.number().optional().describe("Card position on the board."),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, board_id, diagram_type, title, x, y }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          card: CardDto;
          change_rev: number;
        }>(runtime, "POST", `/api/boards/${encodeURIComponent(board_id)}/diagrams`, {
          diagram_type,
          title,
          x,
          y,
        });
        return {
          ok: true,
          id: payload.diagram.id,
          diagram_id: payload.diagram.id,
          card_id: payload.card.id,
          ids: [payload.diagram.id, payload.card.id],
          rev: payload.diagram.rev,
          change_rev: payload.change_rev,
          summary: `Created ${payload.diagram.diagram_type} diagram "${payload.diagram.title}".`,
          diagram: payload.diagram,
        };
      }),
  );

  server.registerTool(
    "add_diagram_nodes",
    {
      title: "Add diagram nodes",
      description:
        'Add basic nodes to a diagram in one transaction. Each node takes { id?, shape? or kind?, label?, x?, y?, w?, h?, style?, gifAssetId?, gifPlacement? }; shape is "box", "diamond" or "pill" (default box). gifAssetId attaches a GIF Decoration from this Garden\'s Assets (must be image/gif and at most 2 MB); gifPlacement is "tile" (default) or "background". Stable ids are assigned automatically (n1, n2, ...) when omitted and returned; ids must start with a letter and use only letters, digits and underscores. Nodes without x/y are auto-placed. Optionally pass expected_rev to guard against concurrent edits (mismatch fails with stale_rev).',
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        nodes: z
          .unknown()
          .describe(
            'Array of nodes: { id?, shape? | kind?: "box" | "diamond" | "pill", label?, x?, y?, w?, h?, style? }.',
          ),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe("Expected diagram revision; mismatches fail with stale_rev."),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, nodes, expected_rev }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          nodes: DiagramNode[];
          rev: number;
          change_rev: number;
        }>(runtime, "POST", `/api/diagrams/${encodeURIComponent(diagram_id)}/nodes`, {
          nodes,
          expected_rev,
        });
        return {
          ok: true,
          ids: payload.nodes.map((node) => node.id),
          nodes: payload.nodes,
          rev: payload.rev,
          change_rev: payload.change_rev,
          summary: `Added ${payload.nodes.length} node${payload.nodes.length === 1 ? "" : "s"} to the diagram.`,
        };
      }),
  );

  server.registerTool(
    "update_diagram_nodes",
    {
      title: "Update diagram nodes",
      description:
        'Update existing diagram nodes in one transaction. Each entry takes { id, patch: { label?, shape?, kind?, style?, x?, y?, w?, h?, gifAssetId?, gifPlacement? }, expected_rev? } where expected_rev (per entry or top-level expected_rev) must match the loaded diagram revision or the call fails with stale_rev. gifAssetId attaches a GIF Decoration from this Garden\'s Assets (image/gif, at most 2 MB) and null removes it; gifPlacement is "tile" (default) or "background" and requires a decoration. Unknown node ids fail with not_found; missing, non-GIF or oversized Assets and invalid values fail with not_found or invalid and leave the diagram unchanged.',
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        nodes: z
          .unknown()
          .describe(
            'Array of updates: { id, patch: { label?, shape?, kind?, style?, x?, y?, w?, h?, gifAssetId?: string | null, gifPlacement?: "tile" | "background" }, expected_rev? }.',
          ),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe("Expected diagram revision; mismatches fail with stale_rev."),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, nodes, expected_rev }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          nodes: DiagramNode[];
          rev: number;
          change_rev: number;
        }>(runtime, "PATCH", `/api/diagrams/${encodeURIComponent(diagram_id)}/nodes`, {
          nodes,
          expected_rev,
        });
        return {
          ok: true,
          ids: payload.nodes.map((node) => node.id),
          nodes: payload.nodes,
          rev: payload.rev,
          change_rev: payload.change_rev,
          summary: `Updated ${payload.nodes.length} node${payload.nodes.length === 1 ? "" : "s"} in the diagram.`,
        };
      }),
  );

  server.registerTool(
    "connect_diagram_nodes",
    {
      title: "Connect diagram nodes",
      description:
        'Connect existing diagram nodes with styled edges and optional GIF stickers. Each edge takes { id?, from, to, label?, style?: "solid" | "dashed", arrow?: "forward" | "back" | "both" | "none", routing?: "elbow" | "straight" | "arc", gifAssetId?, gifPlacement? } (defaults: solid, forward, elbow, no sticker). gifAssetId attaches a GIF Decoration from this Garden\'s Assets (image/gif, at most 2 MB) and null removes it; gifPlacement is "midpoint" (default) or "head". When an edge with the given id already exists and connects the same two nodes, its provided fields and decoration are updated in place, which is how edge stickers are attached, moved or removed; otherwise explicit new ids must be unused. Both endpoints must already exist; missing endpoints fail with not_found and self-links with invalid. Stable edge ids (e1, e2, ...) are assigned when omitted. Optionally pass expected_rev.',
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        edges: z
          .unknown()
          .describe(
            'Array of edges: { id?, from, to, label?, style?: "solid" | "dashed", arrow?: "forward" | "back" | "both" | "none", routing?: "elbow" | "straight" | "arc", gifAssetId?: string | null, gifPlacement?: "midpoint" | "head" }.',
          ),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe("Expected diagram revision; mismatches fail with stale_rev."),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, edges, expected_rev }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          edges: DiagramEdge[];
          rev: number;
          change_rev: number;
        }>(runtime, "POST", `/api/diagrams/${encodeURIComponent(diagram_id)}/edges`, {
          edges,
          expected_rev,
        });
        return {
          ok: true,
          ids: payload.edges.map((edge) => edge.id),
          edges: payload.edges,
          rev: payload.rev,
          change_rev: payload.change_rev,
          summary: `Connected ${payload.edges.length} edge${payload.edges.length === 1 ? "" : "s"} in the diagram.`,
        };
      }),
  );

  server.registerTool(
    "delete_diagram_elements",
    {
      title: "Delete diagram elements",
      description:
        "Delete diagram nodes and/or edges by id in one transaction. Deleting a node also removes its incident edges. Pass dry_run: true to get a summary of what would be removed without changing anything. Optionally pass expected_rev (mismatch fails with stale_rev). Missing ids fail with not_found and nothing is deleted.",
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        ids: z.array(z.string()).describe("Node and/or edge ids to remove."),
        dry_run: z
          .boolean()
          .optional()
          .describe("true returns what would be deleted without mutating the diagram."),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe("Expected diagram revision; mismatches fail with stale_rev."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, diagram_id, ids, dry_run, expected_rev }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          dry_run: boolean;
          deleted: { nodes: string[]; edges: string[] };
          summary: string;
          rev: number;
          change_rev: number | null;
        }>(runtime, "DELETE", `/api/diagrams/${encodeURIComponent(diagram_id)}/elements`, {
          ids,
          dry_run,
          expected_rev,
        });
        if (payload.dry_run) {
          return {
            ok: true,
            dry_run: true,
            would_delete: payload.deleted,
            summary: payload.summary,
          };
        }
        return {
          ok: true,
          dry_run: false,
          ids: [...payload.deleted.nodes, ...payload.deleted.edges],
          deleted: payload.deleted,
          rev: payload.rev,
          change_rev: payload.change_rev,
          summary: payload.summary,
        };
      }),
  );

  server.registerTool(
    "layout_diagram",
    {
      title: "Tidy diagram layout",
      description:
        'Run Tidy auto-layout (dagre) on the whole diagram or a selection of nodes in one transaction. Options: algorithm ("dagre" only), direction ("TB" default, "TD", "LR", "BT", "RL") and scope ({ node_ids: [...] } to lay out only those nodes, anchored at the selection). Preserves node sizes and gaps, updates positions, returns positions and rev. Undoable through the change log. Optionally pass expected_rev.',
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        algorithm: z.string().optional().describe('Layout algorithm; "dagre" (default).'),
        direction: z
          .string()
          .optional()
          .describe('Flow direction: "TB" (default), "TD", "LR", "BT" or "RL".'),
        scope: z
          .unknown()
          .optional()
          .describe("Optional selection: { node_ids: [...] } or an array of node ids."),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe("Expected diagram revision; mismatches fail with stale_rev."),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, algorithm, direction, scope, expected_rev }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          positions: Array<{ id: string; x: number; y: number }>;
          rev: number;
          change_rev: number;
        }>(runtime, "POST", `/api/diagrams/${encodeURIComponent(diagram_id)}/layout`, {
          algorithm,
          direction,
          scope,
          expected_rev,
        });
        return {
          ok: true,
          ids: payload.positions.map((position) => position.id),
          positions: payload.positions,
          rev: payload.rev,
          change_rev: payload.change_rev,
          summary: `Laid out ${payload.positions.length} node${payload.positions.length === 1 ? "" : "s"} with dagre.`,
        };
      }),
  );

  server.registerTool(
    "get_diagram",
    {
      title: "Get diagram",
      description:
        'Read a diagram by id (or Diagram Card id): typed graph nodes and edges with stable ids, generated Mermaid source, source hash, theme, layout info and revision. Nodes carry id, kind, shape (box/diamond/pill), label, x, y, w, h and optional style; edges carry id, from, to, label, style (solid/dashed), arrow (forward/back/both/none) and routing (elbow/straight/arc). Decorated nodes and edges also carry gifAssetId and gifPlacement (nodes: "tile" | "background"; edges: "midpoint" | "head"). GIF Decorations stay canvas-only: Mermaid is unchanged except an optional trailing %% gif comment.',
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, diagram_id }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ diagram: DiagramDto }>(
          runtime,
          "GET",
          `/api/diagrams/${encodeURIComponent(diagram_id)}`,
        );
        return payload.diagram;
      }),
  );
}
