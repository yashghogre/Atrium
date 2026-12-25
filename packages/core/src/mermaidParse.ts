import type { DiagramTheme, ThemePreset, ThemeTypeface } from "./diagramStyle";
import {
  ELEMENT_ID_RE,
  NODE_GIF_PLACEMENTS,
  NODE_SHAPES,
  type NodeShape,
  THEME_PRESETS,
  THEME_TYPEFACES,
} from "./diagrams";
import type { EdgeArrow, EdgeLine } from "./edges";

/** Native Mermaid types that import as editable diagrams. */
export const NATIVE_MERMAID_KINDS = ["flowchart", "architecture", "freeform"] as const;
/** Mermaid types that import as read-only rendered diagrams. */
export const READ_ONLY_MERMAID_KINDS = ["sequence", "er", "bpmn", "class"] as const;
export type DetectedMermaidKind =
  (typeof NATIVE_MERMAID_KINDS)[number] | (typeof READ_ONLY_MERMAID_KINDS)[number];

export type ParsedNodeKind = "shape" | "icon" | "group";

export interface ParsedMermaidNode {
  id: string;
  kind: ParsedNodeKind;
  shape?: NodeShape;
  icon?: string;
  label: string;
  parentId?: string;
  style?: Record<string, unknown>;
  iconHeight?: number;
  line: number;
}

export interface ParsedMermaidEdge {
  explicitId?: string;
  from: string;
  to: string;
  label: string;
  style: EdgeLine;
  arrow: EdgeArrow;
  line: number;
}

export interface ParsedEdgeOverride {
  stroke?: string;
  width?: number;
}

export interface ParsedMermaidFlowchart {
  diagramType: "flowchart" | "freeform" | "architecture";
  nodes: ParsedMermaidNode[];
  edges: ParsedMermaidEdge[];
  theme: DiagramTheme;
  linkStyles: Map<number, ParsedEdgeOverride>;
  gifPlacements: Map<string, string>;
}

export interface ClassifiedMermaid {
  type: DetectedMermaidKind;
  header: string;
  headerLine: number;
  marker?: "bpmn" | "freeform";
}

export class MermaidParseError extends Error {
  readonly line: number;

  constructor(message: string, line = 1) {
    super(`Line ${line}: ${message}`);
    this.name = "MermaidParseError";
    this.line = line;
  }
}

export function normalizeMermaidSource(source: string): string {
  return source.replace(/\r\n?/g, "\n").trim();
}

const FLOW_DIRECTIONS = new Set(["TB", "TD", "BT", "RL", "LR"]);
const RESERVED_NODE_IDS = new Set(["end"]);
const EDGE_OPERATORS: Array<{ token: string; style: EdgeLine; arrow: EdgeArrow }> = [
  { token: "<-.->", style: "dashed", arrow: "both" },
  { token: "-.->", style: "dashed", arrow: "forward" },
  { token: "<-.-", style: "dashed", arrow: "back" },
  { token: "-.-", style: "dashed", arrow: "none" },
  { token: "<-->", style: "solid", arrow: "both" },
  { token: "-->", style: "solid", arrow: "forward" },
  { token: "<--", style: "solid", arrow: "back" },
  { token: "---", style: "solid", arrow: "none" },
];

function unescapeLabel(value: string): string {
  return value
    .replaceAll("#quot;", '"')
    .replaceAll("#124;", "|")
    .replace(/&#124;/g, "|");
}

/** Find the closing | of an edge label, ignoring pipes inside a double-quoted label. */
function closingLabelPipe(raw: string): number {
  let inQuotes = false;
  for (let index = 1; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === "|" && !inQuotes) return index;
  }
  return -1;
}

function unquoteLabel(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return unescapeLabel(trimmed.slice(1, -1));
  }
  return unescapeLabel(trimmed);
}

function parseQuotedLabel(raw: string, line: number): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') !== trimmed.endsWith('"')) {
    throw new MermaidParseError("unterminated quoted label", line);
  }
  return unquoteLabel(trimmed);
}

function stripStatementEnd(line: string): string {
  const trimmed = line.trim();
  return trimmed.endsWith(";") ? trimmed.slice(0, -1).trimEnd() : trimmed;
}

function assertNodeId(id: string, line: number): void {
  if (!ELEMENT_ID_RE.test(id) || RESERVED_NODE_IDS.has(id.toLowerCase())) {
    throw new MermaidParseError(
      `node id "${id}" must start with a letter and use only letters, digits and underscores (and not be "end")`,
      line,
    );
  }
}

