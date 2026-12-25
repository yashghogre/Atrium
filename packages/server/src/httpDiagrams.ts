import { existsSync } from "node:fs";
import {
  addDiagramNodes,
  applyMermaid,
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
  openGardenStore,
  setDiagramTheme,
  updateDiagramEdges,
  updateDiagramNodes,
} from "@atrium/core";
import { actorFromRequest, broadcastChange, originFromRequest } from "./events";
import type { DaemonContext } from "./http";
import { cardErrorResponse, decodePart, findGardenForBoard, readJsonObject } from "./httpCards";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function findGardenForDiagram(
  ctx: DaemonContext,
  diagramRef: string,
): { store: GardenStore; garden: GardenRecord } | null {
  for (const garden of listGardens()) {
    if (!existsSync(garden.db_path)) continue;
    const key = `${garden.id}:${garden.db_path}`;
    let store = ctx.stores.get(key);
    if (!store) {
      store = openGardenStore(garden.db_path);
      ctx.stores.set(key, store);
    }
    if (diagramExists(store.database, diagramRef)) return { store, garden };
  }
  return null;
}

function iconNamesForDiagram(diagram: DiagramDto): string[] {
  return diagram.graph.nodes
    .map((node) => node.icon)
    .filter((icon): icon is string => typeof icon === "string");
}

function requireDiagramGarden(
  ctx: DaemonContext,
  diagramRef: string,
): { store: GardenStore; garden: GardenRecord } {
  const match = findGardenForDiagram(ctx, diagramRef);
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
    const importMatch = /^\/api\/boards\/([^/]+)\/diagrams\/import$/.exec(pathname);
    if (importMatch) {
      if (method !== "POST") {
        return jsonError(405, "method_not_allowed", "Only POST is supported.");
      }
      const boardId = decodePart(importMatch[1] as string);
      const body = await readJsonObject(request);
      const match = findGardenForBoard(ctx, boardId);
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
      const match = findGardenForBoard(ctx, boardId);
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
      const { store, garden } = requireDiagramGarden(ctx, diagramRef);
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
      const { store, garden } = requireDiagramGarden(ctx, diagramRef);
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
      const { store, garden } = requireDiagramGarden(ctx, diagramRef);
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
        const { store, garden } = requireDiagramGarden(ctx, diagramRef);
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
        const { store, garden } = requireDiagramGarden(ctx, diagramRef);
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
        const { store, garden } = requireDiagramGarden(ctx, diagramRef);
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
        const { store, garden } = requireDiagramGarden(ctx, diagramRef);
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
      const { store, garden } = requireDiagramGarden(ctx, diagramRef);
      const body = await readJsonObject(request);
      const result = deleteDiagramElements(
        store.database,
        diagramRef,
        body,
        actorFromRequest(request),
      );
      if (result.event && result.change) {
        broadcastChange(ctx, garden.id, originFromRequest(request), result.event);
      }
      return json({
        diagram: result.diagram,
        dry_run: result.dry_run,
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
      const { store, garden } = requireDiagramGarden(ctx, diagramRef);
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
    const response = cardErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
