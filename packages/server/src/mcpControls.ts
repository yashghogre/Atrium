import { existsSync, lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import {
  findGardenDirFor,
  type GardenRecord,
  initGarden,
  listBoards,
  openGardenStore,
} from "@atrium/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DaemonRuntime } from "./runtime";
import { ToolError, type ToolErrorCode } from "./toolError";

export interface ControlToolDeps {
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

function realDir(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** Resolve symlinks for the deepest existing ancestor of a path that may not exist yet. */
function realpathLoose(target: string, depth = 0): string {
  if (depth > 40) {
    throw Object.assign(new Error("Too many symbolic links."), { code: "ELOOP" });
  }
  let current = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // A dangling symlink still points somewhere: resolve its target so escapes are caught.
      let linkTarget: string | null = null;
      try {
        if (lstatSync(current).isSymbolicLink()) linkTarget = readlinkSync(current);
      } catch {
        // Missing entries fall through to walking up to the parent folder.
      }
      if (linkTarget !== null) {
        const resolved = path.resolve(path.dirname(current), linkTarget);
        const combined = tail.length > 0 ? path.join(resolved, ...tail.reverse()) : resolved;
        return realpathLoose(combined, depth + 1);
      }
      const parent = path.dirname(current);
      if (parent === current) return target;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/** Project scope: the nearest enclosing Garden folder, otherwise the MCP session's cwd. */
function projectScope(): string {
  const cwd = realDir(process.cwd());
  return findGardenDirFor(cwd) ?? cwd;
}

function resolveGardenTarget(rawPath: unknown): string {
  if (typeof rawPath !== "string" || rawPath.trim() === "") {
    throw new ToolError("invalid", "path must be a non-empty folder path.");
  }
  const scope = projectScope();
  const resolved = path.resolve(process.cwd(), rawPath);
  let real: string;
  try {
    real = realpathLoose(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR") {
      throw new ToolError("invalid", `Path ${rawPath} is not a folder.`);
    }
    throw new ToolError("invalid", `Path ${rawPath} could not be resolved.`);
  }
  const relative = path.relative(scope, real);
  if (relative !== "" && (relative.startsWith("..") || path.isAbsolute(relative))) {
    throw new ToolError(
      "forbidden",
      `Path ${rawPath} is outside the project folder ${scope}. create_garden only creates Gardens inside it.`,
    );
  }
  if (existsSync(real)) {
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(real);
    } catch {
      throw new ToolError("invalid", `Path ${rawPath} could not be read.`);
    }
    if (!stats.isDirectory()) {
      throw new ToolError("invalid", `Path ${rawPath} is not a folder.`);
    }
  }
  return real;
}

function boardView(board: ReturnType<typeof listBoards>[number]) {
  return {
    id: board.id,
    space: board.space,
    type: board.type,
    title: board.title,
    status: board.status,
    temporary: board.temporary,
    temp_until: board.temp_until,
    sort_order: board.sort_order,
    rev: board.rev,
    card_count: board.card_count,
    updated_at: board.updated_at,
  };
}

/** Register write-control tools: explicit Garden creation, patch_board and confirmed delete_nodes. */
export function registerControlTools(server: McpServer, deps: ControlToolDeps): void {
  server.registerTool(
    "create_garden",
    {
      title: "Create Garden",
      description:
        "Explicitly create and register a new Garden at a folder inside the project folder this MCP session is scoped to (the nearest enclosing Garden folder for the process cwd, or the cwd itself when none exists). Creates .atrium/atrium.sqlite with the fixed Map and Inbox Boards and a self-ignoring .atrium/.gitignore; never touches AGENTS.md or a root .gitignore. Re-running on an existing Garden keeps its data. `..` traversal, absolute paths and symlinks that resolve outside the scope fail with forbidden; existing files fail with invalid. Reads never create Gardens. New Gardens start writable (the per-Garden read-only switch is unchanged).",
      inputSchema: {
        path: z
          .string()
          .describe(
            "Folder for the Garden, relative to the MCP process cwd or absolute. Must resolve inside the project scope.",
          ),
        name: z.string().optional().describe("Optional Garden name. Defaults to the folder name."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ path: rawPath, name }) =>
      runTool(async () => {
        if (name !== undefined && typeof name !== "string") {
          throw new ToolError("invalid", "name must be a string.");
        }
        const target = resolveGardenTarget(rawPath);
        let result: ReturnType<typeof initGarden>;
        try {
          result = initGarden(target, { name });
        } catch (error) {
          if (error instanceof ToolError) throw error;
          const message = error instanceof Error ? error.message : String(error);
          throw new ToolError("invalid", `Could not create a Garden at ${target}: ${message}`);
        }
        const { garden, created } = result;
        const store = openGardenStore(garden.db_path);
        let boards: ReturnType<typeof listBoards>;
        try {
          boards = listBoards(store, garden.id);
        } finally {
          store.close();
        }
        return {
          ok: true,
          created,
          garden: { id: garden.id, name: garden.name, path: garden.path },
          boards: boards.map(boardView),
          summary: created
            ? `Created Garden "${garden.name}" at ${garden.path}.`
            : `Garden "${garden.name}" already exists at ${garden.path}.`,
        };
      }),
  );

  server.registerTool(
    "patch_board",
    {
      title: "Patch board",
      description:
        "Apply mixed Card, edge, Frame membership and Board metadata operations to one Board in a single transaction: exactly one change-log row (op board.patch), one undo/revert step and one WebSocket change event; any validation failure (including a nested expected_rev mismatch) rolls the whole batch back. ops is a non-empty array of: { op: 'card.create', card: CardCreateInput, ref? } (same schemas as create_nodes: text, frame, portal, media with asset_id, chart; ref names the new Card for later ops), { op: 'card.update', id, patch, expected_rev } (same schema as update_nodes; parent_id changes Frame membership; moving a Frame moves members), { op: 'card.delete', id, expected_rev } (removes incident edges and detaches Frame members), { op: 'edge.create', edge: { from_id, to_id, label?, style? } }, { op: 'edge.delete', id, expected_rev }, { op: 'board.update', patch: { title?, space?, order?, archive?, temporary?, keep? }, expected_rev } (same rules as update_board; expected_rev may be on the op or the patch_board call). id, parent_id and edge endpoints may reference an earlier card.create ref. Every update/delete requires expected_rev; the optional top-level expected_rev guards the Board revision for the whole batch.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        board_id: z.string().describe("Board id to patch."),
        ops: z
          .unknown()
          .describe(
            "Array of operations: card.create, card.update, card.delete, edge.create, edge.delete, board.update. See the tool description for each shape.",
          ),
        expected_rev: z
          .unknown()
          .optional()
          .describe("Optional expected Board revision; mismatches fail with stale_rev."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, board_id, ops, expected_rev }) =>
      runTool(async () => {
        deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const payload = await deps.request<{
          ok: boolean;
          ids: string[];
          rev: number;
          change_rev: number;
          summary: string;
        }>(runtime, "POST", `/api/boards/${encodeURIComponent(board_id)}/patch`, {
          ops,
          ...(expected_rev !== undefined ? { expected_rev } : {}),
        });
        return {
          ok: true,
          ids: payload.ids,
          rev: payload.change_rev,
          change_rev: payload.change_rev,
          summary: payload.summary,
        };
      }),
  );

  server.registerTool(
    "delete_nodes",
    {
      title: "Delete cards",
      description:
        "Delete one or more Cards by id at their expected revisions. Call with dry_run: true first: it validates targets and revisions, changes nothing, and returns a summary of the Cards, incident edges and Frame members that would be affected plus a single-use confirmation_token. Call again with the same targets and that confirmation_token to delete; revisions are checked again (stale_rev if anything changed since the dry run). Tokens are bound to the Garden, actor, operation and target ids/revisions and expire quickly; missing, invalid, expired or reused tokens fail with a structured error and nothing changes. Each target takes { id, expected_rev }.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        nodes: z
          .unknown()
          .describe("Array of cards to delete: { id, expected_rev } with expected_rev required."),
        dry_run: z
          .boolean()
          .optional()
          .describe(
            "true validates and returns a summary plus confirmation_token without deleting.",
          ),
        confirmation_token: z
          .string()
          .optional()
          .describe("Token from a dry_run call with the same nodes; required for the real delete."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, nodes, dry_run, confirmation_token }) =>
      runTool(async () => {
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        return deps.request(
          runtime,
          "POST",
          `/api/gardens/${encodeURIComponent(garden.id)}/deletions`,
          {
            operation: "delete_nodes",
            nodes,
            ...(dry_run !== undefined ? { dry_run } : {}),
            ...(confirmation_token !== undefined ? { confirmation_token } : {}),
          },
        );
      }),
  );
}
