import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  gifFirstFramePng,
  renderDiagramPng,
  renderDiagramSvg,
} from "../../packages/core/src/diagramRender";
import { type OpenResult, REPO_ROOT, TestWorkspace } from "../helpers/workspace";

const HEART_GIF = new Uint8Array(
  readFileSync(path.join(REPO_ROOT, "packages/core/assets/gif-pack/heart.gif")),
);
const SPARKLE_GIF = new Uint8Array(
  readFileSync(path.join(REPO_ROOT, "packages/core/assets/gif-pack/sparkle.gif")),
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
const FAKE_GIF = new TextEncoder().encode("not a gif at all");

interface AssetMeta {
  id: string;
  mime: string;
  size: number;
  filename: string | null;
}

interface NodeDto {
  id: string;
  label: string;
  gifAssetId?: string;
  gifPlacement?: string;
}

interface EdgeDto {
  id: string;
  from: string;
  to: string;
  label: string;
  gifAssetId?: string;
  gifPlacement?: string;
}

interface DiagramDto {
  id: string;
  card_id: string;
  rev: number;
  graph: { nodes: NodeDto[]; edges: EdgeDto[] };
  mermaid: string;
  source_text: string;
  source_hash: string;
}

interface ErrorBody {
  error: { code: string; message: string };
}

interface ChangeRow {
  rev: number;
  op: string;
}

const PLAIN_MERMAID = [
  "flowchart TB",
  '  n1["API"]',
  '  n2{"Auth?"}',
  '  n1 e1@-->|"calls"| n2',
].join("\n");

setDefaultTimeout(25_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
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
  const payload = (await response.json()) as { asset: AssetMeta } & ErrorBody;
  if (response.status !== 201) {
    throw new Error(`Asset upload failed: ${response.status} ${JSON.stringify(payload)}`);
  }
  return payload.asset;
}

async function setupDiagram(open: OpenResult): Promise<{
  diagram: DiagramDto;
  boardId: string;
  cardId: string;
}> {
  const listed = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const board = listed.body.boards.find((item) => item.space === "map");
  if (!board) throw new Error("Expected Map board");
  const created = await ws.api<{ diagram: DiagramDto; card: { id: string } }>(
    open,
    `/api/boards/${board.id}/diagrams`,
    { method: "POST", body: { diagram_type: "flowchart", title: "Decorated flow" } },
  );
  expect(created.status).toBe(201);
  const addNodes = await ws.api<{ diagram: DiagramDto }>(
    open,
    `/api/diagrams/${created.body.diagram.id}/nodes`,
    {
      method: "POST",
      body: {
        expected_rev: 1,
        nodes: [
          { id: "n1", shape: "box", label: "API" },
          { id: "n2", shape: "diamond", label: "Auth?" },
        ],
      },
    },
  );
  expect(addNodes.status).toBe(201);
  const connect = await ws.api<{ diagram: DiagramDto }>(
    open,
    `/api/diagrams/${created.body.diagram.id}/edges`,
    {
      method: "POST",
      body: { expected_rev: 2, edges: [{ id: "e1", from: "n1", to: "n2", label: "calls" }] },
    },
  );
  expect(connect.status).toBe(201);
  expect(connect.body.diagram.mermaid).toBe(PLAIN_MERMAID);
  return {
    diagram: connect.body.diagram,
    boardId: board.id,
    cardId: created.body.card.id,
  };
}

test("attaches, updates, removes and persists node and edge GIF Decorations with Mermaid comments", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const { diagram } = await setupDiagram(open);
  const heart = await uploadAsset(open, garden.id, HEART_GIF, "image/gif", "heart.gif");
  const sparkle = await uploadAsset(open, garden.id, SPARKLE_GIF, "image/gif", "sparkle.gif");
  const id = diagram.id;

  const listedAssets = await ws.api<{ assets: AssetMeta[] }>(
    open,
    `/api/gardens/${garden.id}/assets?mime=image/gif`,
  );
  expect(listedAssets.status).toBe(200);
  expect(listedAssets.body.assets.map((asset) => asset.id).sort()).toEqual(
    [heart.id, sparkle.id].sort(),
  );

  const nodeDecorated = await ws.api<{ diagram: DiagramDto; nodes: NodeDto[] } & ErrorBody>(
    open,
    `/api/diagrams/${id}/nodes`,
    {
      method: "PATCH",
      body: {
        expected_rev: 3,
        nodes: [
          { id: "n1", patch: { gifAssetId: heart.id, gifPlacement: "background" } },
          { id: "n2", patch: { gifAssetId: sparkle.id } },
        ],
      },
    },
  );
  expect(nodeDecorated.status, JSON.stringify(nodeDecorated.body)).toBe(200);
  expect(nodeDecorated.body.nodes[0]).toMatchObject({
    id: "n1",
    gifAssetId: heart.id,
    gifPlacement: "background",
  });
  expect(nodeDecorated.body.nodes[1]).toMatchObject({
    id: "n2",
    gifAssetId: sparkle.id,
    gifPlacement: "tile",
  });
  expect(nodeDecorated.body.diagram.rev).toBe(4);
  expect(nodeDecorated.body.diagram.mermaid).toBe(
    `${PLAIN_MERMAID}\n%% gif n1: background, n2: tile`,
  );
  expect(nodeDecorated.body.diagram.source_text).toBe(nodeDecorated.body.diagram.mermaid);

  const edgeDecorated = await ws.api<{ diagram: DiagramDto; edges: EdgeDto[] } & ErrorBody>(
    open,
    `/api/diagrams/${id}/edges`,
    {
      method: "PATCH",
      body: {
        expected_rev: 4,
        edges: [{ id: "e1", patch: { gifAssetId: heart.id, gifPlacement: "head" } }],
      },
    },
  );
  expect(edgeDecorated.status).toBe(200);
  expect(edgeDecorated.body.edges[0]).toMatchObject({
    id: "e1",
    gifAssetId: heart.id,
    gifPlacement: "head",
  });
  expect(edgeDecorated.body.diagram.mermaid).toBe(
    `${PLAIN_MERMAID}\n%% gif n1: background, n2: tile, e1: head`,
  );
  // Semantic Mermaid lines stay byte-identical; only the trailing comment is added.
  expect(edgeDecorated.body.diagram.mermaid.split("\n").slice(0, -1).join("\n")).toBe(
    PLAIN_MERMAID,
  );

  // connect_diagram_nodes creates decorated edges and updates an existing edge's decoration.
  const secondEdge = await ws.api<{ diagram: DiagramDto; edges: EdgeDto[] } & ErrorBody>(
    open,
    `/api/diagrams/${id}/edges`,
    {
      method: "POST",
      body: {
        expected_rev: 5,
        edges: [
          {
            id: "e2",
            from: "n2",
            to: "n1",
            gifAssetId: sparkle.id,
            gifPlacement: "midpoint",
          },
        ],
      },
    },
  );
  expect(secondEdge.status).toBe(201);
  expect(secondEdge.body.edges[0]).toMatchObject({
    id: "e2",
    gifAssetId: sparkle.id,
    gifPlacement: "midpoint",
  });
  const updatedEdge = await ws.api<{ diagram: DiagramDto; edges: EdgeDto[] } & ErrorBody>(
    open,
    `/api/diagrams/${id}/edges`,
    {
      method: "POST",
      body: {
        expected_rev: 6,
        edges: [{ id: "e2", from: "n2", to: "n1", gifPlacement: "head" }],
      },
    },
  );
  expect(updatedEdge.status).toBe(201);
  expect(updatedEdge.body.edges).toHaveLength(1);
  expect(updatedEdge.body.edges[0]).toMatchObject({
    id: "e2",
    gifAssetId: sparkle.id,
    gifPlacement: "head",
  });
  expect(updatedEdge.body.diagram.graph.edges).toHaveLength(2);

  // Placement-only updates keep the GIF, and null removes both fields.
  const placement = await ws.api<{ diagram: DiagramDto; nodes: NodeDto[] } & ErrorBody>(
    open,
    `/api/diagrams/${id}/nodes`,
    {
      method: "PATCH",
      body: { expected_rev: 7, nodes: [{ id: "n1", patch: { gifPlacement: "tile" } }] },
    },
  );
  expect(placement.status).toBe(200);
  expect(placement.body.nodes[0]).toMatchObject({
    gifAssetId: heart.id,
    gifPlacement: "tile",
  });

  const read = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${id}`);
  expect(read.status).toBe(200);
  expect(read.body.diagram.graph.nodes[0]).toMatchObject({
    gifAssetId: heart.id,
    gifPlacement: "tile",
  });
  expect(read.body.diagram.graph.edges[0]).toMatchObject({
    gifAssetId: heart.id,
    gifPlacement: "head",
  });

  // Removing a decoration is undoable through the shared history path.
  const removed = await ws.api<{ diagram: DiagramDto; nodes: NodeDto[] } & ErrorBody>(
    open,
    `/api/diagrams/${id}/nodes`,
    {
      method: "PATCH",
      body: { expected_rev: 8, nodes: [{ id: "n1", patch: { gifAssetId: null } }] },
    },
  );
  expect(removed.status).toBe(200);
  expect(removed.body.nodes[0].gifAssetId).toBeUndefined();
  expect(removed.body.nodes[0].gifPlacement).toBeUndefined();
  expect(removed.body.diagram.mermaid).toBe(
    `${PLAIN_MERMAID}\n  n2 e2@--> n1\n%% gif n2: tile, e1: head, e2: head`,
  );
  const undo = await ws.api<{ ok: boolean }>(open, `/api/gardens/${garden.id}/undo`, {
    method: "POST",
  });
  expect(undo.status).toBe(200);
  const restored = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${id}`);
  expect(restored.body.diagram.graph.nodes[0]).toMatchObject({
    gifAssetId: heart.id,
    gifPlacement: "tile",
  });
  expect(restored.body.diagram.rev).toBe(10);

  const log = await ws.api<{ changes: ChangeRow[] }>(open, `/api/gardens/${garden.id}/changes`);
  const ops = log.body.changes.map((change) => change.op);
  expect(ops).toContain("diagrams.nodes.update");
  expect(ops).toContain("diagrams.edges.update");
  expect(ops).toContain("diagrams.edges.connect");
  expect(ops.at(-1)).toBe("undo");

  // Decorations survive a full daemon restart.
  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await ws.api<{ diagram: DiagramDto }>(reopened, `/api/diagrams/${id}`);
  expect(persisted.status).toBe(200);
  expect(persisted.body.diagram).toMatchObject({ rev: 10 });
  expect(persisted.body.diagram.graph.nodes[0]).toMatchObject({
    id: "n1",
    gifAssetId: heart.id,
    gifPlacement: "tile",
  });
  expect(persisted.body.diagram.graph.nodes[1]).toMatchObject({
    id: "n2",
    gifAssetId: sparkle.id,
    gifPlacement: "tile",
  });
  expect(persisted.body.diagram.graph.edges[0]).toMatchObject({
    id: "e1",
    gifAssetId: heart.id,
    gifPlacement: "head",
  });
  expect(persisted.body.diagram.graph.edges[1]).toMatchObject({
    id: "e2",
    gifAssetId: sparkle.id,
    gifPlacement: "head",
  });
});

