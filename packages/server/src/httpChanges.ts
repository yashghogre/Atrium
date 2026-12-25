import {
  assertGardenWritable,
  getGarden,
  HistoryError,
  listChanges,
  previewRevertChange,
  revertChange,
  undoPersonChange,
} from "@atrium/core";
import { ConfirmationError } from "./confirmations";
import { actorFromRequest, broadcastChange, originFromRequest } from "./events";
import type { DaemonContext } from "./http";
import { decodePart, errorResponse, json, jsonError, storeForGarden } from "./httpShared";

function parseNonNegativeInt(raw: string | null, name: string): number | undefined {
  if (raw === null || raw === "") return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new HistoryError("invalid", `${name} must be a non-negative integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new HistoryError("invalid", `${name} is out of range.`);
  }
  return value;
}

/** Change log reads plus the agent revert and person undo endpoints. */
export async function handleChangeRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const changesMatch = /^\/api\/gardens\/([^/]+)\/changes$/.exec(pathname);
    if (changesMatch) {
      if (method !== "GET") return jsonError(405, "method_not_allowed", "Use GET.");
      const gardenId = decodePart(changesMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      const since = parseNonNegativeInt(url.searchParams.get("since"), "since") ?? 0;
      const limit = parseNonNegativeInt(url.searchParams.get("limit"), "limit");
      if (limit !== undefined && (limit < 1 || limit > 1000)) {
        throw new HistoryError("invalid", "limit must be an integer from 1 to 1000.");
      }
      const boardId = url.searchParams.get("board_id") || undefined;
      const result = listChanges(store.database, { since, limit, board_id: boardId });
      return json({
        garden_id: garden.id,
        latest_rev: result.latest_rev,
        changes: result.changes,
      });
    }

    const undoMatch = /^\/api\/gardens\/([^/]+)\/undo$/.exec(pathname);
    if (undoMatch) {
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const gardenId = decodePart(undoMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      const result = undoPersonChange(store.database);
      broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      return json({
        ok: true,
        reverted_rev: result.reverted_rev,
        rev: result.change.rev,
        ids: result.ids,
        summary: result.summary,
        change: result.change,
      });
    }

    const revertMatch = /^\/api\/gardens\/([^/]+)\/changes\/([^/]+)\/revert$/.exec(pathname);
    if (revertMatch) {
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const gardenId = decodePart(revertMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      const rawRev = decodePart(revertMatch[2] as string);
      if (!/^\d+$/.test(rawRev)) {
        throw new HistoryError("invalid", "rev must be a positive integer change revision.");
      }
      assertGardenWritable(store.database);
      let body: Record<string, unknown> = {};
      const rawBody = await request.text();
      if (rawBody.trim() !== "") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          throw new HistoryError("invalid", "Request body must be a JSON object.");
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new HistoryError("invalid", "Request body must be a JSON object.");
        }
        body = parsed as Record<string, unknown>;
      }
      if (body.dry_run !== undefined && typeof body.dry_run !== "boolean") {
        throw new HistoryError("invalid", "dry_run must be true or false.");
      }
      if (
        body.confirmation_token !== undefined &&
        (typeof body.confirmation_token !== "string" || body.confirmation_token.trim() === "")
      ) {
        throw new HistoryError("invalid", "confirmation_token must be a non-empty string.");
      }
      const dryRun = body.dry_run === true;
      if (dryRun && body.confirmation_token !== undefined) {
        throw new HistoryError("invalid", "dry_run cannot be combined with confirmation_token.");
      }
      const actor = actorFromRequest(request);
      const actorKey = `${actor.kind}:${actor.label}`;
      const rev = Number(rawRev);
      if (dryRun) {
        const preview = previewRevertChange(store.database, rev);
        const issued = ctx.confirmations.issue({
          gardenId: garden.id,
          actorKey,
          operation: "revert_change",
          targets: preview.targets,
        });
        return json({
          ok: true,
          dry_run: true,
          operation: "revert_change",
          change_rev: preview.rev,
          would_revert: {
            rev: preview.rev,
            actor: preview.actor,
            actor_kind: preview.actor_kind,
            op: preview.op,
            ids: preview.ids,
          },
          ids: preview.ids,
          summary: preview.summary,
          confirmation_token: issued.token,
          expires_at: issued.expires_at,
        });
      }
      const preview = previewRevertChange(store.database, rev);
      if (typeof body.confirmation_token !== "string") {
        throw new ConfirmationError(
          "invalid",
          "confirmation_token is required. Call again with dry_run: true to get a token.",
        );
      }
      const token = ctx.confirmations.verify(body.confirmation_token, {
        gardenId: garden.id,
        actorKey,
        operation: "revert_change",
        targets: preview.targets,
      });
      const result = revertChange(store.database, rev, actor);
      ctx.confirmations.consume(token);
      broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      return json({
        ok: true,
        dry_run: false,
        operation: "revert_change",
        reverted_rev: result.reverted_rev,
        rev: result.change.rev,
        ids: result.ids,
        summary: result.summary,
        change: result.change,
      });
    }

    return null;
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
