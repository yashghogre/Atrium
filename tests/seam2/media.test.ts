import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { callListBoards, callTool, connectMcp, type McpSession } from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";
const GIF_B64 = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const PDF_BYTES = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
);

interface MediaCard {
  id: string;
  board_id: string;
  kind: string;
  body: { text: string; asset_id?: string; filename?: string };
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  style: Record<string, unknown>;
  rev: number;
  media?: {
    id: string;
    mime: string;
    size: number;
    width: number | null;
    height: number | null;
    filename: string | null;
  } | null;
}

interface ContentBlock {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;
let session: McpSession | null = null;

beforeEach(() => {
  ws = new TestWorkspace();
  session = null;
});

afterEach(async () => {
  if (session) await session.close().catch(() => {});
  session = null;
  await ws.dispose();
});

test("create_nodes creates media Cards from file paths and Asset ids, get_node returns media metadata, and get_media returns image content", async () => {
  const garden = ws.initGarden("alpha");
  const mediaDir = path.join(garden.dir, "media");
  mkdirSync(mediaDir, { recursive: true });
  const nested = path.join(garden.dir, "src", "nested");
  mkdirSync(nested, { recursive: true });
  const pngBytes = Buffer.from(PNG_B64, "base64");
  const gifBytes = Buffer.from(GIF_B64, "base64");
  writeFileSync(path.join(mediaDir, "shot.png"), pngBytes);
  writeFileSync(path.join(mediaDir, "anim.gif"), gifBytes);
  writeFileSync(path.join(mediaDir, "doc.pdf"), PDF_BYTES);
  const pngHash = createHash("sha256").update(pngBytes).digest("hex");
  const gifHash = createHash("sha256").update(gifBytes).digest("hex");
  const pdfHash = createHash("sha256").update(PDF_BYTES).digest("hex");

  session = await connectMcp(ws, { cwd: nested });
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callTool<{ ok: boolean; ids: string[]; cards: MediaCard[] }>(
    session,
    "create_nodes",
    {
      board_id: map.id,
      nodes: [
        {
          kind: "image",
          file_path: "media/shot.png",
          caption: "Screenshot",
          x: 10,
          y: 20,
          rot: 3,
          style: { source: "agent" },
        },
        { kind: "gif", file_path: "media/anim.gif" },
        { kind: "file/pdf", file_path: "media/doc.pdf" },
        {
          kind: "image",
          asset_id: pngHash,
          filename: "shot-2.png",
          caption: "Second reference",
        },
      ],
    },
  );
  expect(created.isError).toBe(false);
  expect(created.result?.ok).toBe(true);
  expect(created.result?.ids).toHaveLength(4);
  const [imageCard, gifCard, pdfCard, secondImage] = created.result?.cards ?? [];
  if (!imageCard || !gifCard || !pdfCard || !secondImage) {
    throw new Error("Expected four media cards");
  }
  expect(imageCard).toMatchObject({
    kind: "image",
    body: { text: "Screenshot", asset_id: pngHash, filename: "shot.png" },
    x: 10,
    y: 20,
    rot: 3,
    style: { source: "agent" },
    rev: 1,
  });
  expect(gifCard).toMatchObject({
    kind: "gif",
    body: { asset_id: gifHash, filename: "anim.gif" },
  });
  expect(pdfCard).toMatchObject({
    kind: "file/pdf",
    body: { asset_id: pdfHash, filename: "doc.pdf" },
  });
  expect(secondImage).toMatchObject({
    kind: "image",
    body: { text: "Second reference", asset_id: pngHash, filename: "shot-2.png" },
  });

  const node = await callTool<MediaCard>(session, "get_node", { id: imageCard.id });
  expect(node.isError).toBe(false);
  expect(node.result).toMatchObject({
    id: imageCard.id,
    kind: "image",
    body: { text: "Screenshot", asset_id: pngHash },
  });
  expect(node.result?.media).toMatchObject({
    id: pngHash,
    mime: "image/png",
    size: pngBytes.length,
    width: 2,
    height: 2,
    filename: "shot.png",
  });

  const pdfNode = await callTool<MediaCard>(session, "get_node", { id: pdfCard.id });
  expect(pdfNode.result?.media).toMatchObject({
    id: pdfHash,
    mime: "application/pdf",
    size: PDF_BYTES.length,
    filename: "doc.pdf",
  });

  const mediaResponse = await session.client.callTool({
    name: "get_media",
    arguments: { asset_id: pngHash },
  });
  expect(mediaResponse.isError).toBeFalsy();
  const mediaBlocks = mediaResponse.content as ContentBlock[];
  const pngText = JSON.parse(mediaBlocks.find((block) => block.type === "text")?.text ?? "{}");
  expect(pngText).toMatchObject({
    id: pngHash,
    mime: "image/png",
    size: pngBytes.length,
    width: 2,
    height: 2,
    filename: "shot.png",
    media_class: "image",
  });
  const pngImage = mediaBlocks.find((block) => block.type === "image");
  expect(pngImage?.mimeType).toBe("image/png");
  expect(Buffer.from(pngImage?.data ?? "", "base64").equals(pngBytes)).toBe(true);
  expect(mediaResponse.structuredContent).toMatchObject({ id: pngHash, media_class: "image" });

  const gifResponse = await session.client.callTool({
    name: "get_media",
    arguments: { asset_id: gifHash },
  });
  expect(gifResponse.isError).toBeFalsy();
  const gifBlocks = gifResponse.content as ContentBlock[];
  const gifImage = gifBlocks.find((block) => block.type === "image");
  expect(gifImage?.mimeType).toBe("image/gif");
  expect(Buffer.from(gifImage?.data ?? "", "base64").equals(gifBytes)).toBe(true);
  expect(JSON.parse(gifBlocks.find((block) => block.type === "text")?.text ?? "{}")).toMatchObject({
    id: gifHash,
    media_class: "gif",
  });

  const pdfResponse = await session.client.callTool({
    name: "get_media",
    arguments: { asset_id: pdfHash },
  });
  expect(pdfResponse.isError).toBeFalsy();
  const pdfBlocks = pdfResponse.content as ContentBlock[];
  expect(pdfBlocks.some((block) => block.type === "image")).toBe(false);
  expect(JSON.parse(pdfBlocks.find((block) => block.type === "text")?.text ?? "{}")).toMatchObject({
    id: pdfHash,
    mime: "application/pdf",
    filename: "doc.pdf",
    media_class: "pdf",
  });

  const updated = await callTool<{ ok: boolean; cards: MediaCard[] }>(session, "update_nodes", {
    nodes: [
      {
        id: imageCard.id,
        patch: { body: { text: "Agent caption" } },
        expected_rev: 1,
      },
    ],
  });
  expect(updated.isError).toBe(false);
  expect(updated.result?.cards[0]).toMatchObject({
    id: imageCard.id,
    body: { text: "Agent caption", asset_id: pngHash, filename: "shot.png" },
    rev: 2,
  });
});

test("get_media and media Card creation return structured invalid and not_found errors", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const missingMedia = await callTool(session, "get_media", { asset_id: "not-a-hash" });
  expect(missingMedia.isError).toBe(true);
  expect(missingMedia.error?.code).toBe("invalid");

  const unknownMedia = await callTool(session, "get_media", { asset_id: "0".repeat(64) });
  expect(unknownMedia.isError).toBe(true);
  expect(unknownMedia.error?.code).toBe("not_found");

  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["missing file path", { kind: "image", file_path: "media/does-not-exist.png" }, "invalid"],
    [
      "file path on a text Card",
      { kind: "sticky", file_path: "media/does-not-exist.png" },
      "invalid",
    ],
    ["missing kind for file path", { file_path: "media/does-not-exist.png" }, "invalid"],
    ["media Card without Asset", { kind: "image", body: { text: "No asset" } }, "invalid"],
    ["unknown Asset id", { kind: "image", asset_id: "f".repeat(64) }, "not_found"],
  ];
  for (const [label, node, code] of cases) {
    const result = await callTool(session, "create_nodes", { board_id: map.id, nodes: [node] });
    expect(result.isError, label).toBe(true);
    expect(result.error?.code, label).toBe(code);
  }
});

