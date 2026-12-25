import { type DiagramTheme, styleColorValue, THEME_PRESET_COLORS } from "./diagramStyle";
import type { DiagramEdge, DiagramGraph, DiagramNode, EdgeRouting, NodeShape } from "./diagrams";
import type { EdgeArrow, EdgeLine } from "./edges";

/** Escape a label for a double-quoted Mermaid string (quotes and edge-label pipes included). */
function mermaidLabel(label: string): string {
  return label.replace(/\r?\n/g, " ").replace(/"/g, "#quot;").replace(/\|/g, "#124;");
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

function shapeDeclaration(shape: NodeShape, id: string, label: string): string {
  const text = `"${mermaidLabel(label)}"`;
  if (shape === "diamond") return `  ${id}{${text}}`;
  if (shape === "pill") return `  ${id}([${text}])`;
  if (shape === "cylinder") return `  ${id}@{ shape: cyl, label: ${text} }`;
  if (shape === "document") return `  ${id}@{ shape: doc, label: ${text} }`;
  if (shape === "cloud") return `  ${id}@{ shape: cloud, label: ${text} }`;
  return `  ${id}[${text}]`;
}

function noteText(node: DiagramNode): string {
  const label = node.label ?? "";
  const text = node.text ?? "";
  if (label && text && label !== text) return `${label}: ${text}`;
  return label || text;
}

function legendText(node: DiagramNode): string {
  const label = node.label ?? "";
  const items = node.items ?? [];
  const body = [items.join("; "), node.text ?? ""].filter((part) => part.length > 0).join("; ");
  if (label && body) return `${label}: ${body}`;
  return label || body;
}

/** The label Mermaid renders for a node, including the composed note/legend text. */
export function projectedNodeLabel(node: DiagramNode): string {
  if (node.kind === "legend") return legendText(node);
  if (node.kind === "note") return noteText(node);
  return node.label;
}

function standaloneDeclaration(node: DiagramNode): string {
  const label = `"${mermaidLabel(node.label)}"`;
  if (node.kind === "icon") {
    return `  ${node.id}@{ icon: "${mermaidLabel(node.icon ?? "")}", label: ${label}, h: ${Math.round(node.h)} }`;
  }
  if (node.kind === "legend") {
    return `  ${node.id}["${mermaidLabel(legendText(node))}"]`;
  }
  if (node.kind === "note") {
    return `  ${node.id}["${mermaidLabel(noteText(node))}"]`;
  }
  return shapeDeclaration(node.shape ?? "box", node.id, node.label);
}

function nodeStyleLine(node: DiagramNode): string | null {
  const style = node.style;
  if (!style || Object.keys(style).length === 0) return null;
  const parts: string[] = [];
  const fill = styleColorValue(style.fill);
  if (fill) parts.push(`fill:${fill}`);
  const stroke = styleColorValue(style.stroke);
  if (stroke) parts.push(`stroke:${stroke}`);
  const text = styleColorValue(style.text) ?? styleColorValue(style.color);
  if (text) parts.push(`color:${text}`);
  if (style.dashed === true) parts.push("stroke-dasharray:6 4");
  if (parts.length === 0) return null;
  return `style ${node.id} ${parts.join(",")}`;
}

function edgeStyleLine(edge: DiagramEdge, index: number): string | null {
  const override = edge.override;
  if (!override || Object.keys(override).length === 0) return null;
  const parts: string[] = [];
  const stroke = styleColorValue(override.stroke) ?? styleColorValue(override.color);
  if (stroke) parts.push(`stroke:${stroke}`);
  if (typeof override.width === "number" && Number.isFinite(override.width) && override.width > 0) {
    parts.push(`stroke-width:${override.width}px`);
  }
  if (parts.length === 0) return null;
  return `linkStyle ${index} ${parts.join(",")}`;
}

function nodeBlocks(graph: DiagramGraph): string[] {
  const lines: string[] = [];
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const childrenByParent = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (!node.parentId) continue;
    const list = childrenByParent.get(node.parentId) ?? [];
    list.push(node.id);
    childrenByParent.set(node.parentId, list);
  }
  const visited = new Set<string>();
  const parentOf = (node: DiagramNode): string | null => {
    if (!node.parentId || node.parentId === node.id) return null;
    const parent = nodeById.get(node.parentId);
    return parent && parent.kind === "group" ? parent.id : null;
  };
  const emit = (node: DiagramNode, depth: number): void => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const indent = "  ".repeat(depth);
    if (node.kind === "group") {
      const label = node.label ? `["${mermaidLabel(node.label)}"]` : "";
      lines.push(`${indent}subgraph ${node.id}${label}`);
      for (const childId of childrenByParent.get(node.id) ?? []) {
        const child = nodeById.get(childId);
        if (child) emit(child, depth + 1);
      }
      lines.push(`${indent}end`);
      return;
    }
    lines.push(`${indent}${standaloneDeclaration(node).trim()}`);
  };
  for (const node of graph.nodes) {
    if (parentOf(node)) continue;
    emit(node, 1);
  }
  // Groups in a stored cycle or with a non-group parent still export deterministically.
  for (const node of graph.nodes) {
    if (!visited.has(node.id)) emit(node, 1);
  }
  return lines;
}

function styleLines(graph: DiagramGraph, theme: DiagramTheme): string[] {
  const lines: string[] = [];
  const nodeIds = graph.nodes.map((node) => node.id);
  if (theme.preset && THEME_PRESET_COLORS[theme.preset]) {
    const colors = THEME_PRESET_COLORS[theme.preset];
    lines.push(
      `classDef ${theme.preset} fill:${colors.fill},stroke:${colors.stroke},color:${colors.color}`,
    );
    if (nodeIds.length > 0) lines.push(`class ${nodeIds.join(",")} ${theme.preset}`);
    lines.push(`linkStyle default stroke:${colors.stroke}`);
  }
  if (theme.typeface === "mono") {
    lines.push("classDef mono font-family:monospace");
    if (nodeIds.length > 0) lines.push(`class ${nodeIds.join(",")} mono`);
  } else if (theme.typeface === "rough") {
    lines.push("classDef rough font-family:cursive");
    if (nodeIds.length > 0) lines.push(`class ${nodeIds.join(",")} rough`);
  }
  for (const node of graph.nodes) {
    const line = nodeStyleLine(node);
    if (line) lines.push(line);
  }
  graph.edges.forEach((edge, index) => {
    const line = edgeStyleLine(edge, index);
    if (line) lines.push(line);
  });
  return lines;
}

/**
 * Deterministic Mermaid flowchart projection of a diagram graph with its theme and
 * overrides. GIF Decorations are canvas-only: they add at most one trailing `%% gif`
 * comment and never change semantics.
 */
export function generateMermaid(graph: DiagramGraph, theme: DiagramTheme = {}): string {
  const lines = ["flowchart TB", ...nodeBlocks(graph)];
  for (const edge of graph.edges) lines.push(edgeDeclaration(edge));
  lines.push(...styleLines(graph, theme));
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

function edgeDeclaration(edge: DiagramEdge): string {
  const operator = edgeOperator(edge.style, edge.arrow);
  const label = edge.label ? `|"${mermaidLabel(edge.label)}"|` : "";
  return `  ${edge.from} ${edge.id}@${operator}${label} ${edge.to}`;
}
export type MermaidRouting = EdgeRouting;
