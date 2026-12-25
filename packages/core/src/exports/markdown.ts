import type { CardDto } from "../cards";
import type { EdgeDto } from "../edges";
import type { ExportBoard, ExportDiagram, ExportGardenSnapshot } from "./collect";
import { mermaidFileName } from "./text";

function fence(text: string, language = ""): string {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  const marker = "`".repeat(Math.max(3, longest + 1));
  return `${marker}${language}\n${text.replace(/\n+$/, "")}\n${marker}`;
}

function oneLine(value: string, max = 100): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function cardTitle(card: CardDto): string {
  const text = typeof card.body.text === "string" ? card.body.text : "";
  if (card.kind === "chart") return `${card.body.chartType ?? "bar"} chart`;
  if ((card.kind === "image" || card.kind === "sticker") && !text) {
    return card.body.filename ?? (card.kind === "sticker" ? "Sticker" : "Image");
  }
  const first = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (first) return oneLine(first, 80);
  if (card.body.filename) return oneLine(card.body.filename, 80);
  if (card.kind === "frame") return "Frame";
  return `${card.kind} ${card.id.slice(0, 8)}`;
}

function markdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function sourceLines(card: CardDto): string[] {
  if (card.source_paths.length === 0 && !card.verified_commit) return [];
  const commit = card.verified_commit ? `; verified commit \`${card.verified_commit}\`` : "";
  const paths = card.source_paths.map((item) => `\`${item}\``).join(", ") || "none";
  return [`- **Source paths**: ${paths}${commit}`];
}

function chartTable(card: CardDto): string {
  const chartType = card.body.chartType ?? "bar";
  const columns = card.body.columns ?? ["Label", "Value"];
  const rows = card.body.rows ?? [];
  const lines = [
    `- **Chart type**: \`${chartType}\``,
    "",
    `| ${markdownCell(columns[0])} | ${markdownCell(columns[1])} |`,
    "| --- | --- |",
    ...rows.map((row) => `| ${markdownCell(String(row.label))} | ${row.value} |`),
  ];
  return lines.join("\n");
}

