import type { DiagramEdge, DiagramGraph, EdgeRouting, NodeShape } from "./diagrams";
import type { EdgeArrow, EdgeLine } from "./edges";

/** Escape a label for a double-quoted Mermaid string. */
function mermaidLabel(label: string): string {
  return label.replace(/\r?\n/g, " ").replace(/"/g, "#quot;");
}

/**
 * Mermaid link operator for an edge's style and arrow direction.
 * Dotted links use `-.` / `.-` cores; solids use `--`. Routing is canvas-only.
 */
export function edgeOperator(style: EdgeLine, arrow: EdgeArrow): string {
  if (style === "dashed") {
    if (arrow === "forward") return "-.->";
    if (arrow === "back") return "<-.-";
    if (arrow === "both") return "<-.->";
    return "-.-";
  }
  if (arrow === "forward") return "-->";
  if (arrow === "back") return "<--";
  if (arrow === "both") return "<-->";
  return "---";
}

function nodeDeclaration(shape: NodeShape, id: string, label: string): string {
  const text = `"${mermaidLabel(label)}"`;
  if (shape === "diamond") return `  ${id}{${text}}`;
  if (shape === "pill") return `  ${id}([${text}])`;
  return `  ${id}[${text}]`;
}

function edgeDeclaration(edge: DiagramEdge): string {
  const operator = edgeOperator(edge.style, edge.arrow);
  const label = edge.label ? `|"${mermaidLabel(edge.label)}"|` : "";
  return `  ${edge.from} ${edge.id}@${operator}${label} ${edge.to}`;
}

/**
 * Deterministic Mermaid flowchart projection of a diagram graph. GIF Decorations are
 * canvas-only: they add at most one trailing `%% gif` comment and never change semantics.
 */
export function generateMermaid(graph: DiagramGraph): string {
  const lines = ["flowchart TB"];
  for (const node of graph.nodes) lines.push(nodeDeclaration(node.shape, node.id, node.label));
  for (const edge of graph.edges) lines.push(edgeDeclaration(edge));
  const decorated = [
    ...graph.nodes
      .filter((node) => node.gifAssetId)
      .map((node) => `${node.id}: ${node.gifPlacement ?? "tile"}`),
    ...graph.edges
      .filter((edge) => edge.gifAssetId)
      .map((edge) => `${edge.id}: ${edge.gifPlacement ?? "midpoint"}`),
  ];
  if (decorated.length > 0) lines.push(`%% gif ${decorated.join(", ")}`);
  return lines.join("\n");
}

/** Re-exported routing type so callers can narrow the Mermaid projection docs. */
export type MermaidRouting = EdgeRouting;
