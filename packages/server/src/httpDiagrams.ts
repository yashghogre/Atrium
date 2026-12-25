import {
  addDiagramNodes,
  applyMermaid,
  assertGardenWritable,
  CardError,
  connectDiagramNodes,
  createDiagram,
  deleteDiagramElements,
  diagramExists,
  type DiagramDto,
  type GardenRecord,
  type GardenStore,
  getDiagram,
  iconDataForNames,
  importMermaid,
  layoutDiagram,
  listGardens,
  setDiagramTheme,
  updateDiagramEdges,
  updateDiagramNodes,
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
  type ScopedGarden,
  storeForGarden,
} from "./httpShared";

function findGardenForDiagram(
  ctx: DaemonContext,
  diagramRef: string,
  scope: ScopedGarden | null,
): { store: GardenStore; garden: GardenRecord } | null {
  if (scope) {
    return diagramExists(scope.store.database, diagramRef)
      ? { store: scope.store, garden: scope.garden }
      : null;
  }
  for (const garden of listGardens()) {
    const store = storeForGarden(ctx, garden);
    if (store && diagramExists(store.database, diagramRef)) return { store, garden };
  }
  return null;
}

interface DiagramElementDeleteBody {
  ids: string[];
  dry_run?: boolean;
  expected_rev?: number;
  confirmation_token?: string;
}

function parseElementDeleteBody(body: Record<string, unknown>): DiagramElementDeleteBody {
  const allowed = new Set(["ids", "dry_run", "expected_rev", "confirmation_token"]);
  const unknown = Object.keys(body).find((key) => !allowed.has(key));
  if (unknown) {
    throw new CardError(
      "invalid",
      `diagram element delete is invalid (unrecognized key: ${unknown}).`,
    );
  }
  if (
    !Array.isArray(body.ids) ||
    body.ids.length < 1 ||
    body.ids.length > 100 ||
    body.ids.some((id) => typeof id !== "string" || id.length === 0)
  ) {
    throw new CardError(
      "invalid",
      "diagram element delete is invalid (ids must be a non-empty array of strings).",
    );
  }
  if (body.dry_run !== undefined && typeof body.dry_run !== "boolean") {
    throw new CardError("invalid", "dry_run must be true or false.");
  }
  if (
    body.confirmation_token !== undefined &&
    (typeof body.confirmation_token !== "string" || body.confirmation_token.trim() === "")
  ) {
    throw new CardError("invalid", "confirmation_token must be a non-empty string.");
  }
  if (
    body.expected_rev !== undefined &&
    (typeof body.expected_rev !== "number" ||
      !Number.isInteger(body.expected_rev) ||
      body.expected_rev < 1)
  ) {
    throw new CardError("invalid", "expected_rev must be a positive integer.");
  }
  return {
    ids: body.ids as string[],
    ...(body.dry_run !== undefined ? { dry_run: body.dry_run as boolean } : {}),
    ...(body.expected_rev !== undefined ? { expected_rev: body.expected_rev as number } : {}),
    ...(body.confirmation_token !== undefined
      ? { confirmation_token: body.confirmation_token as string }
      : {}),
  };
}

function elementDeleteTargets(diagramId: string, ids: string[], expectedRev: number) {
  const uniqueIds = [...new Set(ids)].sort();
  return [
    { id: `diagram:${diagramId}`, expected_rev: expectedRev },
    ...uniqueIds.map((id) => ({ id: `element:${id}`, expected_rev: expectedRev })),
  ];
}

function iconNamesForDiagram(diagram: DiagramDto): string[] {
  return diagram.graph.nodes
    .map((node) => node.icon)
    .filter((icon): icon is string => typeof icon === "string");
}

function requireDiagramGarden(
  ctx: DaemonContext,
  diagramRef: string,
  scope: ScopedGarden | null,
): { store: GardenStore; garden: GardenRecord } {
  const match = findGardenForDiagram(ctx, diagramRef, scope);
  if (!match) throw new CardError("not_found", `Diagram ${diagramRef} was not found.`);
  return match;
}