function mediaReference(card: CardDto, board: ExportBoard): string {
  const assetId = typeof card.body.asset_id === "string" ? card.body.asset_id : null;
  const meta = assetId ? board.assets.get(assetId) : undefined;
  const filename = card.body.filename ?? meta?.filename ?? null;
  const lines = [
    `- **Media kind**: \`${card.kind}\``,
    `- **Asset reference**: ${assetId ? `\`atrium-asset:${assetId}\`` : "none"}`,
    `- **MIME**: \`${meta?.mime ?? "unknown"}\``,
    `- **Filename**: ${filename ? `\`${filename}\`` : "none"}`,
    `- **Caption**: ${card.body.text ? oneLine(card.body.text, 300) : "none"}`,
  ];
  if (meta) {
    const extra: string[] = [];
    if (meta.width !== null && meta.height !== null) extra.push(`${meta.width}×${meta.height}`);
    if (meta.duration_ms !== null) extra.push(`${meta.duration_ms} ms`);
    extra.push(`${meta.size} bytes`);
    lines.push(`- **Asset metadata**: ${extra.join(", ")} (bytes stay in the Garden database)`);
  }
  return lines.join("\n");
}

function diagramSection(diagram: ExportDiagram, mermaidFile: string, card: CardDto): string {
  const lines: string[] = [
    `- **Diagram ID**: \`${diagram.id}\``,
    `- **Diagram type**: \`${diagram.diagram_type}\``,
    `- **Read-only Mermaid type**: ${diagram.read_only ? "yes" : "no"}`,
    `- **Theme**: ${diagram.theme.preset || diagram.theme.typeface ? `\`${JSON.stringify(diagram.theme)}\`` : "default"}`,
    `- **Mermaid file**: \`${mermaidFile}\``,
  ];
  if (diagram.graph.nodes.length > 0) {
    lines.push(
      `- **Nodes**: ${diagram.graph.nodes
        .map((node) => {
          const kind = node.kind === "shape" ? (node.shape ?? "box") : node.kind;
          const suffix = node.gifAssetId ? `, gif \`atrium-asset:${node.gifAssetId}\`` : "";
          return `\`${node.id}\` ${oneLine(node.label || node.id, 40)} (${kind}${suffix})`;
        })
        .join("; ")}`,
    );
    lines.push(
      `- **Edges**: ${
        diagram.graph.edges.length > 0
          ? diagram.graph.edges
              .map((edge) => {
                const label = edge.label ? ` "${oneLine(edge.label, 30)}"` : "";
                return `\`${edge.id}\` \`${edge.from}\` → \`${edge.to}\`${label} (${edge.style}, ${edge.routing}, ${edge.arrow})`;
              })
              .join("; ")
          : "none"
      }`,
    );
  }
  if (card.source_paths.length > 0) {
    lines.push(...sourceLines(card));
  }
  lines.push("", "```mermaid", diagram.mermaid.replace(/\n+$/, ""), "```");
  return lines.join("\n");
}

function cardSection(
  card: CardDto,
  board: ExportBoard,
  snapshot: ExportGardenSnapshot,
  mermaidFileFor: (diagram: ExportDiagram) => string,
): string {
  const lines: string[] = [];
  const diagram =
    card.kind === "diagram" ? board.diagrams.find((item) => item.card_id === card.id) : undefined;
  lines.push(`#### ${cardTitle(card)}`, "", `<!-- atrium:card:${card.id} -->`, "");
  lines.push(`- **Card ID**: \`${card.id}\``);
  lines.push(`- **Kind**: \`${card.kind}\``);
  lines.push(`- **Status**: ${card.status ? `\`${card.status}\`` : "none"}`);
  lines.push(
    `- **Tags**: ${card.tags.length > 0 ? card.tags.map((tag) => `\`${tag}\``).join(", ") : "none"}`,
  );
  if (card.parent_id) lines.push(`- **Frame**: \`${card.parent_id}\``);
  lines.push(
    `- **Position**: x=${card.x}, y=${card.y}, w=${card.w}, h=${card.h}, rotation=${card.rot}`,
  );
  lines.push(`- **Updated**: ${card.updated_at}${card.updated_by ? ` by ${card.updated_by}` : ""}`);
  lines.push(...sourceLines(card));
  if (card.kind === "frame") {
    const members = board.cards
      .filter((item) => item.parent_id === card.id)
      .map((item) => `\`${item.id}\``);
    lines.push(`- **Members**: ${members.length > 0 ? members.join(", ") : "none"}`);
    lines.push(`- **Title**: ${card.body.text || "Frame"}`);
    return lines.join("\n");
  }
  if (card.kind === "chart") {
    lines.push("", chartTable(card));
    return lines.join("\n");
  }
  if (diagram) {
    lines.push("", diagramSection(diagram, mermaidFileFor(diagram), card));
    return lines.join("\n");
  }
  if (card.kind === "portal") {
    const targetId = card.body.target_board_id ?? null;
    const targetTitle = targetId ? snapshot.boardTitles.get(targetId) : undefined;
    lines.push(
      `- **Portal target**: ${targetId ? `\`${targetId}\`` : "none"}${targetTitle ? ` (${targetTitle})` : ""}`,
    );
    if (card.body.text) lines.push("", fence(card.body.text, "text"));
    return lines.join("\n");
  }
  if (
    card.kind === "image" ||
    card.kind === "gif" ||
    card.kind === "sticker" ||
    card.kind === "voice" ||
    card.kind === "video" ||
    card.kind === "file/pdf"
  ) {
    lines.push("", mediaReference(card, board));
    if (card.kind === "voice" && card.body.text) {
      lines.push(`- **Transcript**: none in v0.1.0`);
    }
    return lines.join("\n");
  }
  if (card.kind === "device") {
    lines.push(`- **Device frame**: \`${card.body.frame ?? "phone"}\``);
  }
  const text = typeof card.body.text === "string" ? card.body.text : "";
  if (text.length > 0) {
    const language = card.kind === "code" || card.kind === "table" ? "text" : "";
    lines.push("", fence(text, language));
  }
  return lines.join("\n");
}