function assertEdgeId(id: string, line: number): void {
  if (!ELEMENT_ID_RE.test(id) || RESERVED_NODE_IDS.has(id.toLowerCase())) {
    throw new MermaidParseError(
      `edge id "${id}" must start with a letter and use only letters, digits and underscores (and not be "end")`,
      line,
    );
  }
}

function mapShape(raw: string, line: number): NodeShape {
  const value = raw.trim().toLowerCase();
  const aliases: Record<string, NodeShape> = {
    box: "box",
    rect: "box",
    rectangle: "box",
    square: "box",
    process: "box",
    diamond: "diamond",
    decision: "diamond",
    question: "diamond",
    pill: "pill",
    stadium: "pill",
    rounded: "pill",
    terminal: "pill",
    cyl: "cylinder",
    cylinder: "cylinder",
    database: "cylinder",
    db: "cylinder",
    doc: "document",
    document: "document",
    cloud: "cloud",
  };
  const shape = aliases[value];
  if (!shape || !(NODE_SHAPES as readonly string[]).includes(shape)) {
    throw new MermaidParseError(
      `unsupported shape "${raw}" (use box, diamond, pill, cylinder, document or cloud)`,
      line,
    );
  }
  return shape;
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  for (const char of text) {
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }
    if (char === separator && !inQuotes) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

interface ParsedAttributes {
  shape?: string;
  icon?: string;
  label?: string;
  height?: number;
}

function parseAttributes(inner: string, line: number): ParsedAttributes {
  const result: ParsedAttributes = {};
  for (const part of splitTopLevel(inner, ",")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const colon = trimmed.indexOf(":");
    if (colon < 0) {
      throw new MermaidParseError(`expected key: value in node attributes, got "${trimmed}"`, line);
    }
    const key = trimmed.slice(0, colon).trim().toLowerCase();
    const rawValue = trimmed.slice(colon + 1).trim();
    if (rawValue.length === 0) {
      throw new MermaidParseError(`attribute "${key}" is missing a value`, line);
    }
    const value = parseQuotedLabel(rawValue, line);
    if (key === "shape") result.shape = value;
    else if (key === "icon") result.icon = value;
    else if (key === "label") result.label = value;
    else if (key === "h") {
      const height = Number.parseFloat(value);
      if (!Number.isFinite(height) || height <= 0) {
        throw new MermaidParseError(`icon height "${value}" must be a positive number`, line);
      }
      result.height = height;
    }
  }
  return result;
}

interface NodeDeclaration {
  kind: ParsedNodeKind;
  shape?: NodeShape;
  icon?: string;
  label?: string;
  iconHeight?: number;
}

interface NodeRef {
  id: string;
  declaration?: NodeDeclaration;
}

/** Parse one node reference or declaration: `id`, `id["label"]`, `id{label}`, `id(["label"])`, `id@{ ... }`. */
function parseNodeRef(text: string, line: number): NodeRef {
  const trimmed = text.trim();
  const idMatch = /^([A-Za-z][A-Za-z0-9_]*)/.exec(trimmed);
  if (!idMatch) {
    throw new MermaidParseError(`expected a node id, got "${trimmed}"`, line);
  }
  const id = idMatch[1] as string;
  assertNodeId(id, line);
  const rest = trimmed.slice(id.length).trim();
  if (rest.length === 0) return { id };
  if (rest.startsWith("@{") && rest.endsWith("}")) {
    const attributes = parseAttributes(rest.slice(2, -1), line);
    const label = attributes.label ?? id;
    if (attributes.icon !== undefined) {
      return {
        id,
        declaration: {
          kind: "icon",
          icon: attributes.icon,
          label,
          ...(attributes.height !== undefined ? { iconHeight: Math.round(attributes.height) } : {}),
        },
      };
    }
    const shape = mapShape(attributes.shape ?? "box", line);
    return {
      id,
      declaration: {
        kind: "shape",
        shape,
        label,
        ...(attributes.height !== undefined ? { iconHeight: Math.round(attributes.height) } : {}),
      },
    };
  }
  if (rest.startsWith("([") && rest.endsWith("])")) {
    return {
      id,
      declaration: {
        kind: "shape",
        shape: "pill",
        label: parseQuotedLabel(rest.slice(2, -2), line),
      },
    };
  }
  if (rest.startsWith("((") && rest.endsWith("))")) {
    return {
      id,
      declaration: {
        kind: "shape",
        shape: "cylinder",
        label: parseQuotedLabel(rest.slice(2, -2), line),
      },
    };
  }
  if (rest.startsWith("[") && rest.endsWith("]")) {
    const inner = rest.slice(1, -1).trim();
    if (inner.startsWith("(") && inner.endsWith(")")) {
      return {
        id,
        declaration: {
          kind: "shape",
          shape: "cylinder",
          label: parseQuotedLabel(inner.slice(1, -1), line),
        },
      };
    }
    return {
      id,
      declaration: { kind: "shape", shape: "box", label: parseQuotedLabel(inner, line) },
    };
  }
  if (rest.startsWith("{") && rest.endsWith("}")) {
    return {
      id,
      declaration: {
        kind: "shape",
        shape: "diamond",
        label: parseQuotedLabel(rest.slice(1, -1), line),
      },
    };
  }
  if (rest.startsWith("(") && rest.endsWith(")")) {
    return {
      id,
      declaration: {
        kind: "shape",
        shape: "pill",
        label: parseQuotedLabel(rest.slice(1, -1), line),
      },
    };
  }
  throw new MermaidParseError(`unexpected text "${rest}" after node id ${id}`, line);
}

interface DetectedOperator {
  index: number;
  token: string;
  style: EdgeLine;
  arrow: EdgeArrow;
}

function findEdgeOperator(line: string): DetectedOperator | null {
  let depth = 0;
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] as string;
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (char === "[" || char === "{" || char === "(") {
      depth += 1;
      continue;
    }
    if (char === "]" || char === "}" || char === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) continue;
    for (const operator of EDGE_OPERATORS) {
      if (line.startsWith(operator.token, index)) {
        return {
          index,
          token: operator.token,
          style: operator.style,
          arrow: operator.arrow,
        };
      }
    }
  }
  return null;
}

