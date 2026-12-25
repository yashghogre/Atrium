import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  callAddDiagramNodes,
  callConnectDiagramNodes,
  callCreateDiagram,
  callGetDiagram,
  callListBoards,
  callTool,
  callUpdateDiagramNodes,
  connectMcp,
  type McpSession,
} from "../helpers/mcp";
import { type OpenResult, REPO_ROOT, TestWorkspace } from "../helpers/workspace";

const HEART_GIF = new Uint8Array(
  readFileSync(path.join(REPO_ROOT, "packages/core/assets/gif-pack/heart.gif")),
);
const PNG_1X1 = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z7ZkAAAAASUVORK5CYII=",
    "base64",
  ),
);
const OVERSIZE_GIF = (() => {
  const bytes = new Uint8Array(2 * 1024 * 1024 + 1);
  bytes.set(HEART_GIF);
  return bytes;
})();

interface AssetMeta {
  id: string;
  mime: string;
  size: number;
  filename: string | null;
}

interface RenderMetadata {
  target: { type: string; id: string };
  mime: string;
  width: number;
  height: number;
  bytes: number;
  scale: number;
  single_frame: boolean;
  decorations: Array<{
    element_type: string;
    element_id: string;
    gifAssetId: string;
    placement: string;
    diagram_id: string;
    card_id: string;
  }>;
}

interface RenderOutcome {
  isError: boolean;
  metadata?: RenderMetadata;
  error?: { code: string; message: string };
  png?: Uint8Array;
  imageCount: number;
}

setDefaultTimeout(25_000);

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

