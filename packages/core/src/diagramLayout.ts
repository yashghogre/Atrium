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
}

/**
 * Deterministic dagre layout shared by the board UI and MCP tools.
 * Returns top-left positions for the laid-out nodes, preserving node sizes.
 * A scoped layout is anchored at the selection's current top-left corner.
 */
export function layoutDiagramGraph(
  graph: DiagramGraph,
  options: LayoutOptions = {},
): LayoutPosition[] {
  const direction = options.direction === "TD" ? "TB" : (options.direction ?? "TB");
  const scope = options.scopeNodeIds ? new Set(options.scopeNodeIds) : null;
  const nodes = scope ? graph.nodes.filter((node) => scope.has(node.id)) : graph.nodes;
  if (nodes.length === 0) return [];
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
  return raw.map((item) => ({
    id: item.id,
    x: Math.round(item.x - minX + anchorX),
    y: Math.round(item.y - minY + anchorY),
  }));
}