function parseCssProps(props: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of splitTopLevel(props, ",")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (key.length > 0 && value.length > 0) result[key] = value;
  }
  return result;
}

function parseNodeStyle(props: string): Record<string, unknown> {
  const css = parseCssProps(props);
  const style: Record<string, unknown> = {};
  if (css.fill !== undefined) style.fill = css.fill;
  if (css.stroke !== undefined) style.stroke = css.stroke;
  if (css.color !== undefined) style.color = css.color;
  if (css["stroke-dasharray"] !== undefined && css["stroke-dasharray"] !== "none") {
    style.dashed = true;
  }
  return style;
}

function parseEdgeOverride(props: string, line: number): ParsedEdgeOverride {
  const css = parseCssProps(props);
  const result: ParsedEdgeOverride = {};
  const stroke = css.stroke ?? css.color;
  if (stroke !== undefined) result.stroke = stroke;
  if (css["stroke-width"] !== undefined) {
    const width = Number.parseFloat(css["stroke-width"]);
    if (!Number.isFinite(width) || width <= 0) {
      throw new MermaidParseError(`stroke-width "${css["stroke-width"]}" must be positive`, line);
    }
    result.width = width;
  }
  return result;
}

function parseGifComment(rest: string, line: number, placements: Map<string, string>): void {
  const body = rest.trim();
  if (body.length === 0) return;
  for (const entry of splitTopLevel(body, ",")) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    const colon = trimmed.indexOf(":");
    if (colon < 0) {
      throw new MermaidParseError(
        `expected "id: placement" in %% gif comment, got "${trimmed}"`,
        line,
      );
    }
    const id = trimmed.slice(0, colon).trim();
    const placement = trimmed.slice(colon + 1).trim();
    if (!ELEMENT_ID_RE.test(id)) {
      throw new MermaidParseError(`invalid id "${id}" in %% gif comment`, line);
    }
    const allowed = [...NODE_GIF_PLACEMENTS, "midpoint", "head"];
    if (!allowed.includes(placement)) {
      throw new MermaidParseError(
        `unknown GIF placement "${placement}" (use tile, background, midpoint or head)`,
        line,
      );
    }
    placements.set(id, placement);
  }
}

