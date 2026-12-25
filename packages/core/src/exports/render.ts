import type { Database } from "bun:sqlite";
import { readAssetBytes } from "../assets";
import {
  type BoardRenderInput,
  type GardenBoardRenderInput,
  renderBoardPng,
  renderBoardSvg,
  renderGardenPng,
  renderGardenSvg,
  type RenderAsset,
  type RenderDiagramRef,
} from "../boardRender";
import { collectExportSnapshot, type ExportBoard, type ExportGardenSnapshot } from "./collect";
import { exportExcalidraw } from "./excalidraw";
import { exportJsonCanvas } from "./jsonCanvas";
import { exportMarkdown } from "./markdown";
import { buildMermaidZip, collectMermaidFiles } from "./mermaidFiles";
import { buildPdfFromSvgs } from "./pdf";
import { boardFileStem, slugify } from "./text";

export const EXPORT_FORMATS = ["png", "svg", "pdf", "md", "canvas", "mmd", "excalidraw"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const EXPORT_FORMAT_INFO: Record<ExportFormat, { mime: string; extension: string }> = {
  png: { mime: "image/png", extension: "png" },
  svg: { mime: "image/svg+xml", extension: "svg" },
  pdf: { mime: "application/pdf", extension: "pdf" },
  md: { mime: "text/markdown; charset=utf-8", extension: "md" },
  canvas: { mime: "application/json; charset=utf-8", extension: "canvas" },
  mmd: { mime: "application/zip", extension: "mmd.zip" },
  excalidraw: { mime: "application/json; charset=utf-8", extension: "excalidraw" },
};

export class ExportError extends Error {
  readonly code: "invalid" | "not_found";

  constructor(code: "invalid" | "not_found", message: string) {
    super(message);
    this.name = "ExportError";
    this.code = code;
  }
}

export interface ExportFile {
  filename: string;
  mime: string;
  bytes: Uint8Array;
}

export function parseExportFormat(raw: string): ExportFormat {
  const format = raw.trim().toLowerCase();
  if ((EXPORT_FORMATS as readonly string[]).includes(format)) return format as ExportFormat;
  throw new ExportError(
    "invalid",
    `Unsupported export format "${raw}". Use one of: ${EXPORT_FORMATS.join(", ")}.`,
  );
}

const encoder = new TextEncoder();

function renderAssetsForBoard(db: Database, board: ExportBoard): Map<string, RenderAsset> {
  const assets = new Map<string, RenderAsset>();
  for (const [assetId, meta] of board.assets) {
    let bytes: Uint8Array = new Uint8Array(0);
    // Only image previews need bytes; video/audio/PDF stay metadata placeholders.
    if (meta.mime.startsWith("image/")) {
      const found = readAssetBytes(db, assetId);
      if (found) bytes = found.bytes;
    }
    assets.set(assetId, {
      bytes,
      mime: meta.mime,
      filename: meta.filename,
      durationMs: meta.duration_ms,
    });
  }
  return assets;
}

function diagramsForBoard(board: ExportBoard): Map<string, RenderDiagramRef> {
  const diagrams = new Map<string, RenderDiagramRef>();
  for (const diagram of board.diagrams) {
    diagrams.set(diagram.card_id, {
      id: diagram.id,
      graph: diagram.graph,
      theme: diagram.theme,
      icons: diagram.icons,
      readOnly: diagram.read_only,
      source: diagram.mermaid,
      diagramType: diagram.diagram_type,
    });
  }
  return diagrams;
}

function boardRenderInput(
  db: Database,
  board: ExportBoard,
  boardTitles: Map<string, string>,
): BoardRenderInput {
  return {
    cards: board.cards,
    edges: board.edges,
    diagrams: diagramsForBoard(board),
    assets: renderAssetsForBoard(db, board),
    boardTitles,
  };
}

function gardenRenderInput(
  db: Database,
  snapshot: ExportGardenSnapshot,
): { boards: GardenBoardRenderInput[] } {
  return {
    boards: snapshot.boards.map((board) => {
      const input = boardRenderInput(db, board, snapshot.boardTitles);
      return {
        title: board.info.title,
        space: board.info.space,
        cards: input.cards,
        edges: input.edges,
        diagrams: input.diagrams,
        assets: input.assets,
        boardTitles: input.boardTitles,
      };
    }),
  };
}

function textFile(filename: string, mime: string, text: string): ExportFile {
  return { filename, mime, bytes: encoder.encode(text) };
}

async function buildBoardFile(
  db: Database,
  snapshot: ExportGardenSnapshot,
  board: ExportBoard,
  format: ExportFormat,
): Promise<ExportFile> {
  const stem = boardFileStem(board.info);
  const mermaidPrefix: string | null = null;
  switch (format) {
    case "svg": {
      const rendered = renderBoardSvg(boardRenderInput(db, board, snapshot.boardTitles));
      return textFile(`${stem}.svg`, EXPORT_FORMAT_INFO.svg.mime, rendered.svg);
    }
    case "png": {
      const rendered = await renderBoardPng({
        ...boardRenderInput(db, board, snapshot.boardTitles),
        scale: 2,
      });
      return { filename: `${stem}.png`, mime: EXPORT_FORMAT_INFO.png.mime, bytes: rendered.png };
    }
    case "pdf": {
      const rendered = renderBoardSvg(boardRenderInput(db, board, snapshot.boardTitles));
      const pdf = await buildPdfFromSvgs([
        { svg: rendered.svg, width: rendered.width, height: rendered.height },
      ]);
      return { filename: `${stem}.pdf`, mime: EXPORT_FORMAT_INFO.pdf.mime, bytes: pdf };
    }
    case "md":
      return textFile(
        `${stem}.md`,
        EXPORT_FORMAT_INFO.md.mime,
        exportMarkdown(snapshot, { scope: "board", mermaidPrefix }),
      );
    case "canvas":
      return textFile(
        `${stem}.canvas`,
        EXPORT_FORMAT_INFO.canvas.mime,
        exportJsonCanvas(snapshot, "board"),
      );
    case "excalidraw":
      return textFile(
        `${stem}.excalidraw`,
        EXPORT_FORMAT_INFO.excalidraw.mime,
        exportExcalidraw(snapshot, "board"),
      );
    case "mmd": {
      const files = collectMermaidFiles(snapshot, mermaidPrefix);
      return {
        filename: `${stem}-mmd.zip`,
        mime: EXPORT_FORMAT_INFO.mmd.mime,
        bytes: buildMermaidZip(files),
      };
    }
  }
}

async function buildGardenFile(
  db: Database,
  garden: { id: string; name: string },
  snapshot: ExportGardenSnapshot,
  format: ExportFormat,
): Promise<ExportFile> {
  const gardenSlug = slugify(garden.name, "garden");
  const mermaidPrefix = gardenSlug;
  switch (format) {
    case "svg": {
      const rendered = renderGardenSvg(gardenRenderInput(db, snapshot));
      return textFile(`${gardenSlug}.svg`, EXPORT_FORMAT_INFO.svg.mime, rendered.svg);
    }
    case "png": {
      const rendered = await renderGardenPng({ ...gardenRenderInput(db, snapshot), scale: 1.5 });
      return {
        filename: `${gardenSlug}.png`,
        mime: EXPORT_FORMAT_INFO.png.mime,
        bytes: rendered.png,
      };
    }
    case "pdf": {
      const pages =
        snapshot.boards.length > 0
          ? snapshot.boards.map((board) => {
              const rendered = renderBoardSvg(boardRenderInput(db, board, snapshot.boardTitles));
              return { svg: rendered.svg, width: rendered.width, height: rendered.height };
            })
          : [
              (() => {
                const rendered = renderGardenSvg({ boards: [] });
                return { svg: rendered.svg, width: rendered.width, height: rendered.height };
              })(),
            ];
      const pdf = await buildPdfFromSvgs(pages);
      return { filename: `${gardenSlug}.pdf`, mime: EXPORT_FORMAT_INFO.pdf.mime, bytes: pdf };
    }
    case "md":
      return textFile(
        `${gardenSlug}.md`,
        EXPORT_FORMAT_INFO.md.mime,
        exportMarkdown(snapshot, { scope: "garden", mermaidPrefix }),
      );
    case "canvas":
      return textFile(
        `${gardenSlug}.canvas`,
        EXPORT_FORMAT_INFO.canvas.mime,
        exportJsonCanvas(snapshot, "garden"),
      );
    case "excalidraw":
      return textFile(
        `${gardenSlug}.excalidraw`,
        EXPORT_FORMAT_INFO.excalidraw.mime,
        exportExcalidraw(snapshot, "garden"),
      );
    case "mmd": {
      const files = collectMermaidFiles(snapshot, mermaidPrefix);
      return {
        filename: `${gardenSlug}-mmd.zip`,
        mime: EXPORT_FORMAT_INFO.mmd.mime,
        bytes: buildMermaidZip(files),
      };
    }
  }
}

/** Export one Board read-only to PNG, SVG, PDF, Markdown, JSON Canvas, Mermaid ZIP or Excalidraw. */
export async function exportBoard(
  db: Database,
  boardId: string,
  rawFormat: string,
  context: { garden?: { id: string; name: string } | null } = {},
): Promise<ExportFile> {
  const format = parseExportFormat(rawFormat);
  const snapshot = collectExportSnapshot(db, context.garden ?? null, { boardId });
  if (!snapshot) throw new ExportError("not_found", `Board ${boardId} was not found.`);
  const board = snapshot.boards[0] as ExportBoard;
  return buildBoardFile(db, snapshot, board, format);
}

/** Export a whole Garden read-only: every Board, in sidebar order, in one file (PDF is multi-page). */
export async function exportGarden(
  db: Database,
  garden: { id: string; name: string },
  rawFormat: string,
): Promise<ExportFile> {
  const format = parseExportFormat(rawFormat);
  const snapshot = collectExportSnapshot(db, garden);
  if (!snapshot) throw new ExportError("not_found", `Garden ${garden.id} was not found.`);
  return buildGardenFile(db, garden, snapshot, format);
}
