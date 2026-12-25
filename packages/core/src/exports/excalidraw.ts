import type { CardDto } from "../cards";
import type { DiagramNode } from "../diagrams";
import {
  diagramPaletteFor,
  styleColorValue,
  type DiagramPalette,
  type DiagramTheme,
} from "../diagramStyle";
import { renderEdgeGeometry } from "../diagramRender";
import type { EdgeDto } from "../edges";
import type { ExportBoard, ExportDiagram, ExportGardenSnapshot } from "./collect";
import { boardGroupLabel, layoutBoardPlacements } from "./layout";

export interface ExcalidrawDocument {
  type: "excalidraw";
  version: 2;
  source: string;
  elements: Array<Record<string, unknown>>;
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

const UPDATED = 1704067200000;
const FONT_HAND = 1;
const FONT_SANS = 2;
const FONT_CODE = 3;
const CARD_BG = "#1b2330";
const CARD_STROKE = "#2a3648";
const CARD_TEXT = "#eef2f8";
const CARD_MUTED = "#9aa6b8";
const ACCENTS: Record<string, string> = {
  green: "#8ce99a",
  blue: "#7fb8ff",
  violet: "#c8b8ff",
  amber: "#f0c56b",
  rose: "#f08bb5",
};

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seedFor(id: string): number {
  return (hashString(id) % 2_000_000_000) + 1;
}

function nonceFor(id: string): number {
  return (hashString(`nonce:${id}`) % 2_000_000_000) + 1;
}

interface BaseInit {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  strokeColor?: string;
  backgroundColor?: string;
  strokeWidth?: number;
  strokeStyle?: "solid" | "dashed" | "dotted";
  roughness?: number;
  opacity?: number;
  roundness?: { type: number } | null;
  frameId?: string | null;
  groupIds?: string[];
  customData?: Record<string, unknown>;
}

function baseElement(init: BaseInit): Record<string, unknown> {
  return {
    id: init.id,
    type: init.type,
    x: round(init.x),
    y: round(init.y),
    width: round(init.width),
    height: round(init.height),
    angle: 0,
    strokeColor: init.strokeColor ?? CARD_STROKE,
    backgroundColor: init.backgroundColor ?? "transparent",
    fillStyle: "solid",
    strokeWidth: init.strokeWidth ?? 1.5,
    strokeStyle: init.strokeStyle ?? "solid",
    roughness: init.roughness ?? 0,
    opacity: init.opacity ?? 100,
    groupIds: init.groupIds ?? [],
    frameId: init.frameId ?? null,
    roundness: init.roundness ?? null,
    seed: seedFor(init.id),
    version: 1,
    versionNonce: nonceFor(init.id),
    isDeleted: false,
    boundElements: null,
    updated: UPDATED,
    link: null,
    locked: false,
    customData: init.customData ?? {},
  };
}

function wrapLines(text: string, maxChars: number): string[] {
  const limit = Math.max(4, maxChars);
  const lines: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of rawLine.split(/\s+/).filter(Boolean)) {
      const pieces: string[] = [];
      for (let index = 0; index < word.length; index += limit) {
        pieces.push(word.slice(index, index + limit));
      }
      for (const piece of pieces) {
        if (current.length === 0) current = piece;
        else if (current.length + 1 + piece.length <= limit) current = `${current} ${piece}`;
        else {
          lines.push(current);
          current = piece;
        }
      }
    }
    if (current.length > 0) lines.push(current);
  }
  return lines;
}

interface TextInit {
  id: string;
  x: number;
  y: number;
  width: number;
  text: string;
  fontSize?: number;
  fontFamily?: number;
  textAlign?: "left" | "center" | "right";
  verticalAlign?: "top" | "middle";
  color?: string;
  frameId?: string | null;
  groupIds?: string[];
  customData?: Record<string, unknown>;
  /** Wrap text to this width when true (default true). */
  wrap?: boolean;
}

