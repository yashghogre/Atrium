import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CardToolDeps } from "./mcpCards";
import { findSkillTopic, SKILL_TOPICS, skillIndex } from "./skill";
import { ToolError, type ToolErrorCode } from "./toolError";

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

interface GardenListView {
  id: string;
  name: string;
  path: string;
  db_path: string;
  created_at: string;
  last_opened_at: string | null;
}

/** Register read-only understanding tools and the bundled skill as MCP resources. */
export function registerUnderstandingTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "list_gardens",
    {
      title: "List gardens",
      description:
        "List the Gardens registered on this machine with ids, names, project folders, database paths and last-opened times. Needs no Garden, never creates a Garden and never changes data.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      runTool(async () => {
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{ gardens: GardenListView[] }>(
          runtime,
          "GET",
          "/api/gardens",
        );
        return {
          gardens: payload.gardens.map(
            ({ id, name, path, db_path, created_at, last_opened_at }) => ({
              id,
              name,
              path,
              db_path,
              created_at,
              last_opened_at,
            }),
          ),
        };
      }),
  );

  server.registerTool(
    "get_board_outline",
    {
      title: "Get board outline",
      description:
        "Compact map of one Board: Board summary, Frames with member Card ids, Cards with id/kind/title/snippet/status/tags/position/parent Frame/rev and per-Card edge counts, Board edge count, and diagram summaries (id, type, node and edge counts). Snippets are truncated and full Card bodies are never returned; call get_node for full content. Uses the Garden for the current project folder unless garden_id is given.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        board_id: z.string().describe("Board id."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, board_id }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        return deps.request(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/boards/${encodeURIComponent(board_id)}/outline`,
        );
      }),
  );

  server.registerTool(
    "get_context",
    {
      title: "Get live context",
      description:
        "What the person is looking at in this Garden right now: active Board, selected Cards, selected diagram id and node ids, camera (viewport pan and zoom), recent changes and the latest change revision. Backed by live Web UI updates; when no UI context exists it falls back to the requested board_id or the Garden's Map Board, an empty selection, the default camera and recent changes. Uses the Garden for the current project folder unless garden_id is given.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        board_id: z
          .string()
          .optional()
          .describe("Board id whose context to read. Defaults to the Board the UI is showing."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, board_id }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const params = new URLSearchParams();
        if (board_id !== undefined) params.set("board_id", board_id);
        const query = params.toString();
        return deps.request(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/context${query ? `?${query}` : ""}`,
        );
      }),
  );

  server.registerTool(
    "get_subgraph",
    {
      title: "Get subgraph",
      description:
        "Read connected Cards and edges around one Card up to depth 1 or 2 (default 1). Nodes are compact summaries without full bodies; edges are the induced Card edges. When a diagram Card is in the result and the diagrams table holds graph data for it, its diagram nodes and edges are included. Uses the Garden for the current project folder unless garden_id is given.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        id: z.string().describe("Card id at the centre of the subgraph."),
        depth: z
          .unknown()
          .optional()
          .describe("Hops to follow from the Card: 1 or 2. Defaults to 1."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, id, depth }) =>
      runTool(async () => {
        if (depth !== undefined) {
          if (typeof depth !== "number" || !Number.isInteger(depth) || depth < 1 || depth > 2) {
            throw new ToolError("invalid", "depth must be 1 or 2.");
          }
        }
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const query = depth === undefined ? "" : `?depth=${depth}`;
        return deps.request(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/cards/${encodeURIComponent(id)}/subgraph${query}`,
        );
      }),
  );

  server.registerTool(
    "read_skill",
    {
      title: "Read Atrium skill",
      description:
        "Read the bundled Atrium skill. Call with no topic for the index of topics (overview, board-rules, templates, recipes, review, schema); pass a topic for its Markdown content. The same content is exposed as MCP resources at atrium://skill/. Read-only and needs no Garden.",
      inputSchema: {
        topic: z
          .string()
          .optional()
          .describe(
            "Topic id: overview, board-rules, templates, recipes, review or schema. Omit for the index.",
          ),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ topic }) =>
      runTool(async () => {
        if (topic === undefined) return skillIndex();
        const found = findSkillTopic(topic);
        if (!found) {
          throw new ToolError(
            "not_found",
            `Unknown skill topic "${topic}". Available topics: ${SKILL_TOPICS.map((entry) => entry.id).join(", ")}.`,
          );
        }
        return {
          topic: found.id,
          title: found.title,
          description: found.description,
          uri: found.uri,
          content: found.content,
        };
      }),
  );

  for (const entry of SKILL_TOPICS) {
    server.registerResource(
      `atrium-skill-${entry.id}`,
      entry.uri,
      {
        title: entry.title,
        description: entry.description,
        mimeType: "text/markdown",
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: entry.content,
          },
        ],
      }),
    );
  }
}