async function uploadAsset(
  open: OpenResult,
  gardenId: string,
  bytes: Uint8Array,
  mime: string,
  filename: string,
): Promise<AssetMeta> {
  const response = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${gardenId}/assets?filename=${encodeURIComponent(filename)}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${open.token}`, "content-type": mime },
      body: Buffer.from(bytes),
    },
  );
  const payload = (await response.json()) as { asset: AssetMeta };
  if (response.status !== 201) {
    throw new Error(`Asset upload failed: ${response.status} ${JSON.stringify(payload)}`);
  }
  return payload.asset;
}

async function callRenderPng(
  activeSession: McpSession,
  args: Record<string, unknown>,
): Promise<RenderOutcome> {
  const response = await activeSession.client.callTool({ name: "render_png", arguments: args });
  const blocks = (response.content ?? []) as Array<{
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
  }>;
  const textBlock = blocks.find((block) => block.type === "text");
  const imageBlocks = blocks.filter((block) => block.type === "image");
  let parsed: { error?: { code: string; message: string } } | null = null;
  try {
    parsed = textBlock?.text ? JSON.parse(textBlock.text) : null;
  } catch {
    parsed = { error: { code: "invalid", message: textBlock?.text ?? "" } };
  }
  if (response.isError) {
    return { isError: true, error: parsed?.error, imageCount: imageBlocks.length };
  }
  const image = imageBlocks[0];
  if (!image?.data || image.mimeType !== "image/png") {
    return { isError: false, metadata: parsed as RenderMetadata, imageCount: imageBlocks.length };
  }
  return {
    isError: false,
    metadata: parsed as RenderMetadata,
    png: new Uint8Array(Buffer.from(image.data, "base64")),
    imageCount: imageBlocks.length,
  };
}

function expectPngHeader(png: Uint8Array | undefined, metadata: RenderMetadata): void {
  if (!png) throw new Error("Expected PNG bytes");
  expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect(view.getUint32(16)).toBe(metadata.width);
  expect(view.getUint32(20)).toBe(metadata.height);
  expect(metadata.mime).toBe("image/png");
  expect(metadata.single_frame).toBe(true);
  expect(metadata.bytes).toBe(png.length);
  expect(metadata.width).toBeGreaterThan(0);
  expect(metadata.height).toBeGreaterThan(0);
}

test("diagram tools attach and remove GIF Decorations and render_png returns single-frame PNG metadata", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "GIF Agent" });

  const heart = await uploadAsset(open, garden.id, HEART_GIF, "image/gif", "heart.gif");
  const png = await uploadAsset(open, garden.id, PNG_1X1, "image/png", "pixel.png");
  const huge = await uploadAsset(open, garden.id, OVERSIZE_GIF, "image/gif", "huge.gif");

  const tools = await session.client.listTools();
  const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
  expect(byName.get("render_png")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("render_png")?.inputSchema.required ?? []).toContain("target");

  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "flowchart",
    title: "Agent decorations",
  });
  const diagramId = created.result?.diagram_id;
  if (!diagramId) throw new Error("Expected diagram id");
  const cardId = created.result?.card_id;
  if (!cardId) throw new Error("Expected card id");

  const added = await callAddDiagramNodes(session, {
    diagram_id: diagramId,
    nodes: [
      { id: "n1", shape: "box", label: "API" },
      { id: "n2", shape: "diamond", label: "Auth?" },
    ],
    expected_rev: 1,
  });
  expect(added.isError).toBe(false);
  const connected = await callConnectDiagramNodes(session, {
    diagram_id: diagramId,
    edges: [{ id: "e1", from: "n1", to: "n2", label: "calls" }],
    expected_rev: 2,
  });
  expect(connected.isError).toBe(false);

  const nodeDecorated = await callUpdateDiagramNodes(session, {
    diagram_id: diagramId,
    nodes: [{ id: "n1", patch: { gifAssetId: heart.id, gifPlacement: "background" } }],
    expected_rev: 3,
  });
  expect(nodeDecorated.isError).toBe(false);
  expect(nodeDecorated.result).toMatchObject({ ok: true, rev: 4 });
  expect(nodeDecorated.result?.nodes[0]).toMatchObject({
    id: "n1",
    gifAssetId: heart.id,
    gifPlacement: "background",
  });

  // connect_diagram_nodes updates the existing edge's sticker in place (same endpoints).
  const edgeDecorated = await callConnectDiagramNodes(session, {
    diagram_id: diagramId,
    edges: [{ id: "e1", from: "n1", to: "n2", gifAssetId: heart.id, gifPlacement: "head" }],
    expected_rev: 4,
  });
  expect(edgeDecorated.isError).toBe(false);
  expect(edgeDecorated.result).toMatchObject({ ok: true, ids: ["e1"], rev: 5 });
  expect(edgeDecorated.result?.edges).toHaveLength(1);
  expect(edgeDecorated.result?.edges[0]).toMatchObject({
    id: "e1",
    from: "n1",
    to: "n2",
    gifAssetId: heart.id,
    gifPlacement: "head",
  });

  const read = await callGetDiagram(session, { diagram_id: diagramId });
  expect(read.isError).toBe(false);
  expect(read.result?.rev).toBe(5);
  expect(read.result?.graph.nodes[0]).toMatchObject({
    id: "n1",
    gifAssetId: heart.id,
    gifPlacement: "background",
  });
  expect(read.result?.graph.nodes[1]?.gifAssetId).toBeUndefined();
  expect(read.result?.graph.edges).toHaveLength(1);
  expect(read.result?.graph.edges[0]).toMatchObject({
    id: "e1",
    gifAssetId: heart.id,
    gifPlacement: "head",
  });
  expect(read.result?.mermaid).toBe(
    [
      "flowchart TB",
      '  n1["API"]',
      '  n2{"Auth?"}',
      '  n1 e1@-->|"calls"| n2',
      "%% gif n1: background, e1: head",
    ].join("\n"),
  );

  const badCases: Array<
    [
      string,
      () => Promise<{ isError: boolean; error?: { code: string; message: string } }>,
      string,
      string,
    ]
  > = [
    [
      "non-GIF asset",
      () =>
        callUpdateDiagramNodes(session as McpSession, {
          diagram_id: diagramId,
          nodes: [{ id: "n1", patch: { gifAssetId: png.id } }],
          expected_rev: 5,
        }),
      "invalid",
      "not a GIF",
    ],
    [
      "oversized GIF",
      () =>
        callUpdateDiagramNodes(session as McpSession, {
          diagram_id: diagramId,
          nodes: [{ id: "n1", patch: { gifAssetId: huge.id } }],
          expected_rev: 5,
        }),
      "invalid",
      "2 MB",
    ],
    [
      "missing asset",
      () =>
        callUpdateDiagramNodes(session as McpSession, {
          diagram_id: diagramId,
          nodes: [{ id: "n1", patch: { gifAssetId: "2".repeat(64) } }],
          expected_rev: 5,
        }),
      "not_found",
      "was not found",
    ],
    [
      "edge with oversized GIF",
      () =>
        callConnectDiagramNodes(session as McpSession, {
          diagram_id: diagramId,
          edges: [{ id: "e1", from: "n1", to: "n2", gifAssetId: huge.id }],
          expected_rev: 5,
        }),
      "invalid",
      "2 MB",
    ],
    [
      "edge endpoint change on existing edge",
      () =>
        callConnectDiagramNodes(session as McpSession, {
          diagram_id: diagramId,
          edges: [{ id: "e1", from: "n2", to: "n1", gifAssetId: heart.id }],
          expected_rev: 5,
        }),
      "invalid",
      "already connects",
    ],
  ];
  for (const [label, call, code, messagePart] of badCases) {
    const outcome = await call();
    expect(outcome.isError, `${label}: isError`).toBe(true);
    expect(outcome.error?.code, `${label}: code`).toBe(code);
    expect(outcome.error?.message, `${label}: message`).toContain(messagePart);
  }
  const unchanged = await callGetDiagram(session, { diagram_id: diagramId });
  expect(unchanged.result?.rev).toBe(5);

  const logBefore = await callTool<{ latest_rev: number }>(session, "changes_since", {});
  const latestBefore = logBefore.result?.latest_rev;

  // Decorated diagram renders one static frame with decoration metadata.
  const diagramRender = await callRenderPng(session, {
    target: { type: "diagram", id: diagramId },
  });
  expect(diagramRender.isError).toBe(false);
  expect(diagramRender.imageCount).toBe(1);
  if (!diagramRender.metadata) throw new Error("Expected render metadata");
  expectPngHeader(diagramRender.png, diagramRender.metadata);
  expect(diagramRender.metadata.target).toEqual({ type: "diagram", id: diagramId });
  expect(diagramRender.metadata.decorations).toEqual([
    {
      element_type: "node",
      element_id: "n1",
      gifAssetId: heart.id,
      placement: "background",
      diagram_id: diagramId,
      card_id: cardId,
    },
    {
      element_type: "edge",
      element_id: "e1",
      gifAssetId: heart.id,
      placement: "head",
      diagram_id: diagramId,
      card_id: cardId,
    },
  ]);

  const scaledRender = await callRenderPng(session, {
    target: { type: "diagram", id: diagramId },
    options: { scale: 1 },
  });
  expect(scaledRender.isError).toBe(false);
  if (!scaledRender.metadata) throw new Error("Expected scaled metadata");
  expect(scaledRender.metadata.scale).toBe(1);
  expect(scaledRender.metadata.width).toBeLessThan(diagramRender.metadata.width);
  expectPngHeader(scaledRender.png, scaledRender.metadata);

  // Card and Board targets render the same first-frame decorations.
  const cardRender = await callRenderPng(session, { target: { type: "card", id: cardId } });
  expect(cardRender.isError).toBe(false);
  if (!cardRender.metadata) throw new Error("Expected card metadata");
  expectPngHeader(cardRender.png, cardRender.metadata);
  expect(cardRender.metadata.target).toEqual({ type: "card", id: cardId });
  expect(cardRender.metadata.decorations).toHaveLength(2);
  expect(cardRender.metadata.decorations.map((item) => item.element_id)).toEqual(["n1", "e1"]);

  const boardRender = await callRenderPng(session, { target: { type: "board", id: map.id } });
  expect(boardRender.isError).toBe(false);
  if (!boardRender.metadata) throw new Error("Expected board metadata");
  expectPngHeader(boardRender.png, boardRender.metadata);
  expect(boardRender.metadata.target).toEqual({ type: "board", id: map.id });
  expect(boardRender.metadata.decorations).toEqual(diagramRender.metadata.decorations);

  // Rendering is read-only: no new change rows and no revision bump.
  const logAfter = await callTool<{ latest_rev: number }>(session, "changes_since", {});
  expect(logAfter.result?.latest_rev).toBe(latestBefore);
  expect((await callGetDiagram(session, { diagram_id: diagramId })).result?.rev).toBe(5);

  const unknownTargetType = await callRenderPng(session, {
    target: { type: "canvas", id: cardId },
  });
  expect(unknownTargetType.isError).toBe(true);
  expect(unknownTargetType.imageCount).toBe(0);
  const blankTarget = await callRenderPng(session, {
    target: { type: "diagram", id: "   " },
  });
  expect(blankTarget.isError).toBe(true);
  expect(blankTarget.error?.code).toBe("invalid");
  expect(blankTarget.error?.message).toContain("non-empty id");
  const missingTarget = await callRenderPng(session, {
    target: { type: "diagram", id: "missing-diagram" },
  });
  expect(missingTarget.isError).toBe(true);
  expect(missingTarget.error?.code).toBe("not_found");
  const badScale = await callRenderPng(session, {
    target: { type: "diagram", id: diagramId },
    options: { scale: -1 },
  });
  expect(badScale.isError).toBe(true);
  expect(badScale.error?.code).toBe("invalid");

  // Removing decorations through the diagram tools clears the metadata and Mermaid comment.
  const edgeRemoved = await callConnectDiagramNodes(session, {
    diagram_id: diagramId,
    edges: [{ id: "e1", from: "n1", to: "n2", gifAssetId: null }],
    expected_rev: 5,
  });
  expect(edgeRemoved.isError).toBe(false);
  expect(edgeRemoved.result?.rev).toBe(6);
  expect(edgeRemoved.result?.edges[0]?.gifAssetId).toBeUndefined();
  expect(edgeRemoved.result?.edges[0]?.gifPlacement).toBeUndefined();
  const nodeRemoved = await callUpdateDiagramNodes(session, {
    diagram_id: diagramId,
    nodes: [{ id: "n1", patch: { gifAssetId: null } }],
    expected_rev: 6,
  });
  expect(nodeRemoved.isError).toBe(false);
  expect(nodeRemoved.result?.rev).toBe(7);
  expect(nodeRemoved.result?.nodes[0]?.gifAssetId).toBeUndefined();
  const plain = await callGetDiagram(session, { diagram_id: diagramId });
  expect(plain.result?.mermaid).toBe(
    ["flowchart TB", '  n1["API"]', '  n2{"Auth?"}', '  n1 e1@-->|"calls"| n2'].join("\n"),
  );
  const plainRender = await callRenderPng(session, {
    target: { type: "diagram", id: diagramId },
  });
  expect(plainRender.isError).toBe(false);
  expect(plainRender.metadata?.decorations).toEqual([]);
});