function boardSection(
  board: ExportBoard,
  snapshot: ExportGardenSnapshot,
  mermaidFileFor: (diagram: ExportDiagram) => string,
): string {
  const info = board.info;
  const lines: string[] = [];
  lines.push(`## ${info.title}`, "", `<!-- atrium:board:${info.id} -->`, "");
  lines.push(`- **Board ID**: \`${info.id}\``);
  lines.push(`- **Space**: \`${info.space}\``);
  lines.push(`- **Type**: \`${info.type}\``);
  lines.push(`- **Status**: \`${info.status}\``);
  lines.push(`- **Temporary**: ${info.temporary ? `yes (until ${info.temp_until})` : "no"}`);
  lines.push(`- **Cards**: ${board.cards.length}`);
  lines.push(`- **Updated**: ${info.updated_at}`);
  const frames = board.cards.filter((card) => card.kind === "frame");
  lines.push("", "### Frames", "");
  if (frames.length === 0) {
    lines.push("No Frames.");
  } else {
    for (const frame of frames) {
      const members = board.cards.filter((card) => card.parent_id === frame.id);
      lines.push(
        `<!-- atrium:frame:${frame.id} -->`,
        `- **Frame ID**: \`${frame.id}\` — ${frame.body.text || "Frame"}`,
      );
      lines.push(
        `  - **Members**: ${members.length > 0 ? members.map((card) => `\`${card.id}\` (${cardTitle(card)})`).join(", ") : "none"}`,
      );
    }
  }
  lines.push("", "### Cards", "");
  const nonFrames = board.cards.filter((card) => card.kind !== "frame");
  if (nonFrames.length === 0) {
    lines.push("No Cards.");
  } else {
    for (const card of nonFrames) {
      lines.push(cardSection(card, board, snapshot, mermaidFileFor), "");
    }
  }
  lines.push("", "### Card edges", "");
  if (board.edges.length === 0) {
    lines.push("No card edges.");
  } else {
    for (const edge of board.edges) {
      lines.push(describeEdge(edge));
    }
  }
  return lines.join("\n");
}

function describeEdge(edge: EdgeDto): string {
  const label = edge.label ? ` — "${oneLine(edge.label, 80)}"` : "";
  return `- **Edge ID**: \`${edge.id}\`: \`${edge.from_id}\` → \`${edge.to_id}\`${label} (${edge.style.line}, arrows ${edge.style.arrow})`;
}

function diagramsIndex(
  snapshot: ExportGardenSnapshot,
  mermaidFileFor: (board: ExportBoard, diagram: ExportDiagram) => string,
): string {
  const rows: string[] = [];
  for (const board of snapshot.boards) {
    for (const diagram of board.diagrams) {
      rows.push(
        `- \`${mermaidFileFor(board, diagram)}\` — ${board.info.title} / ${diagram.title || "Untitled diagram"} (\`${diagram.id}\`, ${diagram.diagram_type})`,
      );
    }
  }
  return [
    "## Mermaid files",
    "",
    ...(rows.length > 0 ? rows : ["No diagrams in this export."]),
  ].join("\n");
}

/**
 * Markdown snapshot of a Board or whole Garden: text content, metadata, media
 * references (Asset ids, never binary bytes), chart tables and Mermaid sources.
 */
export function exportMarkdown(
  snapshot: ExportGardenSnapshot,
  options: {
    scope: "board" | "garden";
    mermaidPrefix: string | null;
  },
): string {
  const gardenName = snapshot.garden?.name ?? "Atrium";
  const lines: string[] = [];
  lines.push(`# ${gardenName} — Atrium snapshot`, "");
  const boardIds = snapshot.boards.map((board) => board.info.id);
  lines.push(
    `<!-- atrium:snapshot ${JSON.stringify({
      scope: options.scope,
      garden_id: snapshot.garden?.id ?? null,
      board_ids: boardIds,
    })} -->`,
    "",
  );
  lines.push(
    `- **Garden ID**: ${snapshot.garden ? `\`${snapshot.garden.id}\`` : "not recorded (board export)"}`,
  );
  lines.push(`- **Garden**: ${gardenName}`);
  lines.push(`- **Scope**: ${options.scope === "garden" ? "whole Garden" : "single Board"}`);
  lines.push(`- **Boards**: ${snapshot.boards.length}`);
  lines.push("");
  const mermaidFileFor = (board: ExportBoard, diagram: ExportDiagram) =>
    mermaidFileName(options.mermaidPrefix, board.info, { id: diagram.id, title: diagram.title });
  for (const board of snapshot.boards) {
    lines.push(
      boardSection(board, snapshot, (diagram) => mermaidFileFor(board, diagram)),
      "",
    );
  }
  lines.push(diagramsIndex(snapshot, mermaidFileFor), "");
  return lines.join("\n");
}
