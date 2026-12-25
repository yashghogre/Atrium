import type { CardDto, DiagramDto, DiagramEdge, DiagramNode, GardenRecord } from "@atrium/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DaemonRuntime } from "./runtime";
import { runTool } from "./mcpTool";

export interface DiagramToolDeps {
  resolveGarden: (gardenId?: string) => GardenRecord;
  connectDaemon: () => Promise<DaemonRuntime>;
  request: <T>(
    runtime: DaemonRuntime,
    method: string,
    path: string,
    body?: unknown,
    gardenId?: string,
  ) => Promise<T>;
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
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          card: CardDto;
          change_rev: number;
        }>(
          runtime,
          "POST",
          `/api/boards/${encodeURIComponent(board_id)}/diagrams`,
          {
            diagram_type,
            title,
            x,
            y,
          },
          garden.id,
        );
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
        'Add diagram nodes in one transaction. Each node takes { id?, kind?, shape?, icon?, label?, text?, items?, x?, y?, w?, h?, parentId?, style?, gifAssetId?, gifPlacement? }. kind is "shape" (default), "icon", "group", "legend" or "note"; shape is "box", "diamond", "pill", "cylinder", "document" or "cloud" for shape nodes; icon nodes take an Iconify name such as "logos:postgres" or "custom:<id>" from a custom SVG upload; groups may nest through parentId and contain other nodes/groups; legends take label plus items[] (and optional text) and notes take label plus text. Edges only connect shapes and icons. gifAssetId attaches a GIF Decoration from this Garden\'s Assets (must be image/gif and at most 2 MB); gifPlacement is "tile" (default) or "background". Stable ids are assigned automatically (n1, n2, ...) when omitted and returned; ids must start with a letter and use only letters, digits and underscores. Nodes without x/y are auto-placed. expected_rev is required: a missing expected_rev fails with invalid and a mismatch fails with stale_rev.',
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        nodes: z
          .unknown()
          .describe(
            'Array of nodes: { id?, kind?: "shape" | "icon" | "group" | "legend" | "note", shape?: "box" | "diamond" | "pill" | "cylinder" | "document" | "cloud", icon?, label?, text?, items?, x?, y?, w?, h?, parentId?, style? }.',
          ),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe(
            "Required expected diagram revision; missing fails with invalid and mismatches fail with stale_rev.",
          ),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, nodes, expected_rev }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          nodes: DiagramNode[];
          rev: number;
          change_rev: number;
        }>(
          runtime,
          "POST",
          `/api/diagrams/${encodeURIComponent(diagram_id)}/nodes`,
          {
            nodes,
            expected_rev,
          },
          garden.id,
        );
        return {
          ok: true,
          ids: payload.nodes.map((node) => node.id),
          nodes: payload.nodes,
          diagram: payload.diagram,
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
        'Update existing diagram nodes in one transaction. Each entry takes { id, patch: { label?, kind?, shape?, icon?, text?, items?, style?, x?, y?, w?, h?, parentId?, gifAssetId?, gifPlacement? }, expected_rev? } where expected_rev (on the call or every entry) is required and must match the loaded diagram revision or the call fails with invalid/stale_rev. style overrides merge key-by-key (null clears a key) and take precedence over theme presets. Moving a group (x/y) shifts every descendant node/group by the same delta; parentId re-parents into a group and rejects cycles or non-group parents. gifAssetId attaches a GIF Decoration from this Garden\'s Assets (image/gif, at most 2 MB) and null removes it; gifPlacement is "tile" (default) or "background" and requires a decoration. Unknown node ids fail with not_found; missing, non-GIF or oversized Assets and invalid values fail with not_found or invalid and leave the diagram unchanged.',
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        nodes: z
          .unknown()
          .describe(
            'Array of updates: { id, patch: { label?, kind?, shape?, icon?, text?, items?, style?, x?, y?, w?, h?, parentId?, gifAssetId?: string | null, gifPlacement?: "tile" | "background" }, expected_rev? }.',
          ),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe(
            "Required expected diagram revision; missing fails with invalid and mismatches fail with stale_rev.",
          ),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, nodes, expected_rev }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          nodes: DiagramNode[];
          rev: number;
          change_rev: number;
        }>(
          runtime,
          "PATCH",
          `/api/diagrams/${encodeURIComponent(diagram_id)}/nodes`,
          {
            nodes,
            expected_rev,
          },
          garden.id,
        );
        return {
          ok: true,
          ids: payload.nodes.map((node) => node.id),
          nodes: payload.nodes,
          diagram: payload.diagram,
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
        'Connect existing diagram shapes and icons (groups, legends and notes are not connectable) with styled edges and optional GIF stickers. Each edge takes { id?, from, to, label?, style?: "solid" | "dashed" | { line?, dashed?, color?, stroke?, width? }, override?: { color?, stroke?, width? }, arrow?: "forward" | "back" | "both" | "none", routing?: "elbow" | "straight" | "arc", gifAssetId?, gifPlacement? } (defaults: solid, forward, elbow, no sticker). override is a per-edge style override that takes precedence over theme presets (color is a token like "teal" or a CSS color). gifAssetId attaches a GIF Decoration from this Garden\'s Assets (image/gif, at most 2 MB) and null removes it; gifPlacement is "midpoint" (default) or "head". When an edge with the given id already exists and connects the same two nodes, its provided fields and decoration are updated in place, which is how edge stickers are attached, moved or removed; otherwise explicit new ids must be unused. Both endpoints must already exist in the diagram; missing endpoints fail with not_found, self-links and edges to/from non-connectable elements fail with invalid. Stable edge ids (e1, e2, ...) are assigned when omitted. expected_rev is required: a missing expected_rev fails with invalid and a mismatch fails with stale_rev.',
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        edges: z
          .unknown()
          .describe(
            'Array of edges: { id?, from, to, label?, style?: "solid" | "dashed" | { line?, color?, width? }, override?: { color?, stroke?, width? }, arrow?: "forward" | "back" | "both" | "none", routing?: "elbow" | "straight" | "arc", gifAssetId?: string | null, gifPlacement?: "midpoint" | "head" }.',
          ),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe(
            "Required expected diagram revision; missing fails with invalid and mismatches fail with stale_rev.",
          ),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, edges, expected_rev }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          edges: DiagramEdge[];
          rev: number;
          change_rev: number;
        }>(
          runtime,
          "POST",
          `/api/diagrams/${encodeURIComponent(diagram_id)}/edges`,
          {
            edges,
            expected_rev,
          },
          garden.id,
        );
        return {
          ok: true,
          ids: payload.edges.map((edge) => edge.id),
          edges: payload.edges,
          diagram: payload.diagram,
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
        "Delete diagram nodes and/or edges by id in one transaction. Deleting a node also removes its incident edges. Call with dry_run: true first: it validates targets and revisions, changes nothing, and returns a summary of the elements, incident edges and deletion plan plus a single-use confirmation_token. Call again with the same ids and that confirmation_token to delete; revisions are checked again (stale_rev if anything changed since the dry run). Tokens are bound to the Garden, actor, operation and target ids/revisions and expire quickly; missing, invalid, expired or reused tokens fail with a structured error and nothing changes. expected_rev is required: a missing expected_rev fails with invalid and a mismatch fails with stale_rev. Missing ids fail with not_found and nothing is deleted.",
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        ids: z.array(z.string()).describe("Node and/or edge ids to remove."),
        dry_run: z
          .boolean()
          .optional()
          .describe(
            "true validates and returns what would be deleted plus confirmation_token without mutating the diagram.",
          ),
        confirmation_token: z
          .string()
          .optional()
          .describe("Token from a dry_run call with the same ids; required for the real delete."),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe(
            "Required expected diagram revision; missing fails with invalid and mismatches fail with stale_rev.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, diagram_id, ids, dry_run, confirmation_token, expected_rev }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          dry_run: boolean;
          deleted: { nodes: string[]; edges: string[] };
          summary: string;
          rev: number;
          change_rev: number | null;
          confirmation_token?: string;
          expires_at?: string;
        }>(
          runtime,
          "DELETE",
          `/api/diagrams/${encodeURIComponent(diagram_id)}/elements`,
          {
            ids,
            ...(dry_run !== undefined ? { dry_run } : {}),
            ...(confirmation_token !== undefined ? { confirmation_token } : {}),
            ...(expected_rev !== undefined ? { expected_rev } : {}),
          },
          garden.id,
        );
        if (payload.dry_run) {
          return {
            ok: true,
            dry_run: true,
            operation: "delete_diagram_elements",
            would_delete: payload.deleted,
            summary: payload.summary,
            confirmation_token: payload.confirmation_token,
            expires_at: payload.expires_at,
          };
        }
        return {
          ok: true,
          dry_run: false,
          operation: "delete_diagram_elements",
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
        'Run Tidy auto-layout (dagre) on the whole diagram or a selection of nodes in one transaction. Options: algorithm ("dagre" only), direction ("TB" default, "TD", "LR", "BT", "RL") and scope ({ node_ids: [...] } to lay out only those nodes, anchored at the selection). Preserves node sizes and gaps, updates positions, returns positions and rev. Undoable through the change log. expected_rev is required: a missing expected_rev fails with invalid and a mismatch fails with stale_rev.',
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
          .describe(
            "Required expected diagram revision; missing fails with invalid and mismatches fail with stale_rev.",
          ),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, algorithm, direction, scope, expected_rev }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          positions: Array<{ id: string; x: number; y: number }>;
          rev: number;
          change_rev: number;
        }>(
          runtime,
          "POST",
          `/api/diagrams/${encodeURIComponent(diagram_id)}/layout`,
          {
            algorithm,
            direction,
            scope,
            expected_rev,
          },
          garden.id,
        );
        return {
          ok: true,
          ids: payload.positions.map((position) => position.id),
          positions: payload.positions,
          diagram: payload.diagram,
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
        'Read a diagram by id (or Diagram Card id): diagram_type, title, read_only, typed graph nodes and edges with stable ids, Mermaid/source text, source hash, theme, layout info and revision. Native types (flowchart, architecture, freeform) have read_only false and a typed graph; Mermaid is generated from the graph. Read-only import types (sequence, er, bpmn, class) have read_only true, an empty graph, and mermaid/source_text equal to the persisted Mermaid source that the Web UI renders. Nodes carry id, kind (shape/icon/group/legend/note), shape (box/diamond/pill/cylinder/document/cloud for shapes), icon (Iconify name or custom:<id> for icons), label, optional text/items for notes and legends, x, y, w, h, optional parentId for nested groups, and optional style overrides. Edges carry id, from, to, label, style (solid/dashed), optional override, arrow (forward/back/both/none) and routing (elbow/straight/arc). theme carries the color preset (pastel/bold/outline) and typeface (rough/clean/mono). Decorated nodes and edges also carry gifAssetId and gifPlacement (nodes: "tile" | "background"; edges: "midpoint" | "head"). GIF Decorations stay canvas-only: Mermaid is unchanged except an optional trailing %% gif comment.',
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
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ diagram: DiagramDto }>(
          runtime,
          "GET",
          `/api/diagrams/${encodeURIComponent(diagram_id)}`,
          undefined,
          garden.id,
        );
        return payload.diagram;
      }),
  );

  server.registerTool(
    "apply_mermaid",
    {
      title: "Apply Mermaid to a diagram",
      description:
        "Parse, diff and apply Mermaid text to a native diagram by stable node and edge ids (add, remove, rename/relabel, reconnect, shape/icon/label/edge-style changes) in one transaction, one change row and one undo step. Keeps untouched node positions, node sizes, edge routing, GIF Decorations and other canvas-only data; newly added nodes are auto-placed. Edges may carry stable ids as `from e1@--> to`; plain Mermaid edges without ids try to reuse an existing edge between the same nodes, and new edges get stable e1, e2... ids. Flowchart/graph source works for every native type (flowchart, architecture, freeform); architecture-beta is accepted too. Mermaid theme lines (classDef pastel/bold/outline and rough/clean/mono typefaces), style lines and linkStyle overrides update theme and per-element styles. Invalid Mermaid syntax, unsupported shapes, non-connectable edges or icons fail with invalid and leave the diagram unchanged. Read-only types (sequence, er, bpmn, class) fail with invalid. expected_rev is required: a missing expected_rev fails with invalid and a mismatch fails with stale_rev.",
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Native diagram id (or Diagram Card id)."),
        source: z.string().describe("Mermaid source to parse and apply."),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe(
            "Required expected diagram revision; missing fails with invalid and mismatches fail with stale_rev.",
          ),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, source, expected_rev }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          changed: boolean;
          diff: Record<string, string[]>;
          rev: number;
          change_rev: number | null;
          summary: string;
        }>(
          runtime,
          "POST",
          `/api/diagrams/${encodeURIComponent(diagram_id)}/mermaid`,
          {
            source,
            expected_rev,
          },
          garden.id,
        );
        return {
          ok: true,
          ids: [payload.diagram.id],
          changed: payload.changed,
          diff: payload.diff,
          rev: payload.rev,
          change_rev: payload.change_rev,
          summary: payload.summary,
          diagram: payload.diagram,
        };
      }),
  );

  server.registerTool(
    "import_mermaid",
    {
      title: "Import Mermaid as a Diagram Card",
      description:
        "Create a new Diagram Card on a Board from Mermaid source and persist its source and rendered state. Native imports become editable diagrams: flowchart/graph -> flowchart; architecture-beta -> architecture; a first `%% freeform` comment marker followed by flowchart/graph -> freeform. Read-only imports persist source for Mermaid SVG rendering without native node/edge editing: sequenceDiagram -> sequence, erDiagram -> er, classDiagram -> class, and a first `%% bpmn` marker followed by a valid flowchart/graph diagram -> bpmn. Optional title, x and y position the Card. Invalid or unsupported Mermaid fails with invalid; missing Board fails with not_found; read-only Garden fails with forbidden.",
      inputSchema: {
        garden_id: gardenIdSchema,
        board_id: z.string().describe("Board id that will own the new Diagram Card."),
        source: z.string().describe("Mermaid source to import."),
        title: z.string().optional().describe("Diagram Card title."),
        x: z.number().optional().describe("Card position on the board."),
        y: z.number().optional().describe("Card position on the board."),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, board_id, source, title, x, y }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          card: CardDto;
          summary: string;
          change_rev: number;
        }>(
          runtime,
          "POST",
          `/api/boards/${encodeURIComponent(board_id)}/diagrams/import`,
          {
            source,
            title,
            x,
            y,
          },
          garden.id,
        );
        return {
          ok: true,
          id: payload.diagram.id,
          diagram_id: payload.diagram.id,
          card_id: payload.card.id,
          ids: [payload.diagram.id, payload.card.id],
          rev: payload.diagram.rev,
          change_rev: payload.change_rev,
          summary: payload.summary,
          diagram: payload.diagram,
        };
      }),
  );

  server.registerTool(
    "set_diagram_theme",
    {
      title: "Set diagram theme",
      description:
        'Set the per-diagram style theme in one transaction. Two axes: color preset ("pastel", "bold" or "outline") and typeface/mood ("rough", "clean" or "mono"). Provide preset, typeface or both; omitted axes keep their current value. Per-element style overrides on nodes and edges take precedence over presets. Mermaid export reflects the theme with classDef/class and style/linkStyle lines. expected_rev is required: a missing expected_rev fails with invalid and a mismatch fails with stale_rev; undoable through the change log.',
      inputSchema: {
        garden_id: gardenIdSchema,
        diagram_id: z.string().describe("Diagram id (or Diagram Card id)."),
        preset: z.string().optional().describe('Color preset: "pastel", "bold" or "outline".'),
        typeface: z.string().optional().describe('Typeface/mood: "rough", "clean" or "mono".'),
        expected_rev: z
          .number()
          .int()
          .optional()
          .describe(
            "Required expected diagram revision; missing fails with invalid and mismatches fail with stale_rev.",
          ),
      },
      annotations: writeAnnotations,
    },
    async ({ garden_id, diagram_id, preset, typeface, expected_rev }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          diagram: DiagramDto;
          theme: Record<string, unknown>;
          summary: string;
          rev: number;
          change_rev: number;
        }>(
          runtime,
          "PATCH",
          `/api/diagrams/${encodeURIComponent(diagram_id)}/theme`,
          {
            preset,
            typeface,
            expected_rev,
          },
          garden.id,
        );
        return {
          ok: true,
          ids: [payload.diagram.id],
          rev: payload.rev,
          change_rev: payload.change_rev,
          theme: payload.theme,
          diagram: payload.diagram,
          summary: payload.summary,
        };
      }),
  );
}
