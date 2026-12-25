import type { CardDto } from "../cards";
import type { EdgeDto } from "../edges";
import type { ExportBoard, ExportDiagram, ExportGardenSnapshot } from "./collect";
import { boardGroupLabel, layoutBoardPlacements } from "./layout";

export interface JsonCanvasNode {
  id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  url?: string;
  label?: string;
  atrium?: Record<string, unknown>;
}

export interface JsonCanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: "top" | "right" | "bottom" | "left";
  toSide?: "top" | "right" | "bottom" | "left";
  fromEnd?: "none" | "arrow";
  toEnd?: "none" | "arrow";
  color?: string;
  label?: string;
  atrium?: Record<string, unknown>;
}

export interface JsonCanvasDocument {
  nodes: JsonCanvasNode[];
  edges: JsonCanvasEdge[];
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function cardMeta(card: CardDto, board: ExportBoard): Record<string, unknown> {
  const meta: Record<string, unknown> = {
    kind: card.kind,
    card_id: card.id,
    board_id: board.info.id,
  };
  if (card.parent_id) meta.frame_id = card.parent_id;
  if (card.status) meta.status = card.status;
  if (card.tags.length > 0) meta.tags = card.tags;
  if (card.source_paths.length > 0) meta.source_paths = card.source_paths;
  if (card.verified_commit) meta.verified_commit = card.verified_commit;
  if (typeof card.style.accent === "string") meta.accent = card.style.accent;
  return meta;
}

function chartMarkdown(card: CardDto): string {
  const chartType = card.body.chartType ?? "bar";
  const columns = card.body.columns ?? ["Label", "Value"];
  const rows = card.body.rows ?? [];
  const cell = (value: string) => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  return [
    `**${chartType} chart**`,
    "",
    `| ${cell(columns[0])} | ${cell(columns[1])} |`,
    "| --- | --- |",
    ...rows.map((row) => `| ${cell(String(row.label))} | ${row.value} |`),
  ].join("\n");
}

function textForCard(card: CardDto): string {
  const text = card.body.text ?? "";
  if (card.kind === "heading") return `## ${text}`;
  if (card.kind === "code") return `\`\`\`\n${text}\n\`\`\``;
  if (card.kind === "table") return `\`\`\`\n${text}\n\`\`\``;
  return text;
}

function diagramMarkdown(diagram: ExportDiagram): string {
  const lines = [`**${diagram.title || "Untitled diagram"}** (${diagram.diagram_type})`, ""];
  lines.push("```mermaid", diagram.mermaid.replace(/\n+$/, ""), "```");
  return lines.join("\n");
}

function mediaFileRef(card: CardDto): string {
  const assetId = typeof card.body.asset_id === "string" ? card.body.asset_id : "";
  return assetId ? `atrium-asset://${assetId}` : "atrium-asset://missing";
}

function mediaMeta(card: CardDto, board: ExportBoard): Record<string, unknown> {
  const assetId = typeof card.body.asset_id === "string" ? card.body.asset_id : null;
  const meta = assetId ? board.assets.get(assetId) : undefined;
  const media: Record<string, unknown> = {
    asset_id: assetId,
    asset_ref: assetId ? `atrium-asset://${assetId}` : null,
    mime: meta?.mime ?? null,
    filename: card.body.filename ?? meta?.filename ?? null,
    caption: card.body.text ?? "",
    size: meta?.size ?? null,
    width: meta?.width ?? null,
    height: meta?.height ?? null,
    duration_ms: meta?.duration_ms ?? null,
  };
  return media;
}

function cardNode(
  card: CardDto,
  board: ExportBoard,
  placement: { dx: number; dy: number },
  portalTitle: (boardId: string) => string | undefined,
): JsonCanvasNode {
  const base = {
    id: card.id,
    x: round(card.x + placement.dx),
    y: round(card.y + placement.dy),
    width: round(card.w),
    height: round(card.h),
  };
  const atrium = cardMeta(card, board);
  if (card.kind === "frame") {
    return {
      ...base,
      type: "group",
      label: card.body.text || "Frame",
      atrium,
    };
  }
  if (card.kind === "chart") {
    atrium.chart = {
      chartType: card.body.chartType ?? "bar",
      columns: card.body.columns ?? ["Label", "Value"],
      rows: card.body.rows ?? [],
    };
    return { ...base, type: "text", text: chartMarkdown(card), atrium };
  }
  if (card.kind === "diagram") {
    const diagram = board.diagrams.find((item) => item.card_id === card.id);
    if (diagram) {
      atrium.diagram = {
        id: diagram.id,
        diagram_type: diagram.diagram_type,
        read_only: diagram.read_only,
        theme: diagram.theme,
        mermaid: diagram.mermaid,
        graph: diagram.graph,
      };
      return { ...base, type: "text", text: diagramMarkdown(diagram), atrium };
    }
    return { ...base, type: "text", text: card.body.text ?? "", atrium };
  }
  if (card.kind === "device") {
    atrium.device = { frame: card.body.frame ?? "phone" };
    return { ...base, type: "text", text: textForCard(card), atrium };
  }
  if (
    card.kind === "image" ||
    card.kind === "gif" ||
    card.kind === "sticker" ||
    card.kind === "voice" ||
    card.kind === "video" ||
    card.kind === "file/pdf"
  ) {
    atrium.media = mediaMeta(card, board);
    return { ...base, type: "file", file: mediaFileRef(card), atrium };
  }
  if (card.kind === "portal") {
    atrium.portal_target = card.body.target_board_id ?? null;
    const targetTitle = card.body.target_board_id
      ? portalTitle(card.body.target_board_id)
      : undefined;
    const label = card.body.text || "Portal";
    const text = targetTitle ? `${label}\n\nOpen board → ${targetTitle}` : (card.body.text ?? "");
    return { ...base, type: "text", text, atrium };
  }
  return { ...base, type: "text", text: textForCard(card), atrium };
}

function edgeEnds(edge: EdgeDto): { fromEnd: "none" | "arrow"; toEnd: "none" | "arrow" } {
  const arrow = edge.style.arrow;
  return {
    fromEnd: arrow === "back" || arrow === "both" ? "arrow" : "none",
    toEnd: arrow === "forward" || arrow === "both" ? "arrow" : "none",
  };
}

function cardEdge(edge: EdgeDto, board: ExportBoard): JsonCanvasEdge {
  const ends = edgeEnds(edge);
  const result: JsonCanvasEdge = {
    id: edge.id,
    fromNode: edge.from_id,
    toNode: edge.to_id,
    fromEnd: ends.fromEnd,
    toEnd: ends.toEnd,
    atrium: {
      kind: "card-edge",
      board_id: board.info.id,
      line: edge.style.line,
      arrow: edge.style.arrow,
    },
  };
  if (edge.label) result.label = edge.label;
  return result;
}

/**
 * JSON Canvas document with stable Card/Frame/edge ids, Frames as groups, Cards as
 * text/file nodes and media referenced by `atrium-asset://<id>` (never embedded bytes).
 */
export function buildJsonCanvas(
  snapshot: ExportGardenSnapshot,
  scope: "board" | "garden",
): JsonCanvasDocument {
  const nodes: JsonCanvasNode[] = [];
  const edges: JsonCanvasEdge[] = [];
  const placements = layoutBoardPlacements(snapshot.boards, scope);
  for (const placement of placements) {
    const board = placement.board;
    const portalTitle = (id: string) => snapshot.boardTitles.get(id);
    if (placement.group) {
      nodes.push({
        id: board.info.id,
        type: "group",
        x: round(placement.group.x),
        y: round(placement.group.y),
        width: round(placement.group.width),
        height: round(placement.group.height),
        label: boardGroupLabel(board),
        atrium: {
          kind: "atrium-board",
          board_id: board.info.id,
          space: board.info.space,
          type: board.info.type,
          title: board.info.title,
          status: board.info.status,
        },
      });
    }
    const ordered = [...board.cards].sort(
      (left, right) =>
        (left.kind === "frame" ? 0 : 1) - (right.kind === "frame" ? 0 : 1) ||
        left.z - right.z ||
        left.id.localeCompare(right.id),
    );
    for (const card of ordered) {
      nodes.push(cardNode(card, board, { dx: placement.dx, dy: placement.dy }, portalTitle));
    }
    for (const edge of board.edges) edges.push(cardEdge(edge, board));
  }
  return { nodes, edges };
}

export function exportJsonCanvas(
  snapshot: ExportGardenSnapshot,
  scope: "board" | "garden",
): string {
  return `${JSON.stringify(buildJsonCanvas(snapshot, scope), null, 2)}\n`;
}