function textElement(init: TextInit): Record<string, unknown> {
  const fontSize = init.fontSize ?? 14;
  const fontFamily = init.fontFamily ?? FONT_SANS;
  const lineHeight = 1.25;
  const charWidth = fontFamily === FONT_CODE ? 0.6 : 0.54;
  const maxChars = Math.max(4, Math.floor(init.width / (fontSize * charWidth)));
  const rendered = init.wrap === false ? init.text : wrapLines(init.text, maxChars).join("\n");
  const lineCount = Math.max(1, rendered.split("\n").length);
  const height = lineCount * fontSize * lineHeight;
  return {
    ...baseElement({
      id: init.id,
      type: "text",
      x: init.x,
      y: init.y,
      width: init.width,
      height,
      strokeColor: init.color ?? CARD_TEXT,
      backgroundColor: "transparent",
      strokeWidth: 1,
      roughness: 0,
      frameId: init.frameId,
      groupIds: init.groupIds,
      customData: init.customData,
    }),
    text: rendered,
    fontSize,
    fontFamily,
    textAlign: init.textAlign ?? "left",
    verticalAlign: init.verticalAlign ?? "top",
    containerId: null,
    originalText: init.text,
    lineHeight,
    autoResize: true,
  };
}

function formatChartValue(value: number): string {
  if (Object.is(value, -0)) return "0";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

function chartText(card: CardDto): string {
  const chartType = card.body.chartType ?? "bar";
  const columns = card.body.columns ?? ["Label", "Value"];
  const rows = card.body.rows ?? [];
  const lines = [`${chartType.toUpperCase()} CHART · ${columns[1]} by ${columns[0]}`];
  for (const row of rows) lines.push(`${row.label}: ${formatChartValue(row.value)}`);
  return lines.join("\n");
}

function mediaText(card: CardDto, board: ExportBoard): string {
  const assetId = typeof card.body.asset_id === "string" ? card.body.asset_id : null;
  const meta = assetId ? board.assets.get(assetId) : undefined;
  const filename = card.body.filename ?? meta?.filename ?? "";
  const lines = [
    `${card.kind.toUpperCase()}`,
    filename || "(unnamed)",
    assetId ? `asset ${assetId}` : "asset missing",
  ];
  if (meta?.mime) lines.push(meta.mime);
  if (card.body.text) lines.push(card.body.text);
  return lines.join("\n");
}

function accentStroke(card: CardDto): string {
  const key = typeof card.style?.accent === "string" ? card.style.accent : "";
  return ACCENTS[key] ?? CARD_STROKE;
}

function cardFrameId(card: CardDto): string | null {
  return card.parent_id ?? null;
}

function diagramNodeElementId(diagram: ExportDiagram, nodeId: string): string {
  return `${diagram.id}-node-${nodeId}`;
}

function diagramEdgeElementId(diagram: ExportDiagram, edgeId: string): string {
  return `${diagram.id}-edge-${edgeId}`;
}

function resolveNodeColors(
  node: DiagramNode,
  palette: DiagramPalette,
): { fill: string; stroke: string; text: string } {
  const fillOverride = styleColorValue(node.style?.fill);
  const strokeOverride = styleColorValue(node.style?.stroke);
  const textOverride = styleColorValue(node.style?.text) ?? styleColorValue(node.style?.color);
  if (node.kind === "group") {
    return {
      fill: "transparent",
      stroke: strokeOverride ?? palette.groupStroke,
      text: textOverride ?? palette.groupText,
    };
  }
  if (node.kind === "legend") {
    return {
      fill: fillOverride ?? palette.legendFill,
      stroke: strokeOverride ?? palette.legendStroke,
      text: textOverride ?? palette.legendText,
    };
  }
  if (node.kind === "note") {
    return {
      fill: fillOverride ?? palette.noteFill,
      stroke: strokeOverride ?? palette.noteStroke,
      text: textOverride ?? palette.noteText,
    };
  }
  if (node.kind === "icon") {
    return {
      fill: fillOverride ?? palette.iconTile,
      stroke: strokeOverride ?? palette.nodeStroke,
      text: textOverride ?? palette.text,
    };
  }
  return {
    fill: fillOverride ?? palette.nodeFill,
    stroke: strokeOverride ?? palette.nodeStroke,
    text: textOverride ?? (fillOverride ? "#0b1220" : palette.text),
  };
}

function diagramExcalidrawType(node: DiagramNode): string {
  if (node.kind !== "shape") return "rectangle";
  if (node.shape === "diamond") return "diamond";
  if (node.shape === "cylinder" || node.shape === "cloud") return "ellipse";
  return "rectangle";
}

function ancestorGroupIds(node: DiagramNode, diagram: ExportDiagram): string[] {
  const byId = new Map(diagram.graph.nodes.map((item) => [item.id, item]));
  const ids: string[] = [];
  let cursor: DiagramNode | undefined = node;
  const seen = new Set<string>();
  while (cursor?.parentId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    const parent = byId.get(cursor.parentId);
    if (!parent) break;
    ids.unshift(diagramNodeElementId(diagram, parent.id));
    cursor = parent;
  }
  return ids;
}

function arrowHeads(arrow: string): { start: string | null; end: string | null } {
  if (arrow === "back") return { start: "arrow", end: null };
  if (arrow === "both") return { start: "arrow", end: "arrow" };
  if (arrow === "none") return { start: null, end: null };
  return { start: null, end: "arrow" };
}

function pointsToArrowGeometry(points: Array<{ x: number; y: number }>): {
  x: number;
  y: number;
  width: number;
  height: number;
  points: Array<[number, number]>;
} {
  const start = points[0] ?? { x: 0, y: 0 };
  const relative = points.map((point) => ({ x: point.x - start.x, y: point.y - start.y }));
  const minX = Math.min(...relative.map((point) => point.x));
  const minY = Math.min(...relative.map((point) => point.y));
  const maxX = Math.max(...relative.map((point) => point.x));
  const maxY = Math.max(...relative.map((point) => point.y));
  return {
    x: start.x + minX,
    y: start.y + minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
    points: relative.map((point) => [round(point.x - minX), round(point.y - minY)]),
  };
}

interface DiagramPlacement {
  originX: number;
  originY: number;
  frameId: string | null;
}

function diagramElements(
  diagram: ExportDiagram,
  card: CardDto,
  placement: DiagramPlacement,
  boardId: string,
): Array<Record<string, unknown>> {
  const elements: Array<Record<string, unknown>> = [];
  const palette = diagramPaletteFor(diagram.theme);
  const theme: DiagramTheme = diagram.theme ?? {};
  const roughness = theme.typeface === "rough" ? 1 : 0;
  const labelFont =
    theme.typeface === "rough" ? FONT_HAND : theme.typeface === "mono" ? FONT_CODE : FONT_SANS;
  const baseX = placement.originX + 12;
  const baseY = placement.originY + 36;
  if (diagram.graph.nodes.length === 0) {
    const source = diagram.mermaid.trim();
    if (source.length > 0) {
      elements.push(
        textElement({
          id: `${card.id}-diagram-source`,
          x: baseX,
          y: baseY,
          width: Math.max(80, card.w - 24),
          text: source,
          fontSize: 11,
          fontFamily: FONT_CODE,
          color: CARD_MUTED,
          frameId: placement.frameId,
          customData: {
            atrium: {
              kind: "diagram-source",
              diagramId: diagram.id,
              cardId: card.id,
              boardId,
              diagramType: diagram.diagram_type,
              readOnly: diagram.read_only,
              mermaid: diagram.mermaid,
            },
          },
        }),
      );
    }
    return elements;
  }
  const nodeById = new Map(diagram.graph.nodes.map((node) => [node.id, node]));
  for (const node of diagram.graph.nodes) {
    const colors = resolveNodeColors(node, palette);
    const elementId = diagramNodeElementId(diagram, node.id);
    const groupIds = ancestorGroupIds(node, diagram);
    const nodeMeta = {
      kind: "diagram-node",
      diagramId: diagram.id,
      cardId: card.id,
      boardId,
      nodeId: node.id,
      nodeKind: node.kind,
      shape: node.kind === "shape" ? (node.shape ?? "box") : undefined,
      icon: node.icon,
      parentId: node.parentId ?? null,
      label: node.label,
      gifAssetId: node.gifAssetId ?? null,
      gifPlacement: node.gifAssetId ? (node.gifPlacement ?? "tile") : undefined,
      theme: diagram.theme,
    };
    const isIcon = node.kind === "icon";
    if (isIcon) {
      const size = Math.max(16, Math.min(56, node.w - 16, node.h - 24));
      const tileX = baseX + node.x + (node.w - size) / 2;
      const tileY = baseY + node.y + 10;
      elements.push(
        baseElement({
          id: elementId,
          type: "rectangle",
          x: tileX,
          y: tileY,
          width: size,
          height: size,
          strokeColor: colors.stroke,
          backgroundColor: colors.fill,
          strokeWidth: 1.5,
          roughness,
          roundness: { type: 3 },
          frameId: placement.frameId,
          groupIds,
          customData: { atrium: nodeMeta },
        }),
      );
      const label = node.label || node.id;
      elements.push(
        textElement({
          id: `${elementId}-label`,
          x: baseX + node.x + 4,
          y: baseY + node.y + node.h - 26,
          width: Math.max(24, node.w - 8),
          text: label,
          fontSize: 11,
          fontFamily: labelFont,
          color: colors.text,
          textAlign: "center",
          frameId: placement.frameId,
          groupIds,
          customData: { atrium: { ...nodeMeta, kind: "diagram-node-label", part: "label" } },
        }),
      );
      continue;
    }
    const type = diagramExcalidrawType(node);
    const strokeStyle = node.kind === "group" ? "dashed" : "solid";
    elements.push(
      baseElement({
        id: elementId,
        type,
        x: baseX + node.x,
        y: baseY + node.y,
        width: node.w,
        height: node.h,
        strokeColor: colors.stroke,
        backgroundColor: colors.fill,
        strokeWidth: 1.5,
        strokeStyle,
        roughness,
        roundness: type === "rectangle" || type === "diamond" ? { type: 3 } : null,
        frameId: placement.frameId,
        groupIds,
        customData: { atrium: nodeMeta },
      }),
    );
    let labelText = "";
    if (node.kind === "legend") {
      const items =
        node.items && node.items.length > 0 ? node.items : (node.text ?? "").split("\n");
      labelText = [node.label || node.id, ...items.map((item) => `• ${item}`)].join("\n");
    } else if (node.kind === "note") {
      labelText = [node.label, node.text ?? ""]
        .filter((line) => line && line.length > 0)
        .join("\n");
    } else {
      labelText = node.label || (node.kind === "group" ? node.id : "");
    }
    if (labelText.length > 0) {
      const isGroup = node.kind === "group";
      elements.push(
        textElement({
          id: `${elementId}-label`,
          x: baseX + node.x + (isGroup ? 10 : 4),
          y: baseY + node.y + (isGroup ? 4 : node.h / 2 - 10),
          width: Math.max(24, node.w - (isGroup ? 20 : 8)),
          text: labelText,
          fontSize: isGroup ? 12 : 13,
          fontFamily: labelFont,
          color: colors.text,
          textAlign: isGroup ? "left" : "center",
          frameId: placement.frameId,
          groupIds,
          customData: { atrium: { ...nodeMeta, kind: "diagram-node-label", part: "label" } },
        }),
      );
    }
  }
  for (const edge of diagram.graph.edges) {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    if (!from || !to) continue;
    const geometry = renderEdgeGeometry(edge, from, to);
    const shifted = geometry.samples.map((point) => ({
      x: baseX + point.x,
      y: baseY + point.y,
    }));
    const arrow = pointsToArrowGeometry(shifted);
    const heads = arrowHeads(edge.arrow);
    const stroke =
      styleColorValue(edge.override?.color) ??
      styleColorValue(edge.override?.stroke) ??
      palette.edge;
    const edgeId = diagramEdgeElementId(diagram, edge.id);
    const edgeMeta = {
      kind: "diagram-edge",
      diagramId: diagram.id,
      cardId: card.id,
      boardId,
      edgeId: edge.id,
      from: edge.from,
      to: edge.to,
      label: edge.label,
      routing: edge.routing,
      arrow: edge.arrow,
      style: edge.style,
      gifAssetId: edge.gifAssetId ?? null,
      gifPlacement: edge.gifAssetId ? (edge.gifPlacement ?? "midpoint") : undefined,
    };
    elements.push({
      ...baseElement({
        id: edgeId,
        type: "arrow",
        x: arrow.x,
        y: arrow.y,
        width: arrow.width,
        height: arrow.height,
        strokeColor: stroke,
        backgroundColor: "transparent",
        strokeWidth:
          typeof edge.override?.width === "number" && Number.isFinite(edge.override.width)
            ? Math.max(1, edge.override.width)
            : 2,
        strokeStyle: edge.style === "dashed" ? "dashed" : "solid",
        roughness,
        frameId: placement.frameId,
        customData: { atrium: edgeMeta },
      }),
      points: arrow.points,
      lastCommittedPoint: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: heads.start,
      endArrowhead: heads.end,
    });
    if (edge.label) {
      const labelAbsX = baseX + geometry.label.x;
      const labelAbsY = baseY + geometry.label.y;
      const labelWidth = Math.max(24, edge.label.length * 6.4 + 8);
      elements.push(
        textElement({
          id: `${edgeId}-label`,
          x: labelAbsX - labelWidth / 2,
          y: labelAbsY - 16,
          width: labelWidth,
          text: edge.label,
          fontSize: 11,
          fontFamily: labelFont,
          color: palette.edgeLabelText,
          textAlign: "center",
          frameId: placement.frameId,
          customData: { atrium: { ...edgeMeta, kind: "diagram-edge-label", part: "label" } },
          wrap: false,
        }),
      );
    }
  }
  return elements;
}

function cardElements(
  card: CardDto,
  board: ExportBoard,
  placement: { dx: number; dy: number },
  portalTitle: (boardId: string) => string | undefined,
): Array<Record<string, unknown>> {
  const x = card.x + placement.dx;
  const y = card.y + placement.dy;
  const frameId = cardFrameId(card);
  const commonMeta = {
    kind: "card",
    cardId: card.id,
    boardId: board.info.id,
    cardKind: card.kind,
    status: card.status,
    tags: card.tags,
    sourcePaths: card.source_paths,
    verifiedCommit: card.verified_commit,
    frameId: card.parent_id,
  };
  if (card.kind === "frame") {
    return [
      {
        ...baseElement({
          id: card.id,
          type: "frame",
          x,
          y,
          width: card.w,
          height: card.h,
          strokeColor: accentStroke(card),
          backgroundColor: "transparent",
          strokeStyle: "dashed",
          customData: { atrium: { ...commonMeta, kind: "frame" } },
        }),
        name: card.body.text || "Frame",
      },
    ];
  }
  if (card.kind === "diagram") {
    const diagram = board.diagrams.find((item) => item.card_id === card.id);
    const elements: Array<Record<string, unknown>> = [
      baseElement({
        id: card.id,
        type: "rectangle",
        x,
        y,
        width: card.w,
        height: card.h,
        strokeColor: accentStroke(card),
        backgroundColor: CARD_BG,
        frameId,
        roundness: { type: 3 },
        customData: {
          atrium: {
            ...commonMeta,
            title: card.body.text ?? "",
            diagramId: diagram?.id ?? null,
            diagramType: diagram?.diagram_type ?? card.body.diagram_type ?? null,
          },
        },
      }),
    ];
    if (diagram) {
      elements.push(
        ...diagramElements(diagram, card, { originX: x, originY: y, frameId }, board.info.id),
      );
    }
    return elements;
  }
  const strokeColor = accentStroke(card);
  const rect = baseElement({
    id: card.id,
    type: "rectangle",
    x,
    y,
    width: card.w,
    height: card.h,
    strokeColor,
    backgroundColor: CARD_BG,
    frameId,
    roundness: { type: 3 },
    customData: { atrium: commonMeta },
  });
  const textX = x + 12;
  const textY = y + 30;
  const textWidth = Math.max(24, card.w - 24);
  if (card.kind === "chart") {
    return [
      rect,
      textElement({
        id: `${card.id}-text`,
        x: textX,
        y: textY,
        width: textWidth,
        text: chartText(card),
        fontSize: 12,
        fontFamily: FONT_CODE,
        color: CARD_TEXT,
        frameId,
        customData: {
          atrium: {
            ...commonMeta,
            chart: {
              chartType: card.body.chartType ?? "bar",
              columns: card.body.columns ?? ["Label", "Value"],
              rows: card.body.rows ?? [],
            },
          },
        },
      }),
    ];
  }
  if (
    card.kind === "image" ||
    card.kind === "gif" ||
    card.kind === "sticker" ||
    card.kind === "voice" ||
    card.kind === "video" ||
    card.kind === "file/pdf"
  ) {
    const assetId = typeof card.body.asset_id === "string" ? card.body.asset_id : null;
    const meta = assetId ? board.assets.get(assetId) : undefined;
    return [
      rect,
      textElement({
        id: `${card.id}-text`,
        x: textX,
        y: textY,
        width: textWidth,
        text: mediaText(card, board),
        fontSize: 12,
        fontFamily: FONT_CODE,
        color: CARD_TEXT,
        frameId,
        customData: {
          atrium: {
            ...commonMeta,
            media: {
              assetId,
              assetRef: assetId ? `atrium-asset://${assetId}` : null,
              mime: meta?.mime ?? null,
              filename: card.body.filename ?? meta?.filename ?? null,
              caption: card.body.text ?? "",
              size: meta?.size ?? null,
              durationMs: meta?.duration_ms ?? null,
            },
          },
        },
      }),
    ];
  }
  if (card.kind === "portal") {
    const targetId = card.body.target_board_id ?? null;
    const targetTitle = targetId ? portalTitle(targetId) : undefined;
    const text = [
      card.body.text ?? "Portal",
      targetId ? `Open board → ${targetTitle ?? targetId}` : "",
    ]
      .filter((line) => line.length > 0)
      .join("\n");
    return [
      rect,
      textElement({
        id: `${card.id}-text`,
        x: textX,
        y: textY,
        width: textWidth,
        text,
        fontSize: 14,
        fontFamily: FONT_SANS,
        color: CARD_TEXT,
        frameId,
        customData: {
          atrium: {
            ...commonMeta,
            portal: { targetBoardId: targetId, targetTitle: targetTitle ?? null },
          },
        },
      }),
    ];
  }
  const rawText = card.body.text ?? "";
  const isCode = card.kind === "code" || card.kind === "table";
  const text = rawText;
  if (text.length === 0) return [rect];
  const fontSize = card.kind === "heading" ? 20 : card.kind === "sticky" ? 16 : 14;
  return [
    rect,
    textElement({
      id: `${card.id}-text`,
      x: textX,
      y: textY,
      width: textWidth,
      text,
      fontSize: isCode ? 12 : fontSize,
      fontFamily: isCode ? FONT_CODE : FONT_SANS,
      color: CARD_TEXT,
      frameId,
      customData: {
        atrium: {
          ...commonMeta,
          text: rawText,
          ...(card.kind === "device" ? { device: { frame: card.body.frame ?? "phone" } } : {}),
        },
      },
    }),
  ];
}

function cardEdgeElements(
  edge: EdgeDto,
  board: ExportBoard,
  placement: { dx: number; dy: number },
): Array<Record<string, unknown>> {
  const from = board.cards.find((card) => card.id === edge.from_id);
  const to = board.cards.find((card) => card.id === edge.to_id);
  if (!from || !to) return [];
  const start = {
    x: from.x + placement.dx + from.w / 2,
    y: from.y + placement.dy + from.h / 2,
  };
  const end = {
    x: to.x + placement.dx + to.w / 2,
    y: to.y + placement.dy + to.h / 2,
  };
  const arrow = pointsToArrowGeometry([start, end]);
  const heads = arrowHeads(edge.style.arrow);
  const meta = {
    kind: "card-edge",
    edgeId: edge.id,
    boardId: board.info.id,
    fromId: edge.from_id,
    toId: edge.to_id,
    label: edge.label,
    line: edge.style.line,
    arrow: edge.style.arrow,
  };
  const elements: Array<Record<string, unknown>> = [
    {
      ...baseElement({
        id: edge.id,
        type: "arrow",
        x: arrow.x,
        y: arrow.y,
        width: arrow.width,
        height: arrow.height,
        strokeColor: "#5b6b82",
        backgroundColor: "transparent",
        strokeWidth: 2,
        strokeStyle: edge.style.line === "dashed" ? "dashed" : "solid",
        customData: { atrium: meta },
      }),
      points: arrow.points,
      lastCommittedPoint: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: heads.start,
      endArrowhead: heads.end,
    },
  ];
  if (edge.label) {
    const midX = (start.x + end.x) / 2;
    const midY = (start.y + end.y) / 2;
    const labelWidth = Math.max(24, edge.label.length * 6.4 + 12);
    elements.push(
      textElement({
        id: `${edge.id}-label`,
        x: midX - labelWidth / 2,
        y: midY - 16,
        width: labelWidth,
        text: edge.label,
        fontSize: 12,
        fontFamily: FONT_SANS,
        color: "#cfd8e6",
        textAlign: "center",
        customData: { atrium: { ...meta, kind: "card-edge-label", part: "label" } },
        wrap: false,
      }),
    );
  }
  return elements;
}

/**
 * Excalidraw scene JSON: Boards, Frames, Cards, Card edges, diagrams (shapes,
 * labels, routed arrows) and media references with stable ids. Media stays a
 * reference; `files` is intentionally empty so no audio/video/image bytes are inlined.
 */
export function buildExcalidraw(
  snapshot: ExportGardenSnapshot,
  scope: "board" | "garden",
): ExcalidrawDocument {
  const elements: Array<Record<string, unknown>> = [];
  const placements = layoutBoardPlacements(snapshot.boards, scope);
  for (const placement of placements) {
    const board = placement.board;
    const portalTitle = (id: string) => snapshot.boardTitles.get(id);
    if (placement.group) {
      elements.push(
        baseElement({
          id: board.info.id,
          type: "rectangle",
          x: placement.group.x,
          y: placement.group.y,
          width: placement.group.width,
          height: placement.group.height,
          strokeColor: "#2a3648",
          backgroundColor: "transparent",
          strokeStyle: "dashed",
          customData: {
            atrium: {
              kind: "atrium-board",
              boardId: board.info.id,
              space: board.info.space,
              type: board.info.type,
              title: board.info.title,
              status: board.info.status,
              label: boardGroupLabel(board),
            },
          },
        }),
      );
    }
    const frames = board.cards.filter((card) => card.kind === "frame");
    const others = board.cards
      .filter((card) => card.kind !== "frame")
      .sort((left, right) => left.z - right.z || left.id.localeCompare(right.id));
    for (const frame of frames) {
      elements.push(...cardElements(frame, board, placement, portalTitle));
    }
    for (const card of others) {
      elements.push(...cardElements(card, board, placement, portalTitle));
    }
    for (const edge of board.edges) {
      elements.push(...cardEdgeElements(edge, board, placement));
    }
  }
  return {
    type: "excalidraw",
    version: 2,
    source: "https://atrium.local",
    elements,
    appState: {
      gridSize: null,
      viewBackgroundColor: "#0e0e12",
    },
    files: {},
  };
}

export function exportExcalidraw(
  snapshot: ExportGardenSnapshot,
  scope: "board" | "garden",
): string {
  return `${JSON.stringify(buildExcalidraw(snapshot, scope), null, 2)}\n`;
}