/** Diagram routes: create a Diagram Card, read/mutate its native graph, Tidy layout. */
export async function handleDiagramRoute(
  ctx: DaemonContext,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method;
  try {
    const scope = scopedGarden(ctx, request);
    const importMatch = /^\/api\/boards\/([^/]+)\/diagrams\/import$/.exec(pathname);
    if (importMatch) {
      if (method !== "POST") {
        return jsonError(405, "method_not_allowed", "Only POST is supported.");
      }
      const boardId = decodePart(importMatch[1] as string);
      const body = await readJsonObject(request);
      const match = findGardenForBoard(ctx, boardId, scope);
      if (!match) throw new CardError("not_found", `Board ${boardId} was not found.`);
      const result = importMermaid(match.store.database, boardId, body, actorFromRequest(request));
      broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
      return json(
        {
          diagram: result.diagram,
          card: result.card,
          summary: result.summary,
          change_rev: result.change.rev,
        },
        201,
      );
    }

    const boardDiagramsMatch = /^\/api\/boards\/([^/]+)\/diagrams$/.exec(pathname);
    if (boardDiagramsMatch) {
      if (method !== "POST") {
        return jsonError(405, "method_not_allowed", "Only POST is supported.");
      }
      const boardId = decodePart(boardDiagramsMatch[1] as string);
      const body = await readJsonObject(request);
      const match = findGardenForBoard(ctx, boardId, scope);
      if (!match) throw new CardError("not_found", `Board ${boardId} was not found.`);
      const result = createDiagram(match.store.database, boardId, body, actorFromRequest(request));
      broadcastChange(ctx, match.garden.id, originFromRequest(request), result.event);
      return json(
        { diagram: result.diagram, card: result.card, change_rev: result.change.rev },
        201,
      );
    }

    const applyMatch = /^\/api\/diagrams\/([^/]+)\/mermaid$/.exec(pathname);
    if (applyMatch) {
      if (method !== "POST") {
        return jsonError(405, "method_not_allowed", "Only POST is supported.");
      }
      const diagramRef = decodePart(applyMatch[1] as string);
      const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
      const body = await readJsonObject(request);
      const result = applyMermaid(store.database, diagramRef, body, actorFromRequest(request));
      if (result.event && result.change) {
        broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      }
      return json({
        diagram: result.diagram,
        changed: result.changed,
        diff: result.diff,
        rev: result.diagram.rev,
        change_rev: result.change?.rev ?? null,
        summary: result.summary,
      });
    }

    const diagramMatch = /^\/api\/diagrams\/([^/]+)$/.exec(pathname);
    if (diagramMatch) {
      if (method !== "GET") {
        return jsonError(405, "method_not_allowed", "Only GET is supported.");
      }
      const diagramRef = decodePart(diagramMatch[1] as string);
      const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
      const diagram = getDiagram(store.database, diagramRef);
      if (!diagram) throw new CardError("not_found", `Diagram ${diagramRef} was not found.`);
      return json({
        diagram,
        garden_id: garden.id,
        icon_data: iconDataForNames(store.database, iconNamesForDiagram(diagram)),
      });
    }

    const themeMatch = /^\/api\/diagrams\/([^/]+)\/theme$/.exec(pathname);
    if (themeMatch) {
      if (method !== "PATCH" && method !== "POST" && method !== "PUT") {
        return jsonError(405, "method_not_allowed", "Use PATCH, POST or PUT.");
      }
      const diagramRef = decodePart(themeMatch[1] as string);
      const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
      const body = await readJsonObject(request);
      const result = setDiagramTheme(store.database, diagramRef, body, actorFromRequest(request));
      broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      return json({
        diagram: result.diagram,
        theme: result.theme,
        summary: result.summary,
        rev: result.diagram.rev,
        change_rev: result.change.rev,
      });
    }

    const nodesMatch = /^\/api\/diagrams\/([^/]+)\/nodes$/.exec(pathname);
    if (nodesMatch) {
      const diagramRef = decodePart(nodesMatch[1] as string);
      if (method === "POST") {
        const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
        const body = await readJsonObject(request);
        const result = addDiagramNodes(store.database, diagramRef, body, actorFromRequest(request));
        broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
        return json(
          {
            diagram: result.diagram,
            nodes: result.nodes,
            rev: result.diagram.rev,
            change_rev: result.change.rev,
          },
          201,
        );
      }
      if (method === "PATCH") {
        const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
        const body = await readJsonObject(request);
        const result = updateDiagramNodes(
          store.database,
          diagramRef,
          body,
          actorFromRequest(request),
        );
        broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
        return json({
          diagram: result.diagram,
          nodes: result.nodes,
          rev: result.diagram.rev,
          change_rev: result.change.rev,
        });
      }
      return jsonError(405, "method_not_allowed", "Use POST or PATCH.");
    }

    const edgesMatch = /^\/api\/diagrams\/([^/]+)\/edges$/.exec(pathname);
    if (edgesMatch) {
      const diagramRef = decodePart(edgesMatch[1] as string);
      if (method === "POST") {
        const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
        const body = await readJsonObject(request);
        const result = connectDiagramNodes(
          store.database,
          diagramRef,
          body,
          actorFromRequest(request),
        );
        broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
        return json(
          {
            diagram: result.diagram,
            edges: result.edges,
            rev: result.diagram.rev,
            change_rev: result.change.rev,
          },
          201,
        );
      }
      if (method === "PATCH") {
        const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
        const body = await readJsonObject(request);
        const result = updateDiagramEdges(
          store.database,
          diagramRef,
          body,
          actorFromRequest(request),
        );
        broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
        return json({
          diagram: result.diagram,
          edges: result.edges,
          rev: result.diagram.rev,
          change_rev: result.change.rev,
        });
      }
      return jsonError(405, "method_not_allowed", "Use POST or PATCH.");
    }

    const elementsMatch = /^\/api\/diagrams\/([^/]+)\/elements$/.exec(pathname);
    if (elementsMatch) {
      if (method !== "DELETE") {
        return jsonError(405, "method_not_allowed", "Only DELETE is supported.");
      }
      const diagramRef = decodePart(elementsMatch[1] as string);
      const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
      const actor = actorFromRequest(request);
      const actorKey = `${actor.kind}:${actor.label}`;
      assertGardenWritable(store.database);
      const body = parseElementDeleteBody(await readJsonObject(request));
      if (body.dry_run === true && body.confirmation_token !== undefined) {
        throw new CardError("invalid", "dry_run cannot be combined with confirmation_token.");
      }
      const coreBody = {
        ids: body.ids,
        ...(body.dry_run !== undefined ? { dry_run: body.dry_run } : {}),
        ...(body.expected_rev !== undefined ? { expected_rev: body.expected_rev } : {}),
      };
      if (body.dry_run === true) {
        const result = deleteDiagramElements(store.database, diagramRef, coreBody, actor);
        const binds = elementDeleteTargets(
          result.diagram.id,
          body.ids,
          body.expected_rev ?? result.diagram.rev,
        );
        const issued = ctx.confirmations.issue({
          gardenId: garden.id,
          actorKey,
          operation: "delete_diagram_elements",
          targets: binds,
        });
        return json({
          ok: true,
          dry_run: true,
          operation: "delete_diagram_elements",
          diagram: result.diagram,
          deleted: result.deleted,
          summary: result.summary,
          rev: result.diagram.rev,
          change_rev: null,
          confirmation_token: issued.token,
          expires_at: issued.expires_at,
        });
      }
      if (typeof body.confirmation_token !== "string") {
        throw new CardError(
          "invalid",
          "confirmation_token is required. Call again with dry_run: true to get a token.",
        );
      }
      const current = getDiagram(store.database, diagramRef);
      if (!current) throw new CardError("not_found", `Diagram ${diagramRef} was not found.`);
      const binds = elementDeleteTargets(current.id, body.ids, body.expected_rev ?? current.rev);
      const token = ctx.confirmations.verify(body.confirmation_token, {
        gardenId: garden.id,
        actorKey,
        operation: "delete_diagram_elements",
        targets: binds,
      });
      const result = deleteDiagramElements(store.database, diagramRef, coreBody, actor);
      ctx.confirmations.consume(token);
      if (result.event && result.change) {
        broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      }
      return json({
        ok: true,
        dry_run: false,
        operation: "delete_diagram_elements",
        diagram: result.diagram,
        deleted: result.deleted,
        summary: result.summary,
        rev: result.diagram.rev,
        change_rev: result.change?.rev ?? null,
      });
    }

    const layoutMatch = /^\/api\/diagrams\/([^/]+)\/layout$/.exec(pathname);
    if (layoutMatch) {
      if (method !== "POST") {
        return jsonError(405, "method_not_allowed", "Only POST is supported.");
      }
      const diagramRef = decodePart(layoutMatch[1] as string);
      const { store, garden } = requireDiagramGarden(ctx, diagramRef, scope);
      const body = await readJsonObject(request);
      const result = layoutDiagram(store.database, diagramRef, body, actorFromRequest(request));
      broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      return json({
        diagram: result.diagram,
        positions: result.positions,
        rev: result.diagram.rev,
        change_rev: result.change.rev,
      });
    }

    return null;
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
