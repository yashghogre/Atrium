import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CardToolDeps } from "./mcpCards";
import { ToolError } from "./toolError";
import { runTool } from "./mcpTool";

/** Register the change log reader and agent undo tool. */
export function registerHistoryTools(server: McpServer, deps: CardToolDeps): void {
  server.registerTool(
    "changes_since",
    {
      title: "Changes since revision",
      description:
        "Read the Garden's change log after a change revision: each row has rev, actor (person or agent label), actor_kind, op, board_id, node_id, an invertible patch with before/after snapshots, created_at and reverted_by_rev. Use a change rev with revert_change to undo an agent batch.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to read instead of the Garden for the current project folder."),
        rev: z
          .unknown()
          .optional()
          .describe("Only changes after this change revision. Defaults to 0 (all changes)."),
        board_id: z.string().optional().describe("Optional Board id filter."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ garden_id, rev, board_id }) =>
      runTool(async () => {
        let since = 0;
        if (rev !== undefined) {
          if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) {
            throw new ToolError("invalid", "rev must be a non-negative integer change revision.");
          }
          since = rev;
        }
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        const params = new URLSearchParams({ since: String(since) });
        if (board_id) params.set("board_id", board_id);
        return deps.request(
          runtime,
          "GET",
          `/api/gardens/${encodeURIComponent(garden.id)}/changes?${params.toString()}`,
          undefined,
          garden.id,
        );
      }),
  );

  server.registerTool(
    "revert_change",
    {
      title: "Revert agent change",
      description:
        "Revert one change batch made by an agent, identified by its change revision from changes_since or a write result. Call with dry_run: true first: it validates the change, changes nothing, and returns a summary plus a single-use confirmation_token. Call again with the same rev and that confirmation_token to revert; invalid, expired, reused or mismatched tokens fail with a structured error and nothing changes. Only agent changes can be reverted; person and system changes fail with forbidden. The inverse runs in one transaction, bumps affected revisions, appends a new change row and marks the original reverted so it cannot be reverted twice. Fails with stale_rev if a later edit touched the same data.",
      inputSchema: {
        garden_id: z
          .string()
          .optional()
          .describe("Garden id to write instead of the Garden for the current project folder."),
        rev: z
          .unknown()
          .optional()
          .describe("Change revision to revert (positive integer, required)."),
        dry_run: z
          .boolean()
          .optional()
          .describe(
            "true validates and returns a summary plus confirmation_token without reverting.",
          ),
        confirmation_token: z
          .string()
          .optional()
          .describe("Token from a dry_run call with the same rev; required for the real revert."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ garden_id, rev, dry_run, confirmation_token }) =>
      runTool(async () => {
        if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 1) {
          throw new ToolError("invalid", "rev must be a positive integer change revision.");
        }
        const garden = deps.resolveGarden(garden_id);
        const runtime = await deps.connectDaemon();
        return deps.request(
          runtime,
          "POST",
          `/api/gardens/${encodeURIComponent(garden.id)}/changes/${rev}/revert`,
          {
            ...(dry_run !== undefined ? { dry_run } : {}),
            ...(confirmation_token !== undefined ? { confirmation_token } : {}),
          },
          garden.id,
        );
      }),
  );
}