/** Detect the Mermaid diagram type and header from source text. */
export function classifyMermaidSource(source: string): ClassifiedMermaid {
  const normalized = normalizeMermaidSource(source);
  if (normalized.length === 0) throw new MermaidParseError("Source is empty.", 1);
  const lines = normalized.split("\n");
  let marker: "bpmn" | "freeform" | undefined;
  let headerIndex = -1;
  let headerText = "";
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] as string).trim();
    if (trimmed.length === 0) continue;
    if (trimmed.startsWith("%%")) {
      if (/^%%\s*bpmn\b/i.test(trimmed)) {
        if (marker !== undefined) {
          throw new MermaidParseError("duplicate diagram marker comment", index + 1);
        }
        marker = "bpmn";
      } else if (/^%%\s*freeform\b/i.test(trimmed)) {
        if (marker !== undefined) {
          throw new MermaidParseError("duplicate diagram marker comment", index + 1);
        }
        marker = "freeform";
      }
      continue;
    }
    headerIndex = index;
    headerText = trimmed;
    break;
  }
  if (headerIndex < 0) throw new MermaidParseError("Missing Mermaid diagram header.", 1);
  const headerLine = headerIndex + 1;
  const tokens = headerText.split(/\s+/);
  const first = (tokens[0] ?? "").toLowerCase();
  let type: DetectedMermaidKind;
  if (first === "flowchart" || first === "graph") {
    if (tokens.length > 2) {
      throw new MermaidParseError(`invalid ${first} header "${headerText}"`, headerLine);
    }
    if (tokens.length === 2 && !FLOW_DIRECTIONS.has(tokens[1] as string)) {
      throw new MermaidParseError(
        `invalid flowchart direction "${tokens[1]}" (use TB, TD, BT, RL or LR)`,
        headerLine,
      );
    }
    type = "flowchart";
  } else if (first === "architecture-beta" || first === "architecture") {
    if (tokens.length > 1) {
      throw new MermaidParseError(`invalid architecture header "${headerText}"`, headerLine);
    }
    type = "architecture";
  } else if (first === "sequencediagram") {
    if (tokens.length > 1) {
      throw new MermaidParseError(`invalid sequenceDiagram header "${headerText}"`, headerLine);
    }
    type = "sequence";
  } else if (first === "erdiagram") {
    if (tokens.length > 1) {
      throw new MermaidParseError(`invalid erDiagram header "${headerText}"`, headerLine);
    }
    type = "er";
  } else if (first === "classdiagram" || first === "classdiagram-v2") {
    if (tokens.length > 1) {
      throw new MermaidParseError(`invalid classDiagram header "${headerText}"`, headerLine);
    }
    type = "class";
  } else {
    throw new MermaidParseError(
      `unsupported or missing Mermaid diagram header "${tokens[0] ?? ""}" (use flowchart, graph, architecture-beta, sequenceDiagram, erDiagram, classDiagram, or a %% bpmn marker)`,
      headerLine,
    );
  }
  if (marker === "bpmn") {
    if (first !== "flowchart" && first !== "graph") {
      throw new MermaidParseError(
        "the %% bpmn marker must be followed by a flowchart or graph diagram",
        headerLine,
      );
    }
    type = "bpmn";
  } else if (marker === "freeform") {
    if (first !== "flowchart" && first !== "graph") {
      throw new MermaidParseError(
        "the %% freeform marker must be followed by a flowchart or graph diagram",
        headerLine,
      );
    }
    type = "freeform";
  }
  return { type, header: first, headerLine, marker };
}

/** Validate read-only Mermaid source has a header and at least one content line. */
export function validateReadOnlyMermaid(source: string, classified: ClassifiedMermaid): void {
  const lines = normalizeMermaidSource(source).split("\n");
  for (let index = classified.headerLine; index < lines.length; index += 1) {
    const trimmed = (lines[index] as string).trim();
    if (trimmed.length === 0 || trimmed.startsWith("%%")) continue;
    return;
  }
  throw new MermaidParseError(
    `${classified.type} diagram has no content after its header`,
    classified.headerLine,
  );
}

interface ParseContext {
  nodes: ParsedMermaidNode[];
  byId: Map<string, ParsedMermaidNode>;
  edges: ParsedMermaidEdge[];
  explicitEdgeIds: Set<string>;
  placements: Map<string, string>;
}

function newContext(): ParseContext {
  return {
    nodes: [],
    byId: new Map(),
    edges: [],
    explicitEdgeIds: new Set(),
    placements: new Map(),
  };
}