test("rejects missing, non-GIF, oversized and fake GIF Assets without changing the diagram", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const { diagram } = await setupDiagram(open);
  const id = diagram.id;
  const png = await uploadAsset(open, garden.id, PNG_1X1, "image/png", "pixel.png");
  const huge = await uploadAsset(open, garden.id, OVERSIZE_GIF, "image/gif", "huge.gif");
  const fake = await uploadAsset(open, garden.id, FAKE_GIF, "image/gif", "fake.gif");

  const before = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${id}`);
  const cases: Array<[string, unknown, number, string, string]> = [
    [
      "missing asset",
      { nodes: [{ id: "n1", patch: { gifAssetId: "0".repeat(64) } }] },
      404,
      "not_found",
      "was not found",
    ],
    [
      "non-GIF asset",
      { nodes: [{ id: "n1", patch: { gifAssetId: png.id } }] },
      400,
      "invalid",
      "not a GIF",
    ],
    [
      "oversized GIF",
      { nodes: [{ id: "n1", patch: { gifAssetId: huge.id } }] },
      400,
      "invalid",
      "2 MB",
    ],
    [
      "fake GIF bytes",
      { nodes: [{ id: "n1", patch: { gifAssetId: fake.id } }] },
      400,
      "invalid",
      "not a valid GIF",
    ],
    [
      "malformed asset id",
      { nodes: [{ id: "n1", patch: { gifAssetId: "not-an-asset" } }] },
      400,
      "invalid",
      "Asset id",
    ],
    [
      "placement without GIF",
      { nodes: [{ id: "n1", patch: { gifPlacement: "background" } }] },
      400,
      "invalid",
      "requires a gifAssetId",
    ],
    [
      "null asset with placement",
      { nodes: [{ id: "n1", patch: { gifAssetId: null, gifPlacement: "tile" } }] },
      400,
      "invalid",
      "without a gifAssetId",
    ],
  ];
  for (const [label, body, status, code, messagePart] of cases) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/nodes`, {
      method: "PATCH",
      body: { expected_rev: 3, ...(body as Record<string, unknown>) },
    });
    expect(response.status, `${label}: status`).toBe(status);
    expect(response.body.error.code, `${label}: code`).toBe(code);
    expect(response.body.error.message, `${label}: message`).toContain(messagePart);
  }

  const badEdges: Array<[string, unknown, number, string, string]> = [
    [
      "connect with oversized GIF",
      { edges: [{ from: "n1", to: "n2", gifAssetId: huge.id }] },
      400,
      "invalid",
      "2 MB",
    ],
    [
      "connect with missing GIF",
      { edges: [{ from: "n1", to: "n2", gifAssetId: "1".repeat(64) }] },
      404,
      "not_found",
      "was not found",
    ],
  ];
  for (const [label, body, status, code, messagePart] of badEdges) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/edges`, {
      method: "POST",
      body: { expected_rev: 3, ...(body as Record<string, unknown>) },
    });
    expect(response.status, `${label}: status`).toBe(status);
    expect(response.body.error.code, `${label}: code`).toBe(code);
    expect(response.body.error.message, `${label}: message`).toContain(messagePart);
  }
  const badEdgePatch = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/edges`, {
    method: "PATCH",
    body: { expected_rev: 3, edges: [{ id: "e1", patch: { gifAssetId: png.id } }] },
  });
  expect(badEdgePatch.status).toBe(400);
  expect(badEdgePatch.body.error.code).toBe("invalid");

  const after = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${id}`);
  expect(after.body.diagram.rev).toBe(before.body.diagram.rev);
  expect(after.body.diagram.graph).toEqual(before.body.diagram.graph);
  expect(after.body.diagram.mermaid).toBe(PLAIN_MERMAID);

  // Removing an absent decoration is a harmless no-op that still leaves no fields behind.
  const removed = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${id}/nodes`, {
    method: "PATCH",
    body: { expected_rev: 3, nodes: [{ id: "n1", patch: { gifAssetId: null } }] },
  });
  expect(removed.status).toBe(200);
  expect(removed.body.diagram.graph.nodes[0]?.gifAssetId).toBeUndefined();
});