test("file_path must be relative and resolve inside the Garden folder after symlinks", async () => {
  const garden = ws.initGarden("alpha");
  const mediaDir = path.join(garden.dir, "media");
  mkdirSync(mediaDir, { recursive: true });
  const pngBytes = Buffer.from(PNG_B64, "base64");
  writeFileSync(path.join(mediaDir, "inside.png"), pngBytes);
  const outsideFile = path.join(ws.root, "outside.png");
  writeFileSync(outsideFile, pngBytes);
  symlinkSync(outsideFile, path.join(mediaDir, "escape-file.png"));
  symlinkSync(ws.root, path.join(garden.dir, "escape-dir"));

  session = await connectMcp(ws, { cwd: garden.dir });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const rejected = [
    path.join(mediaDir, "inside.png"),
    "../outside.png",
    "media/../../outside.png",
    "media/escape-file.png",
    "escape-dir/outside.png",
  ];
  for (const filePath of rejected) {
    const result = await callTool(session, "create_nodes", {
      board_id: map.id,
      nodes: [{ kind: "image", file_path: filePath }],
    });
    expect(result.isError, filePath).toBe(true);
    expect(result.error?.code, filePath).toBe("invalid");
  }
  const cardsAfter = await callTool<{ cards: unknown[] }>(session, "get_board_outline", {
    board_id: map.id,
  });
  expect(cardsAfter.result?.cards).toEqual([]);

  const allowed = await callTool<{
    cards: Array<{ kind: string; body: { asset_id?: string; filename?: string } }>;
  }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      { kind: "image", file_path: "media/inside.png" },
      { kind: "image", file_path: "media/../media/inside.png" },
    ],
  });
  expect(allowed.isError).toBe(false);
  expect(allowed.result?.cards.map((card) => card.body.filename)).toEqual([
    "inside.png",
    "inside.png",
  ]);
});