function declareNode(
  ctx: ParseContext,
  id: string,
  declaration: NodeDeclaration,
  line: number,
  parentId?: string,
): void {
  const existing = ctx.byId.get(id);
  if (existing) {
    if (existing.kind === "group" || declaration.kind === "group") {
      if (existing.kind !== "group" || declaration.kind !== "group") {
        throw new MermaidParseError(`node id "${id}" is used as both a subgraph and a node`, line);
      }
      existing.label = declaration.label ?? existing.label;
      return;
    }
    existing.kind = declaration.kind;
    existing.label = declaration.label ?? existing.label;
    if (declaration.kind === "icon") {
      existing.icon = declaration.icon;
      delete existing.shape;
      if (declaration.iconHeight !== undefined) existing.iconHeight = declaration.iconHeight;
    } else {
      existing.shape = declaration.shape ?? "box";
      delete existing.icon;
      existing.iconHeight = declaration.iconHeight;
    }
    if (parentId) existing.parentId = parentId;
    return;
  }
  const node: ParsedMermaidNode = {
    id,
    kind: declaration.kind,
    label: declaration.label ?? id,
    line,
  };
  if (declaration.kind === "icon") {
    node.icon = declaration.icon;
    if (declaration.iconHeight !== undefined) node.iconHeight = declaration.iconHeight;
  } else if (declaration.kind === "shape") {
    node.shape = declaration.shape ?? "box";
  }
  if (parentId && declaration.kind !== "group") node.parentId = parentId;
  ctx.nodes.push(node);
  ctx.byId.set(id, node);
}

function ensureImplicitNode(ctx: ParseContext, id: string, line: number, parentId?: string): void {
  const existing = ctx.byId.get(id);
  if (existing) {
    if (parentId && existing.kind !== "group") existing.parentId = parentId;
    return;
  }
  const node: ParsedMermaidNode = { id, kind: "shape", shape: "box", label: id, line };
  if (parentId) node.parentId = parentId;
  ctx.nodes.push(node);
  ctx.byId.set(id, node);
}

function applyNodeRef(ctx: ParseContext, ref: NodeRef, line: number, parentId?: string): string {
  if (ref.declaration) declareNode(ctx, ref.id, ref.declaration, line, parentId);
  else ensureImplicitNode(ctx, ref.id, line, parentId);
  return ref.id;
}

interface PendingStyle {
  id: string;
  props: string;
  line: number;
}

interface PendingLinkStyle {
  index: number;
  props: string;
  line: number;
}