test("single-frame render helpers are deterministic and use only the first GIF frame", async () => {
  const firstFrame = gifFirstFramePng(HEART_GIF);
  expect(firstFrame).not.toBeNull();
  if (!firstFrame) throw new Error("Expected a decoded GIF frame");
  expect(firstFrame.width).toBe(40);
  expect(firstFrame.height).toBe(40);
  expect(Array.from(firstFrame.png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(Array.from(gifFirstFramePng(HEART_GIF)?.png ?? [])).toEqual(Array.from(firstFrame.png));

  const assetId = "a".repeat(64);
  const graph = {
    nodes: [
      {
        id: "n1",
        kind: "shape" as const,
        shape: "box" as const,
        label: "API",
        x: 40,
        y: 40,
        w: 180,
        h: 64,
        gifAssetId: assetId,
        gifPlacement: "tile" as const,
      },
      {
        id: "n2",
        kind: "shape" as const,
        shape: "diamond" as const,
        label: "Auth?",
        x: 340,
        y: 60,
        w: 150,
        h: 84,
        gifAssetId: assetId,
        gifPlacement: "background" as const,
      },
    ],
    edges: [
      {
        id: "e1",
        from: "n1",
        to: "n2",
        label: "calls",
        style: "dashed" as const,
        arrow: "both" as const,
        routing: "arc" as const,
        gifAssetId: assetId,
        gifPlacement: "head" as const,
      },
      {
        id: "e2",
        from: "n2",
        to: "n1",
        label: "",
        style: "solid" as const,
        arrow: "forward" as const,
        routing: "elbow" as const,
        gifAssetId: assetId,
        gifPlacement: "midpoint" as const,
      },
    ],
  };
  const assets = new Map([[assetId, HEART_GIF]]);
  const dataUri = `data:image/png;base64,${Buffer.from(firstFrame.png).toString("base64")}`;

  const svgOne = renderDiagramSvg(graph, assets, { prefix: "test" });
  const svgTwo = renderDiagramSvg(graph, assets, { prefix: "test" });
  expect(svgOne.svg).toBe(svgTwo.svg);
  expect(svgOne.width).toBeGreaterThan(0);
  expect(svgOne.height).toBeGreaterThan(0);
  expect(svgOne.decorations).toEqual([
    { element_type: "node", element_id: "n1", gifAssetId: assetId, placement: "tile" },
    { element_type: "node", element_id: "n2", gifAssetId: assetId, placement: "background" },
    { element_type: "edge", element_id: "e1", gifAssetId: assetId, placement: "head" },
    { element_type: "edge", element_id: "e2", gifAssetId: assetId, placement: "midpoint" },
  ]);
  // Exactly one embedded first-frame image per decoration, never an animated GIF.
  expect(svgOne.svg.split(dataUri).length - 1).toBe(4);
  expect(svgOne.svg).not.toContain("data:image/gif");
  expect(svgOne.svg).toContain(">API<");
  expect(svgOne.svg).toContain(">calls<");

  const pngOne = await renderDiagramPng(graph, assets, { scale: 1, prefix: "test" });
  const pngTwo = await renderDiagramPng(graph, assets, { scale: 1, prefix: "test" });
  expect(Array.from(pngOne.png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(pngOne.width).toBe(pngTwo.width);
  expect(pngOne.height).toBe(pngTwo.height);
  expect(Buffer.compare(Buffer.from(pngOne.png), Buffer.from(pngTwo.png))).toBe(0);
  expect(pngOne.decorations).toHaveLength(4);
});

test("oversized GIF headers fail validation and rendering gracefully without allocating decoded buffers", async () => {
  const hugeHeader = new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00,
  ]);
  expect(gifFirstFramePng(hugeHeader)).toBeNull();
  const rendered = renderDiagramSvg(
    {
      nodes: [
        {
          id: "n1",
          kind: "shape",
          shape: "box",
          label: "Huge",
          x: 40,
          y: 40,
          w: 160,
          h: 60,
          gifAssetId: "a".repeat(64),
          gifPlacement: "background",
        },
      ],
      edges: [],
    },
    new Map([["a".repeat(64), hugeHeader]]),
  );
  expect(rendered.svg).not.toContain("data:image/png");
  expect(rendered.svg).toContain(">Huge<");

  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const upload = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${garden.id}/assets?filename=huge.gif`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${open.token}`, "content-type": "image/gif" },
      body: Buffer.from(hugeHeader),
    },
  );
  expect(upload.status).toBe(400);
  const payload = (await upload.json()) as { error?: { code?: string; message?: string } };
  expect(payload.error?.code).toBe("invalid");
  expect(payload.error?.message).toContain("GIF dimensions");
});
