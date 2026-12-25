import type { Database } from "bun:sqlite";
import { readAssetBytes } from "../assets";
import {
  type BoardRenderInput,
  renderBoardPng,
  renderCardPng,
  type RenderAsset,
  type RenderDiagramRef,
} from "../boardRender";
import { gifFirstFramePng, renderDiagramPng } from "../diagramRender";
import type { ExportBoard, ExportDiagram, ExportGardenSnapshot } from "./collect";

/** One rendered Board or Diagram image used as a page/slide in Office exports. */
export interface RenderedPngPage {
  title: string;
  png: Uint8Array;
  /** Pixel width of the PNG, matching its encoded header. */
  width: number;
  /** Pixel height of the PNG, matching its encoded header. */
  height: number;
}

const encoder = new TextEncoder();

export function encodeXml(text: string): Uint8Array {
  return encoder.encode(text);
}

/** Escape a string for XML text and attribute values; strips XML-illegal control characters. */
export function escapeXml(value: string): string {
  let cleaned = "";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) continue;
    cleaned += value[index];
  }
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/\r/g, "&#13;")
    .replace(/\n/g, "&#10;")
    .replace(/\t/g, "&#9;");
}

/** Load Asset bytes needed by static renders: image previews get bytes, media stays metadata. */
export function renderAssetsForBoard(db: Database, board: ExportBoard): Map<string, RenderAsset> {
  const assets = new Map<string, RenderAsset>();
  for (const [assetId, meta] of board.assets) {
    let bytes: Uint8Array = new Uint8Array(0);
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

export function diagramsForBoard(board: ExportBoard): Map<string, RenderDiagramRef> {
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

export function boardRenderInput(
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

/** First-frame PNGs for GIF Assets referenced as decorations in the snapshot's diagrams. */
export function gifFirstFramesForSnapshot(
  db: Database,
  snapshot: ExportGardenSnapshot,
): Map<string, Uint8Array> {
  const frames = new Map<string, Uint8Array>();
  for (const board of snapshot.boards) {
    for (const diagram of board.diagrams) {
      for (const node of diagram.graph.nodes) {
        const assetId = node.gifAssetId;
        if (!assetId || frames.has(assetId)) continue;
        const found = readAssetBytes(db, assetId);
        const frame = found ? gifFirstFramePng(found.bytes) : null;
        if (frame) frames.set(assetId, frame.png);
      }
      for (const edge of diagram.graph.edges) {
        const assetId = edge.gifAssetId;
        if (!assetId || frames.has(assetId)) continue;
        const found = readAssetBytes(db, assetId);
        const frame = found ? gifFirstFramePng(found.bytes) : null;
        if (frame) frames.set(assetId, frame.png);
      }
    }
  }
  return frames;
}

export function diagramGifFrames(db: Database, diagram: ExportDiagram): Map<string, Uint8Array> {
  const frames = new Map<string, Uint8Array>();
  const assetIds = new Set<string>();
  for (const node of diagram.graph.nodes) {
    if (node.gifAssetId) assetIds.add(node.gifAssetId);
  }
  for (const edge of diagram.graph.edges) {
    if (edge.gifAssetId) assetIds.add(edge.gifAssetId);
  }
  for (const assetId of assetIds) {
    const found = readAssetBytes(db, assetId);
    const frame = found ? gifFirstFramePng(found.bytes) : null;
    if (frame) frames.set(assetId, frame.png);
  }
  return frames;
}

/** Render one Board with the ticket-21 static renderer (single-frame GIFs, charts, diagrams). */
export async function renderBoardPngPage(
  db: Database,
  board: ExportBoard,
  boardTitles: Map<string, string>,
): Promise<RenderedPngPage> {
  const rendered = await renderBoardPng({
    ...boardRenderInput(db, board, boardTitles),
    scale: 2,
  });
  return {
    title: board.info.title,
    png: rendered.png,
    width: rendered.width,
    height: rendered.height,
  };
}

/**
 * Render one Diagram Card with the ticket-21 static renderers. Native graphs render
 * from the graph; read-only Mermaid diagrams render their source panel from the Board.
 */
export async function renderDiagramPngPage(
  db: Database,
  board: ExportBoard,
  diagram: ExportDiagram,
  boardTitles: Map<string, string>,
): Promise<RenderedPngPage> {
  if (diagram.graph.nodes.length > 0) {
    const rendered = await renderDiagramPng(diagram.graph, diagramGifFrames(db, diagram), {
      theme: diagram.theme,
      icons: diagram.icons,
      scale: 2,
    });
    return {
      title: diagram.title || "Diagram",
      png: rendered.png,
      width: rendered.width,
      height: rendered.height,
    };
  }
  const card = board.cards.find((item) => item.id === diagram.card_id);
  if (!card) throw new Error(`Diagram Card ${diagram.card_id} was not found.`);
  const input = boardRenderInput(db, board, boardTitles);
  const ref = diagramsForBoard(board).get(diagram.card_id) ?? null;
  const rendered = await renderCardPng({
    card,
    diagram: ref,
    assets: input.assets,
    scale: 2,
  });
  return {
    title: diagram.title || "Diagram",
    png: rendered.png,
    width: rendered.width,
    height: rendered.height,
  };
}