function parseFlowchartBody(source: string, classified: ClassifiedMermaid): ParsedMermaidFlowchart {
  const lines = normalizeMermaidSource(source).split("\n");
  const ctx = newContext();
  const groupStack: string[] = [];
  const pendingStyles: PendingStyle[] = [];
  const pendingLinkStyles: PendingLinkStyle[] = [];
  const classDefs = new Set<string>();
  const classAssignments = new Set<string>();
  const theme: DiagramTheme = {};

  for (let index = classified.headerLine; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const raw = lines[index] as string;
    const trimmed = stripStatementEnd(raw);
    if (trimmed.length === 0) continue;
    if (trimmed.startsWith("%%")) {
      const gifMatch = /^%%\s*gif\b(.*)$/i.exec(trimmed);
      if (gifMatch) parseGifComment(gifMatch[1] ?? "", lineNumber, ctx.placements);
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (trimmed === "end" || lower === "end") {
      if (groupStack.length === 0) {
        throw new MermaidParseError("end without a matching subgraph", lineNumber);
      }
      groupStack.pop();
      continue;
    }
    if (trimmed.startsWith("subgraph") && /^subgraph(\s|$)/i.test(trimmed)) {
      const rest = trimmed.slice("subgraph".length).trim();
      let id: string;
      let label: string;
      const explicit = /^([A-Za-z][A-Za-z0-9_]*)\s*\[([\s\S]*)\]$/.exec(rest);
      if (explicit) {
        id = explicit[1] as string;
        label = parseQuotedLabel(explicit[2] ?? "", lineNumber);
      } else if (/^[A-Za-z][A-Za-z0-9_]*$/.test(rest)) {
        id = rest;
        label = "";
      } else {
        let slug = rest
          .replace(/^"|"$/g, "")
          .replace(/[^A-Za-z0-9_]+/g, "_")
          .replace(/^_+|_+$/g, "");
        if (slug.length === 0) slug = "group";
        if (!/^[A-Za-z]/.test(slug)) slug = `g_${slug}`;
        const base = slug.slice(0, 56);
        id = base;
        let suffix = 2;
        while (ctx.byId.has(id)) {
          id = `${base}_${suffix}`;
          suffix += 1;
        }
        label = unquoteLabel(rest);
      }
      assertNodeId(id, lineNumber);
      const existing = ctx.byId.get(id);
      if (existing && existing.kind !== "group") {
        throw new MermaidParseError(`subgraph id "${id}" is already used by a node`, lineNumber);
      }
      declareNode(ctx, id, { kind: "group", label }, lineNumber);
      const group = ctx.byId.get(id) as ParsedMermaidNode;
      const parentId = groupStack[groupStack.length - 1];
      if (parentId) group.parentId = parentId;
      else delete group.parentId;
      groupStack.push(id);
      continue;
    }
    if (/^direction\s+\S+$/i.test(trimmed)) continue;
    if (trimmed.startsWith("classDef ")) {
      const rest = trimmed.slice("classDef".length).trim();
      const name = rest.split(/\s+/)[0] ?? "";
      if (name.length > 0) classDefs.add(name);
      continue;
    }
    if (/^class\s+/i.test(trimmed)) {
      const rest = trimmed.slice("class".length).trim();
      const parts = rest.split(/\s+/);
      if (parts.length >= 2) {
        for (const name of (parts[parts.length - 1] ?? "").split(",")) {
          const trimmedName = name.trim();
          if (trimmedName.length > 0) classAssignments.add(trimmedName);
        }
      }
      continue;
    }
    if (trimmed.startsWith("style ")) {
      const rest = trimmed.slice("style".length).trim();
      const space = rest.search(/\s/);
      if (space < 0) {
        throw new MermaidParseError(`style statement is missing properties`, lineNumber);
      }
      const id = rest.slice(0, space);
      assertNodeId(id, lineNumber);
      pendingStyles.push({ id, props: rest.slice(space + 1).trim(), line: lineNumber });
      continue;
    }
    if (trimmed.startsWith("linkStyle ")) {
      const rest = trimmed.slice("linkStyle".length).trim();
      const space = rest.search(/\s/);
      const target = space < 0 ? "" : rest.slice(0, space);
      const props = space < 0 ? "" : rest.slice(space + 1).trim();
      if (target === "default") continue;
      if (!/^\d+$/.test(target)) {
        throw new MermaidParseError(`invalid linkStyle target "${target}"`, lineNumber);
      }
      pendingLinkStyles.push({ index: Number(target), props, line: lineNumber });
      continue;
    }
    if (/^click\s+/i.test(trimmed) || /^acc(Title|Descr)/i.test(trimmed)) continue;

    const currentGroup = groupStack[groupStack.length - 1];
    const operator = findEdgeOperator(trimmed);
    if (operator) {
      let left = trimmed.slice(0, operator.index).trim();
      const rightRaw = trimmed.slice(operator.index + operator.token.length).trim();
      let explicitId: string | undefined;
      const idMatch = /\s+([A-Za-z][A-Za-z0-9_]*)@$/.exec(left);
      if (idMatch) {
        explicitId = idMatch[1] as string;
        assertEdgeId(explicitId, lineNumber);
        left = left.slice(0, idMatch.index).trim();
      }
      if (left.length === 0) {
        throw new MermaidParseError("edge is missing its source node", lineNumber);
      }
      let label = "";
      let right = rightRaw;
      if (rightRaw.startsWith("|")) {
        const close = closingLabelPipe(rightRaw);
        if (close < 0) {
          throw new MermaidParseError("edge label is missing its closing |", lineNumber);
        }
        label = parseQuotedLabel(rightRaw.slice(1, close), lineNumber);
        right = rightRaw.slice(close + 1).trim();
      }
      if (right.length === 0) {
        throw new MermaidParseError("edge is missing its target node", lineNumber);
      }
      const from = applyNodeRef(ctx, parseNodeRef(left, lineNumber), lineNumber, currentGroup);
      const to = applyNodeRef(ctx, parseNodeRef(right, lineNumber), lineNumber, currentGroup);
      if (explicitId !== undefined) {
        if (ctx.explicitEdgeIds.has(explicitId)) {
          throw new MermaidParseError(`duplicate edge id "${explicitId}"`, lineNumber);
        }
        ctx.explicitEdgeIds.add(explicitId);
      }
      ctx.edges.push({
        ...(explicitId !== undefined ? { explicitId } : {}),
        from,
        to,
        label,
        style: operator.style,
        arrow: operator.arrow,
        line: lineNumber,
      });
      continue;
    }

    const ref = parseNodeRef(trimmed, lineNumber);
    if (ref.declaration) declareNode(ctx, ref.id, ref.declaration, lineNumber, currentGroup);
    else ensureImplicitNode(ctx, ref.id, lineNumber, currentGroup);
  }

  if (groupStack.length > 0) {
    const unclosed = groupStack[groupStack.length - 1] as string;
    throw new MermaidParseError(`subgraph "${unclosed}" is missing its end`, lines.length);
  }

  for (const id of ctx.explicitEdgeIds) {
    if (ctx.byId.has(id)) {
      const edge = ctx.edges.find((item) => item.explicitId === id);
      throw new MermaidParseError(`edge id "${id}" conflicts with a node id`, edge?.line ?? 1);
    }
  }

  for (const pending of pendingStyles) {
    const node = ctx.byId.get(pending.id);
    if (!node) {
      throw new MermaidParseError(`style refers to unknown node "${pending.id}"`, pending.line);
    }
    const parsedStyle = parseNodeStyle(pending.props);
    node.style = { ...(node.style ?? {}), ...parsedStyle };
  }

  const linkStyles = new Map<number, ParsedEdgeOverride>();
  for (const pending of pendingLinkStyles) {
    if (pending.index >= ctx.edges.length) {
      throw new MermaidParseError(
        `linkStyle ${pending.index} refers to a missing edge (the diagram has ${ctx.edges.length})`,
        pending.line,
      );
    }
    linkStyles.set(pending.index, parseEdgeOverride(pending.props, pending.line));
  }

  let preset: ThemePreset | undefined;
  for (const candidate of THEME_PRESETS) {
    if (classAssignments.has(candidate)) preset = candidate;
  }
  if (!preset) {
    for (const candidate of THEME_PRESETS) {
      if (classDefs.has(candidate)) preset = candidate;
    }
  }
  if (preset) theme.preset = preset;
  let typeface: ThemeTypeface | undefined;
  for (const candidate of THEME_TYPEFACES) {
    if (classAssignments.has(candidate)) typeface = candidate;
  }
  if (!typeface) {
    for (const candidate of THEME_TYPEFACES) {
      if (classDefs.has(candidate)) typeface = candidate;
    }
  }
  if (typeface) theme.typeface = typeface;

  return {
    diagramType: classified.type === "freeform" ? "freeform" : "flowchart",
    nodes: ctx.nodes,
    edges: ctx.edges,
    theme,
    linkStyles,
    gifPlacements: ctx.placements,
  };
}

interface ArchNodeDeclaration {
  id: string;
  kind: "group" | "service";
  label: string;
  parentId?: string;
}

const ARCH_EDGE_PATTERN = /^(.+?)\s*(<-->|-->|<--|--)\s*(.+)$/;

function parseArchitectureBody(
  source: string,
  classified: ClassifiedMermaid,
): ParsedMermaidFlowchart {
  const lines = normalizeMermaidSource(source).split("\n");
  const ctx = newContext();
  const linkStyles = new Map<number, ParsedEdgeOverride>();
  const placements = new Map<string, string>();

  function declare(node: ArchNodeDeclaration, line: number): void {
    const existing = ctx.byId.get(node.id);
    if (existing) {
      if ((existing.kind === "group") !== (node.kind === "group")) {
        throw new MermaidParseError(`id "${node.id}" is used as both a group and a service`, line);
      }
      existing.label = node.label;
      if (node.kind === "service") {
        existing.kind = "shape";
        existing.shape = "box";
      }
      if (node.parentId) existing.parentId = node.parentId;
      return;
    }
    const parsed: ParsedMermaidNode =
      node.kind === "group"
        ? { id: node.id, kind: "group", label: node.label, line }
        : { id: node.id, kind: "shape", shape: "box", label: node.label, line };
    if (node.parentId) parsed.parentId = node.parentId;
    ctx.nodes.push(parsed);
    ctx.byId.set(node.id, parsed);
  }

  function parseEndpoint(raw: string, line: number): string {
    const text = raw
      .trim()
      .replace(/\{[^}]*\}/g, "")
      .trim();
    const id = text
      .split(":")
      .map((part) => part.trim())
      .find((part) => part.length > 0 && !(part.length === 1 && "LRBT".includes(part)));
    if (!id) {
      throw new MermaidParseError(`invalid architecture edge endpoint "${raw.trim()}"`, line);
    }
    assertNodeId(id, line);
    if (!ctx.byId.has(id)) {
      throw new MermaidParseError(`architecture edge refers to unknown node "${id}"`, line);
    }
    return id;
  }

  for (let index = classified.headerLine; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const trimmed = stripStatementEnd(lines[index] as string);
    if (trimmed.length === 0 || trimmed.startsWith("%%")) continue;
    if (/^group\s+/i.test(trimmed)) {
      const match =
        /^group\s+([A-Za-z][A-Za-z0-9_]*)(?:\([^)]*\))?(?:\[([^\]]*)\])?(?:\s+in\s+([A-Za-z][A-Za-z0-9_]*))?$/i.exec(
          trimmed,
        );
      if (!match) throw new MermaidParseError(`invalid group declaration "${trimmed}"`, lineNumber);
      const id = match[1] as string;
      assertNodeId(id, lineNumber);
      declare(
        {
          id,
          kind: "group",
          label: unquoteLabel(match[2] ?? id) || id,
          ...(match[3] ? { parentId: match[3] } : {}),
        },
        lineNumber,
      );
      continue;
    }
    if (/^service\s+/i.test(trimmed)) {
      const match =
        /^service\s+([A-Za-z][A-Za-z0-9_]*)(?:\([^)]*\))?(?:\[([^\]]*)\])?(?:\s+in\s+([A-Za-z][A-Za-z0-9_]*))?$/i.exec(
          trimmed,
        );
      if (!match) {
        throw new MermaidParseError(`invalid service declaration "${trimmed}"`, lineNumber);
      }
      const id = match[1] as string;
      assertNodeId(id, lineNumber);
      declare(
        {
          id,
          kind: "service",
          label: unquoteLabel(match[2] ?? id) || id,
          ...(match[3] ? { parentId: match[3] } : {}),
        },
        lineNumber,
      );
      continue;
    }
    const arrow = ARCH_EDGE_PATTERN.exec(trimmed);
    if (arrow) {
      const left = arrow[1] as string;
      const token = arrow[2] as string;
      const right = arrow[3] as string;
      const from = parseEndpoint(left, lineNumber);
      const to = parseEndpoint(right, lineNumber);
      const arrowKind: EdgeArrow =
        token === "<-->" ? "both" : token === "<--" ? "back" : token === "--" ? "none" : "forward";
      ctx.edges.push({
        from,
        to,
        label: "",
        style: "solid",
        arrow: arrowKind,
        line: lineNumber,
      });
      continue;
    }
    throw new MermaidParseError(`unsupported architecture statement "${trimmed}"`, lineNumber);
  }

  for (const node of ctx.nodes) {
    if (node.parentId && !ctx.byId.has(node.parentId)) {
      throw new MermaidParseError(
        `node "${node.id}" is declared in unknown group "${node.parentId}"`,
        node.line,
      );
    }
  }
  return {
    diagramType: "architecture",
    nodes: ctx.nodes,
    edges: ctx.edges,
    theme: {},
    linkStyles,
    gifPlacements: placements,
  };
}

/**
 * Parse Mermaid source that should become a native diagram graph. Read-only
 * Mermaid types are rejected; use classifyMermaidSource for imports.
 */
export function parseNativeMermaid(source: string): ParsedMermaidFlowchart {
  const classified = classifyMermaidSource(source);
  if (classified.type === "bpmn") {
    throw new MermaidParseError(
      "read-only Mermaid type bpmn cannot be applied to a native diagram; import it instead",
      classified.headerLine,
    );
  }
  if (classified.type === "sequence" || classified.type === "er" || classified.type === "class") {
    throw new MermaidParseError(
      `read-only Mermaid type ${classified.type} cannot be applied to a native diagram; import it instead`,
      classified.headerLine,
    );
  }
  if (classified.type === "architecture") {
    return parseArchitectureBody(source, classified);
  }
  const parsed = parseFlowchartBody(source, classified);
  parsed.diagramType = classified.type === "freeform" ? "freeform" : "flowchart";
  return parsed;
}
