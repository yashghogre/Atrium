import type { ExportGardenSnapshot } from "./collect";
import { buildStoredZip, mermaidFileName } from "./text";

export interface MermaidFile {
  filename: string;
  content: string;
}

/** One `.mmd` file per diagram: generated Mermaid for native graphs, stored source for read-only types. */
export function collectMermaidFiles(
  snapshot: ExportGardenSnapshot,
  mermaidPrefix: string | null,
): MermaidFile[] {
  const files: MermaidFile[] = [];
  for (const board of snapshot.boards) {
    for (const diagram of board.diagrams) {
      const filename = mermaidFileName(mermaidPrefix, board.info, {
        id: diagram.id,
        title: diagram.title,
      });
      const content = diagram.mermaid.endsWith("\n") ? diagram.mermaid : `${diagram.mermaid}\n`;
      files.push({ filename, content });
    }
  }
  return files;
}

/** ZIP archive with one `.mmd` entry per diagram (store-only, deterministic). */
export function buildMermaidZip(files: readonly MermaidFile[]): Uint8Array {
  const encoder = new TextEncoder();
  return buildStoredZip(
    files.map((file) => ({ filename: file.filename, data: encoder.encode(file.content) })),
  );
}
