import dagre from "@dagrejs/dagre";
import type { DiagramGraph } from "./diagrams";

export const LAYOUT_ALGORITHMS = ["dagre"] as const;
export type LayoutAlgorithm = (typeof LAYOUT_ALGORITHMS)[number];

export const LAYOUT_DIRECTIONS = ["TB", "TD", "LR", "BT", "RL"] as const;
export type LayoutDirection = (typeof LAYOUT_DIRECTIONS)[number];

export interface LayoutOptions {
  direction?: LayoutDirection;
  /** When given, only these nodes and edges between them are laid out. */
  scopeNodeIds?: string[];
  margin?: number;
  nodesep?: number;
  ranksep?: number;
}

export interface LayoutPosition {
  id: string;
  x: number;
  y: number;
  /** Present for group containers recomputed around their descendants. */
  w?: number;
  h?: number;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GROUP_PADDING = 28;

function parentGroupId(graph: DiagramGraph, nodeId: string): string | null {
  const node = graph.nodes.find((item) => item.id === nodeId);
  if (!node?.parentId) return null;
  const parent = graph.nodes.find((item) => item.id === node.parentId);
  return parent?.kind === "group" ? parent.id : null;
}

function groupDepth(graph: DiagramGraph, groupId: string): number {
  let depth = 0;
  const seen = new Set<string>([groupId]);
  let cursor = parentGroupId(graph, groupId);
  while (cursor && !seen.has(cursor)) {
    depth += 1;
    seen.add(cursor);
    cursor = parentGroupId(graph, cursor);
  }
  return depth;
}

function isDescendantOf(graph: DiagramGraph, nodeId: string, groupId: string): boolean {
  const seen = new Set<string>([nodeId]);
  let cursor = parentGroupId(graph, nodeId);
  while (cursor) {
    if (cursor === groupId) return true;
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    cursor = parentGroupId(graph, cursor);
  }
  return false;
}

/**
 * Deterministic dagre layout shared by the board UI and MCP tools.
 * Returns top-left positions for the laid-out nodes, preserving node sizes.
 * A scoped layout is anchored at the selection's current top-left corner.
 * Group containers are excluded from dagre and recomputed to wrap their descendants.
 */
export function layoutDiagramGraph(
  graph: DiagramGraph,
  options: LayoutOptions = {},
): LayoutPosition[] {
  const direction = options.direction === "TD" ? "TB" : (options.direction ?? "TB");
  const scope = options.scopeNodeIds ? new Set(options.scopeNodeIds) : null;
  const groupNodes = graph.nodes.filter((node) => node.kind === "group");
  const flowNodes = graph.nodes.filter((node) => node.kind !== "group");
  const nodes = scope ? flowNodes.filter((node) => scope.has(node.id)) : flowNodes;
  const positions = new Map<string, LayoutPosition>();

  if (nodes.length > 0) {
    const nodeIds = new Set(nodes.map((node) => node.id));
    const edges = graph.edges.filter(
      (edge) =>
        edge.from !== edge.to &&
        nodeIds.has(edge.from) &&
        nodeIds.has(edge.to) &&
        (!scope || (scope.has(edge.from) && scope.has(edge.to))),
    );

    const layout = new dagre.graphlib.Graph();
    layout.setGraph({
      rankdir: direction,
      nodesep: options.nodesep ?? 48,
      ranksep: options.ranksep ?? 64,
      marginx: 0,
      marginy: 0,
    });
    layout.setDefaultEdgeLabel(() => ({}));
    for (const node of nodes) layout.setNode(node.id, { width: node.w, height: node.h });
    for (const edge of edges) layout.setEdge(edge.from, edge.to);
    dagre.layout(layout);

    const raw = nodes.map((node) => {
      const placed = layout.node(node.id) as { x: number; y: number } | undefined;
      return {
        id: node.id,
        x: (placed?.x ?? node.x + node.w / 2) - node.w / 2,
        y: (placed?.y ?? node.y + node.h / 2) - node.h / 2,
      };
    });
    const minX = Math.min(...raw.map((item) => item.x));
    const minY = Math.min(...raw.map((item) => item.y));
    const margin = options.margin ?? 40;
    const anchorX = scope ? Math.min(...nodes.map((node) => node.x)) : margin;
    const anchorY = scope ? Math.min(...nodes.map((node) => node.y)) : margin;
    for (const item of raw) {
      positions.set(item.id, {
        id: item.id,
        x: Math.round(item.x - minX + anchorX),
        y: Math.round(item.y - minY + anchorY),
      });
    }
  }

  if (groupNodes.length > 0) {
    const ordered = groupNodes
      .map((node, index) => ({ node, index, depth: groupDepth(graph, node.id) }))
      .sort((left, right) => right.depth - left.depth || left.index - right.index);
    const boxes = new Map<string, Box>();
    const boxFor = (id: string): Box | null => {
      const groupBox = boxes.get(id);
      if (groupBox) return groupBox;
      const node = graph.nodes.find((item) => item.id === id);
      if (!node) return null;
      const position = positions.get(node.id);
      return {
        x: position?.x ?? node.x,
        y: position?.y ?? node.y,
        w: position?.w ?? node.w,
        h: position?.h ?? node.h,
      };
    };
    for (const { node } of ordered) {
      const descendants = graph.nodes.filter(
        (item) => item.id !== node.id && isDescendantOf(graph, item.id, node.id),
      );
      if (descendants.length === 0) {
        positions.set(node.id, { id: node.id, x: node.x, y: node.y, w: node.w, h: node.h });
        boxes.set(node.id, { x: node.x, y: node.y, w: node.w, h: node.h });
        continue;
      }
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const item of descendants) {
        const box = boxFor(item.id);
        if (!box) continue;
        minX = Math.min(minX, box.x);
        minY = Math.min(minY, box.y);
        maxX = Math.max(maxX, box.x + box.w);
        maxY = Math.max(maxY, box.y + box.h);
      }
      if (!Number.isFinite(minX) || !Number.isFinite(minY)) continue;
      const x = Math.round(minX - GROUP_PADDING);
      const y = Math.round(minY - GROUP_PADDING);
      const w = Math.round(maxX - minX + GROUP_PADDING * 2);
      const h = Math.round(maxY - minY + GROUP_PADDING * 2);
      const box = { x, y, w, h };
      boxes.set(node.id, box);
      positions.set(node.id, { id: node.id, ...box });
    }
  }

  return graph.nodes
    .map((node) => positions.get(node.id))
    .filter((position): position is LayoutPosition => position !== undefined);
}
