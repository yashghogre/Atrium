import {
  assertGardenWritable,
  CardError,
  deleteCards,
  deleteEdges,
  getGarden,
  getGardenSettings,
  parseCardDeleteTargets,
  parseEdgeDeleteTargets,
  patchBoard,
  previewCardDeletes,
  previewEdgeDeletes,
  setGardenReadOnly,
} from "@atrium/core";
import { actorFromRequest, broadcastChange, originFromRequest } from "./events";
import type { DaemonContext } from "./http";
import {
  decodePart,
  errorResponse,
  findGardenForBoard,
  json,
  jsonError,
  readJsonObject,
  scopedGarden,
  storeForGarden,
} from "./httpShared";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Garden settings, two-step deletions and transactional board patches. */
export async function handleControlRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const settingsMatch = /^\/api\/gardens\/([^/]+)\/settings$/.exec(pathname);
    if (settingsMatch) {
      const gardenId = decodePart(settingsMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      if (method === "GET") {
        return json({ garden_id: garden.id, settings: getGardenSettings(store.database) });
      }
      if (method === "PUT") {
        const body = await readJsonObject(request);
        if (typeof body.read_only !== "boolean") {
          throw new CardError("invalid", "read_only must be true or false.");
        }
        const result = setGardenReadOnly(store.database, body.read_only, actorFromRequest(request));
        broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
        return json({
          garden_id: garden.id,
          settings: result.settings,
          change_rev: result.change.rev,
        });
      }
      return jsonError(405, "method_not_allowed", "Use GET or PUT.");
    }

    const deletionsMatch = /^\/api\/gardens\/([^/]+)\/deletions$/.exec(pathname);
    if (deletionsMatch) {
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const gardenId = decodePart(deletionsMatch[1] as string);
      const garden = getGarden(gardenId);
      if (!garden) return jsonError(404, "not_found", `Garden ${gardenId} is not registered.`);
      const store = storeForGarden(ctx, garden);
      if (!store) {
        return jsonError(404, "not_found", `Garden database is missing at ${garden.db_path}.`);
      }
      assertGardenWritable(store.database);
      const body = await readJsonObject(request);
      const operation = body.operation;
      if (operation !== "delete_nodes" && operation !== "delete_edges") {
        throw new CardError("invalid", "operation must be delete_nodes or delete_edges.");
      }
      if (body.dry_run !== undefined && typeof body.dry_run !== "boolean") {
        throw new CardError("invalid", "dry_run must be true or false.");
      }
      const dryRun = body.dry_run === true;
      if (dryRun && body.confirmation_token !== undefined) {
        throw new CardError("invalid", "dry_run cannot be combined with confirmation_token.");
      }
      const actor = actorFromRequest(request);
      if (dryRun) {
        const plan =
          operation === "delete_nodes"
            ? previewCardDeletes(store.database, body.nodes)
            : previewEdgeDeletes(store.database, body.edges);
        const issued = ctx.confirmations.issue({
          gardenId: garden.id,
          actorKey: `${actor.kind}:${actor.label}`,
          operation,
          targets: plan.targets,
        });
        return json({
          ok: true,
          dry_run: true,
          operation,
          ...plan,
          confirmation_token: issued.token,
          expires_at: issued.expires_at,
        });
      }
      const targets =
        operation === "delete_nodes"
          ? parseCardDeleteTargets(body.nodes)
          : parseEdgeDeleteTargets(body.edges);
      const token = ctx.confirmations.verify(body.confirmation_token, {
        gardenId: garden.id,
        actorKey: `${actor.kind}:${actor.label}`,
        operation,
        targets,
      });
      const result =
        operation === "delete_nodes"
          ? deleteCards(store.database, targets, actor)
          : deleteEdges(store.database, targets, actor);
      ctx.confirmations.consume(token);
      broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      return json({
        ok: true,
        operation,
        ids: result.ids,
        rev: result.change.rev,
        change_rev: result.change.rev,
        summary: result.summary,
      });
    }

    const patchMatch = /^\/api\/boards\/([^/]+)\/patch$/.exec(pathname);
    if (patchMatch) {
      if (method !== "POST") return jsonError(405, "method_not_allowed", "Use POST.");
      const boardId = decodePart(patchMatch[1] as string);
      const body = await readJsonObject(request);
      const scope = scopedGarden(ctx, request);
      const match = findGardenForBoard(ctx, boardId, scope);
      if (!match) throw new CardError("not_found", `Board ${boardId} was not found.`);
      assertGardenWritable(match.store.database);
      const ops = isPlainObject(body) ? body.ops : undefined;
      const result = patchBoard(
        match.store.database,
        boardId,
        { ops, expected_rev: body.expected_rev },
        actorFromRequest(request),
      );
      broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
      return json({
        ok: true,
        board_id: boardId,
        ids: result.ids,
        rev: result.change.rev,
        change_rev: result.change.rev,
        summary: result.summary,
      });
    }

    return null;
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
