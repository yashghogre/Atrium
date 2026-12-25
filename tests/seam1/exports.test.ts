import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gifFirstFramePng } from "../../packages/core/src/diagramRender";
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
const AUDIO_SENTINEL = "ATRIUM_SECRET_AUDIO_BYTES_NEVER_INLINE";
const VIDEO_SENTINEL = "ATRIUM_SECRET_VIDEO_BYTES_NEVER_INLINE";
const VIDEO_BYTES = new TextEncoder().encode(`ftypmp42${VIDEO_SENTINEL}`);
const VOICE_FILE = new TextEncoder().encode(`OggS${AUDIO_SENTINEL}`);
const PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");

interface AssetMeta {
  id: string;
  mime: string;
  size: number;
  filename: string | null;
}

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  parent_id: string | null;
  body: Record<string, unknown>;
  rev: number;
}

interface BoardDto {
  id: string;
  title: string;
  space: string;
  rev: number;
}

interface DiagramDto {
  id: string;
  card_id: string;
  rev: number;
  mermaid: string;
}

interface ErrorBody {
  error: { code: string; message: string };
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

setDefaultTimeout(40_000);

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

async function createCard(
  open: OpenResult,
  boardId: string,
  card: Record<string, unknown>,
): Promise<CardDto> {
  const response = await ws.api<{ cards: CardDto[] } & ErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    { method: "POST", body: { cards: [card] } },
  );
  if (response.status !== 201) {
    throw new Error(`create card failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  const created = response.body.cards[0];
  if (!created) throw new Error("Expected created card");
  return created;
}

async function fetchBinary(
  open: OpenResult,
  apiPath: string,
): Promise<{ status: number; bytes: Uint8Array; headers: Headers }> {
  const response = await fetch(`http://127.0.0.1:${open.port}${apiPath}`, {
    headers: { authorization: `Bearer ${open.token}` },
  });
  return {
    status: response.status,
    bytes: new Uint8Array(await response.arrayBuffer()),
    headers: response.headers,
  };
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function atriumOf(element: Record<string, unknown> | undefined): Record<string, unknown> {
  const custom = element?.customData as { atrium?: Record<string, unknown> } | undefined;
  if (!custom?.atrium) throw new Error("Element has no customData.atrium");
  return custom.atrium;
}

function canvasAtrium(node: Record<string, unknown> | undefined): Record<string, unknown> {
  const atrium = node?.atrium as Record<string, unknown> | undefined;
  if (!atrium) throw new Error("Canvas node has no atrium metadata");
  return atrium;
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function zipEntries(
  bytes: Uint8Array,
): Array<{ filename: string; content: string; method: number }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: Array<{ filename: string; content: string; method: number }> = [];
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const filename = decode(bytes.subarray(nameStart, nameStart + nameLength));
    const dataStart = nameStart + nameLength + extraLength;
    const content = decode(bytes.subarray(dataStart, dataStart + size));
    entries.push({ filename, content, method });
    offset = dataStart + size;
  }
  return entries;
}

interface Fixture {
  open: OpenResult;
  gardenId: string;
  mapBoard: BoardDto;
  workBoard: BoardDto;
  cardIds: Record<string, string>;
  frameId: string;
  edgeId: string;
  mapDiagramId: string;
  workDiagramId: string;
  sequenceDiagramId: string;
  assets: {
    heart: AssetMeta;
    sparkle: AssetMeta;
    png: AssetMeta;
    video: AssetMeta;
    pdf: AssetMeta;
    voice: AssetMeta;
  };
}

async function seedGarden(): Promise<Fixture> {
  const garden = ws.initGarden("Atrium Test Garden");
  const open = await ws.open("Atrium Test Garden");
  open.gardenId = garden.id;
  const boards = await ws.api<{ boards: BoardDto[] }>(open, `/api/gardens/${garden.id}/boards`);
  const mapBoard = boards.body.boards.find((board) => board.space === "map");
  if (!mapBoard) throw new Error("Expected Map board");
  const workCreated = await ws.api<{ board: BoardDto }>(open, `/api/gardens/${garden.id}/boards`, {
    method: "POST",
    body: { type: "plan", space: "work", title: "Delivery plan" },
  });
  expect(workCreated.status).toBe(201);
  const workBoard = workCreated.body.board;

  const heart = await uploadAsset(open, garden.id, HEART_GIF, "image/gif", "heart.gif");
  const sparkle = await uploadAsset(open, garden.id, SPARKLE_GIF, "image/gif", "sparkle.gif");
  const png = await uploadAsset(open, garden.id, PNG_1X1, "image/png", "pixel.png");
  const video = await uploadAsset(open, garden.id, VIDEO_BYTES, "video/mp4", "clip.mp4");
  const pdf = await uploadAsset(open, garden.id, PDF_BYTES, "application/pdf", "spec.pdf");
  const voice = await uploadAsset(open, garden.id, VOICE_FILE, "audio/ogg", "note.ogg");

  const frame = await createCard(open, mapBoard.id, {
    kind: "frame",
    body: { text: "Launch frame" },
    x: 0,
    y: 0,
    w: 560,
    h: 260,
  });
  const sticky = await createCard(open, mapBoard.id, {
    kind: "sticky",
    body: { text: "Ship export panel" },
    parent_id: frame.id,
    x: 30,
    y: 48,
    w: 240,
    h: 170,
    status: "in progress",
    tags: ["export", "ui"],
    source_paths: ["src/export.ts"],
    verified_commit: "abc1234",
  });
  const chart = await createCard(open, mapBoard.id, {
    kind: "chart",
    body: {
      chartType: "bar",
      columns: ["Stage", "Count"],
      rows: [
        { label: "Plan", value: 4 },
        { label: "Build", value: 7 },
        { label: "Review", value: 3 },
      ],
    },
    x: 620,
    y: 0,
    w: 360,
    h: 260,
  });
  const imageCard = await createCard(open, mapBoard.id, {
    kind: "image",
    body: { asset_id: png.id, filename: "pixel.png", text: "Pixel image" },
    x: 620,
    y: 300,
    w: 300,
    h: 220,
  });
  const gifCard = await createCard(open, mapBoard.id, {
    kind: "gif",
    body: { asset_id: heart.id, filename: "heart.gif", text: "Heart gif" },
    x: 940,
    y: 300,
    w: 300,
    h: 220,
  });
  const voiceCard = await createCard(open, mapBoard.id, {
    kind: "voice",
    body: { asset_id: voice.id, filename: "note.ogg", text: "Voice caption" },
    x: 0,
    y: 320,
    w: 300,
    h: 150,
  });
  const videoCard = await createCard(open, mapBoard.id, {
    kind: "video",
    body: { asset_id: video.id, filename: "clip.mp4", text: "Demo clip" },
    x: 0,
    y: 500,
    w: 300,
    h: 200,
  });
  const pdfCard = await createCard(open, mapBoard.id, {
    kind: "file/pdf",
    body: { asset_id: pdf.id, filename: "spec.pdf", text: "Spec sheet" },
    x: 320,
    y: 500,
    w: 300,
    h: 180,
  });
  const portal = await createCard(open, mapBoard.id, {
    kind: "portal",
    body: { text: "See delivery plan", target_board_id: workBoard.id },
    x: 320,
    y: 320,
    w: 260,
    h: 120,
  });

  // Native diagram on the Map Board with icon, shapes, nested group, legend, note,
  // theme preset, overrides, routed edges and GIF Decorations.
  const mapDiagramCreated = await ws.api<{ diagram: DiagramDto; card: CardDto }>(
    open,
    `/api/boards/${mapBoard.id}/diagrams`,
    {
      method: "POST",
      body: { diagram_type: "flowchart", title: "Export flow", x: 1280, y: 0, w: 760, h: 560 },
    },
  );
  expect(mapDiagramCreated.status).toBe(201);
  const mapDiagramId = mapDiagramCreated.body.diagram.id;
  const addNodes = await ws.api<{ diagram: DiagramDto } & ErrorBody>(
    open,
    `/api/diagrams/${mapDiagramId}/nodes`,
    {
      method: "POST",
      body: {
        nodes: [
          { id: "g1", kind: "group", label: "Backend", x: 20, y: 20, w: 460, h: 400 },
          {
            id: "n1",
            shape: "box",
            label: "API",
            x: 40,
            y: 80,
            w: 140,
            h: 52,
            parentId: "g1",
          },
          {
            id: "n2",
            icon: "logos:postgres",
            label: "Database",
            x: 300,
            y: 60,
            w: 124,
            h: 104,
            parentId: "g1",
          },
          {
            id: "n3",
            shape: "cloud",
            label: "Queue",
            x: 60,
            y: 260,
            w: 156,
            h: 76,
            style: { fill: "amber" },
            gifAssetId: heart.id,
            gifPlacement: "background",
          },
          {
            id: "l1",
            kind: "legend",
            label: "Legend",
            items: ["Service", "Database"],
            x: 520,
            y: 60,
            w: 220,
            h: 132,
          },
          {
            id: "t1",
            kind: "note",
            label: "Note",
            text: "Keep exports read-only",
            x: 520,
            y: 260,
            w: 220,
            h: 108,
            gifAssetId: sparkle.id,
            gifPlacement: "tile",
          },
        ],
      },
    },
  );
  expect(addNodes.status).toBe(201);
  const edges = await ws.api<{ diagram: DiagramDto } & ErrorBody>(
    open,
    `/api/diagrams/${mapDiagramId}/edges`,
    {
      method: "POST",
      body: {
        edges: [
          {
            id: "e1",
            from: "n1",
            to: "n2",
            label: "queries",
            style: "dashed",
            arrow: "both",
            routing: "arc",
            override: { color: "blue", width: 3 },
          },
          {
            id: "e2",
            from: "n2",
            to: "n3",
            label: "writes",
            arrow: "forward",
            routing: "elbow",
            gifAssetId: sparkle.id,
            gifPlacement: "midpoint",
          },
        ],
      },
    },
  );
  expect(edges.status).toBe(201);
  const theme = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${mapDiagramId}/theme`, {
    method: "PATCH",
    body: { preset: "pastel", typeface: "clean" },
  });
  expect(theme.status).toBe(200);
  const edge = await ws.api<{ edges: Array<{ id: string }> }>(
    open,
    `/api/boards/${mapBoard.id}/edges`,
    {
      method: "POST",
      body: { edges: [{ from_id: sticky.id, to_id: chart.id, label: "tracked by" }] },
    },
  );
  expect(edge.status).toBe(201);
  const edgeId = edge.body.edges[0]?.id;
  if (!edgeId) throw new Error("Expected card edge");

  // Work Board: heading, code, table, line and pie charts, text note, native diagram
  // and a read-only Mermaid sequence diagram.
  const heading = await createCard(open, workBoard.id, {
    kind: "heading",
    body: { text: "Delivery plan" },
    x: 0,
    y: 0,
    w: 340,
    h: 90,
  });
  const code = await createCard(open, workBoard.id, {
    kind: "code",
    body: { text: "const answer = 42;" },
    x: 0,
    y: 110,
    w: 340,
    h: 140,
  });
  const table = await createCard(open, workBoard.id, {
    kind: "table",
    body: { text: "Stage | Owner\nPlan | Ada\nBuild | Lin" },
    x: 0,
    y: 270,
    w: 340,
    h: 150,
  });
  const lineChart = await createCard(open, workBoard.id, {
    kind: "chart",
    body: {
      chartType: "line",
      columns: ["Day", "Velocity"],
      rows: [
        { label: "Mon", value: 2.5 },
        { label: "Tue", value: 5 },
      ],
    },
    x: 380,
    y: 0,
    w: 360,
    h: 240,
  });
  const pieChart = await createCard(open, workBoard.id, {
    kind: "chart",
    body: {
      chartType: "pie",
      columns: ["Area", "Share"],
      rows: [
        { label: "API", value: 60 },
        { label: "Web", value: 40 },
      ],
    },
    x: 380,
    y: 260,
    w: 360,
    h: 240,
  });
  const note = await createCard(open, workBoard.id, {
    kind: "note",
    body: { text: "Release checklist" },
    x: 0,
    y: 450,
    w: 340,
    h: 150,
  });

  const workDiagramCreated = await ws.api<{ diagram: DiagramDto; card: CardDto }>(
    open,
    `/api/boards/${workBoard.id}/diagrams`,
    {
      method: "POST",
      body: { diagram_type: "architecture", title: "Deploy flow", x: 780, y: 0, w: 640, h: 360 },
    },
  );
  expect(workDiagramCreated.status).toBe(201);
  const workDiagramId = workDiagramCreated.body.diagram.id;
  const workNodes = await ws.api<{ diagram: DiagramDto }>(
    open,
    `/api/diagrams/${workDiagramId}/nodes`,
    {
      method: "POST",
      body: {
        nodes: [
          { id: "d1", shape: "cylinder", label: "Artifacts", x: 40, y: 60, w: 132, h: 68 },
          { id: "d2", shape: "document", label: "Release notes", x: 240, y: 60, w: 140, h: 64 },
        ],
      },
    },
  );
  expect(workNodes.status).toBe(201);
  const workEdges = await ws.api<{ diagram: DiagramDto }>(
    open,
    `/api/diagrams/${workDiagramId}/edges`,
    {
      method: "POST",
      body: { edges: [{ id: "f1", from: "d1", to: "d2", label: "publishes" }] },
    },
  );
  expect(workEdges.status).toBe(201);

  const imported = await ws.api<{ diagram: DiagramDto; card: CardDto } & ErrorBody>(
    open,
    `/api/boards/${workBoard.id}/diagrams/import`,
    {
      method: "POST",
      body: {
        title: "Handshake",
        x: 780,
        y: 400,
        source: "sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi",
      },
    },
  );
  expect(imported.status).toBe(201);
  const sequenceDiagramId = imported.body.diagram.id;

  return {
    open,
    gardenId: garden.id,
    mapBoard,
    workBoard,
    frameId: frame.id,
    edgeId,
    mapDiagramId,
    workDiagramId,
    sequenceDiagramId,
    cardIds: {
      sticky: sticky.id,
      chart: chart.id,
      image: imageCard.id,
      gif: gifCard.id,
      voice: voiceCard.id,
      video: videoCard.id,
      pdf: pdfCard.id,
      portal: portal.id,
      heading: heading.id,
      code: code.id,
      table: table.id,
      lineChart: lineChart.id,
      pieChart: pieChart.id,
      note: note.id,
    },
    assets: { heart, sparkle, png, video, pdf, voice },
  };
}

test("exports a Board and the whole Garden to SVG, PNG and PDF static renders with charts, diagrams and first-frame GIFs", async () => {
  const fixture = await seedGarden();
  const { open } = fixture;
  const boardPrefix = `/api/boards/${fixture.mapBoard.id}/export`;

  const svgRes = await fetchBinary(open, `${boardPrefix}/svg`);
  expect(svgRes.status).toBe(200);
  expect(svgRes.headers.get("content-type")).toContain("image/svg+xml");
  expect(svgRes.headers.get("content-disposition")).toContain(".svg");
  const svg = decode(svgRes.bytes);
  expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svg.endsWith("</svg>")).toBe(true);
  // Cards of every kind: text, charts, media placeholders, portal, frame and edges.
  for (const text of [
    "Ship export panel",
    "Launch frame",
    "tracked by",
    "Plan",
    "Build",
    "Review",
    "Pixel image",
    "Heart gif",
    "VOICE",
    "Voice caption",
    "clip.mp4",
    "PDF",
    "spec.pdf",
    "Spec sheet",
    "Open board → Delivery plan",
  ]) {
    expect(svg, `SVG should contain ${text}`).toContain(text);
  }
  expect(svg).toContain('data-card-kind="chart"');
  expect(svg).toContain('data-chart-type="bar"');
  expect(svg).toContain(`data-frame-id="${fixture.frameId}"`);
  // Diagram content: icons, shapes, groups, legends, notes, theme and edge styles.
  for (const text of [
    ">API<",
    ">Database<",
    ">Queue<",
    ">Backend<",
    ">Legend<",
    ">Service<",
    ">Keep exports read-only<",
    ">queries<",
    ">writes<",
  ]) {
    expect(svg, `SVG should contain diagram label ${text}`).toContain(text);
  }
  expect(svg).toContain('data-node-icon="logos:postgres"');
  expect(svg).toContain('data-node-shape="cloud"');
  expect(svg).toContain('stroke-dasharray="7 5"');
  expect(svg).toContain('fill="#fbbf24"');
  expect(svg).toContain('fill="#fdf2f8"');
  expect(svg).toContain('stroke="#60a5fa"');
  expect(svg).toContain("marker-start=");
  expect(svg).toContain("marker-end=");
  expect(svg).toContain('data-edge-routing="arc"');
  expect(svg).toContain('data-edge-style="dashed"');
  expect(svg).toContain('fill="#336791"');
  // GIF Decorations and GIF Cards embed only the first frame as PNG, never GIF bytes.
  const heartFrame = gifFirstFramePng(HEART_GIF);
  if (!heartFrame) throw new Error("Expected heart first frame");
  const heartUri = `data:image/png;base64,${Buffer.from(heartFrame.png).toString("base64")}`;
  const sparkleFrame = gifFirstFramePng(SPARKLE_GIF);
  if (!sparkleFrame) throw new Error("Expected sparkle first frame");
  const sparkleUri = `data:image/png;base64,${Buffer.from(sparkleFrame.png).toString("base64")}`;
  expect(svg).toContain(heartUri);
  expect(svg).toContain(sparkleUri);
  expect(svg).toContain('data-edge-sticker="e2"');
  expect(svg).not.toContain("data:image/gif");
  expect(svg).not.toContain("GIF89a");
  expect(svg).not.toContain(AUDIO_SENTINEL);
  expect(svg).not.toContain(VIDEO_SENTINEL);

  // PNG: valid signature, non-empty, and dimensions match the PNG header.
  const pngRes = await fetchBinary(open, `${boardPrefix}/png`);
  expect(pngRes.status).toBe(200);
  expect(pngRes.headers.get("content-type")).toBe("image/png");
  expect(Array.from(pngRes.bytes.subarray(0, 8))).toEqual(PNG_SIGNATURE);
  const dims = pngDimensions(pngRes.bytes);
  expect(dims.width).toBeGreaterThan(480);
  expect(dims.height).toBeGreaterThan(320);
  expect(pngRes.bytes.length).toBeGreaterThan(5000);
  // Deterministic: the same export twice produces identical PNG bytes.
  const pngAgain = await fetchBinary(open, `${boardPrefix}/png`);
  expect(Buffer.compare(Buffer.from(pngRes.bytes), Buffer.from(pngAgain.bytes))).toBe(0);

  // PDF: valid header/trailer and one page per Board.
  const pdfRes = await fetchBinary(open, `${boardPrefix}/pdf`);
  expect(pdfRes.status).toBe(200);
  expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
  const pdfText = Buffer.from(pdfRes.bytes).toString("latin1");
  expect(pdfText.startsWith("%PDF-1.4")).toBe(true);
  expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);
  expect(pdfText).toMatch(/\/Type \/Page\b/);
  expect(pdfText).toContain("/Count 1");
  expect(pdfText).toContain("/MediaBox [0 0 ");

  // Garden renders: stacked SVG with both Boards and multi-page PDF.
  const gardenSvgRes = await fetchBinary(open, `/api/gardens/${fixture.gardenId}/export/svg`);
  expect(gardenSvgRes.status).toBe(200);
  const gardenSvg = decode(gardenSvgRes.bytes);
  expect(gardenSvg.startsWith("<svg")).toBe(true);
  for (const text of [
    `MAP / ${fixture.mapBoard.title}`,
    "WORK / Delivery plan",
    "INBOX / ",
    "Ship export panel",
    "const answer = 42;",
    ">Artifacts<",
    ">Release notes<",
    ">Plan<",
    ">API<",
    "sequenceDiagram",
  ]) {
    expect(gardenSvg, `Garden SVG should contain ${text}`).toContain(text);
  }
  expect(gardenSvg).toContain(heartUri);
  expect(gardenSvg).not.toContain("data:image/gif");
  const mapOnlySvgHeight = Number(/height="(\d+)"/.exec(svg)?.[1] ?? 0);
  const gardenHeight = Number(/height="(\d+)"/.exec(gardenSvg)?.[1] ?? 0);
  expect(gardenHeight).toBeGreaterThan(mapOnlySvgHeight * 2);

  const gardenPngRes = await fetchBinary(open, `/api/gardens/${fixture.gardenId}/export/png`);
  expect(gardenPngRes.status).toBe(200);
  expect(Array.from(gardenPngRes.bytes.subarray(0, 8))).toEqual(PNG_SIGNATURE);
  expect(pngDimensions(gardenPngRes.bytes).height).toBeGreaterThan(dims.height);

  const gardenPdfRes = await fetchBinary(open, `/api/gardens/${fixture.gardenId}/export/pdf`);
  expect(gardenPdfRes.status).toBe(200);
  const gardenPdf = Buffer.from(gardenPdfRes.bytes).toString("latin1");
  expect(gardenPdf.startsWith("%PDF-1.4")).toBe(true);
  // Map, the Delivery plan Board and the fixed Inbox Board each get one page.
  expect(gardenPdf).toContain("/Count 3");
  expect(gardenPdf.match(/\/Type \/Page\b/g)?.length).toBe(3);
  expect(gardenPdf.trimEnd().endsWith("%%EOF")).toBe(true);
});

test("exports Markdown snapshots, JSON Canvas, Excalidraw, Mermaid ZIPs and per-diagram .mmd with stable ids and media references", async () => {
  const fixture = await seedGarden();
  const { open } = fixture;
  const boardPrefix = `/api/boards/${fixture.mapBoard.id}/export`;
  const gardenPrefix = `/api/gardens/${fixture.gardenId}/export`;
  const audioBase64 = Buffer.from(VOICE_FILE).toString("base64").slice(0, 24);
  const videoBase64 = Buffer.from(VIDEO_BYTES).toString("base64").slice(0, 24);

  // Markdown snapshot.
  const mdRes = await fetchBinary(open, `${boardPrefix}/md`);
  expect(mdRes.status).toBe(200);
  expect(mdRes.headers.get("content-type")).toContain("text/markdown");
  const md = decode(mdRes.bytes);
  for (const text of [
    fixture.frameId,
    fixture.cardIds.sticky,
    fixture.cardIds.chart,
    fixture.cardIds.portal,
    fixture.edgeId,
    "Ship export panel",
    "in progress",
    "export",
    "ui",
    "src/export.ts",
    "abc1234",
    "Launch frame",
    "tracked by",
    `atrium-asset:${fixture.assets.voice.id}`,
    "note.ogg",
    "Voice caption",
    `atrium-asset:${fixture.assets.video.id}`,
    "clip.mp4",
    `atrium-asset:${fixture.assets.pdf.id}`,
    "spec.pdf",
    "| Plan | 4 |",
    "| Build | 7 |",
    "See delivery plan",
    "Delivery plan",
  ]) {
    expect(md, `Markdown should contain ${text}`).toContain(text);
  }
  expect(md).toContain("```mermaid");
  expect(md).toContain("flowchart TB");
  expect(md).toContain('n1["API"]');
  expect(md).toContain("queries");
  expect(md).not.toContain(AUDIO_SENTINEL);
  expect(md).not.toContain(VIDEO_SENTINEL);
  expect(md).not.toContain(audioBase64);
  expect(md).not.toContain(videoBase64);
  expect(md).not.toContain("data:audio");
  expect(md).toMatch(/[a-z0-9-]+\.mmd/);
  expect(md).toContain(fixture.mapDiagramId);

  const gardenMd = decode((await fetchBinary(open, `${gardenPrefix}/md`)).bytes);
  for (const text of [
    "Delivery plan",
    "const answer = 42;",
    "Stage | Owner",
    "| Mon | 2.5 |",
    "| API | 60 |",
    "sequenceDiagram",
    "Alice->>Bob: Hello",
    fixture.workDiagramId,
    fixture.sequenceDiagramId,
  ]) {
    expect(gardenMd, `Garden Markdown should contain ${text}`).toContain(text);
  }
  expect(gardenMd).not.toContain(AUDIO_SENTINEL);
  expect(gardenMd).not.toContain(VIDEO_SENTINEL);

  // JSON Canvas (Board).
  const canvasRes = await fetchBinary(open, `${boardPrefix}/canvas`);
  expect(canvasRes.status).toBe(200);
  expect(canvasRes.headers.get("content-type")).toContain("application/json");
  const canvasRaw = decode(canvasRes.bytes);
  const canvas = JSON.parse(canvasRaw) as {
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
  };
  expect(Array.isArray(canvas.nodes)).toBe(true);
  expect(Array.isArray(canvas.edges)).toBe(true);
  const nodeById = new Map(canvas.nodes.map((node) => [String(node.id), node]));
  const frameNode = nodeById.get(fixture.frameId);
  expect(frameNode?.type).toBe("group");
  expect(frameNode?.label).toBe("Launch frame");
  const stickyNode = nodeById.get(fixture.cardIds.sticky);
  expect(stickyNode?.type).toBe("text");
  expect(String(stickyNode?.text)).toContain("Ship export panel");
  expect(canvasAtrium(stickyNode).frame_id).toBe(fixture.frameId);
  const chartNode = nodeById.get(fixture.cardIds.chart);
  expect(chartNode?.type).toBe("text");
  expect(String(chartNode?.text)).toContain("| Plan | 4 |");
  expect((canvasAtrium(chartNode).chart as { chartType: string }).chartType).toBe("bar");
  const voiceNode = nodeById.get(fixture.cardIds.voice);
  expect(voiceNode?.type).toBe("file");
  expect(voiceNode?.file).toBe(`atrium-asset://${fixture.assets.voice.id}`);
  expect((canvasAtrium(voiceNode).media as { mime: string }).mime).toBe("audio/ogg");
  const diagramNode = nodeById.get(
    canvas.nodes.find((node) => String((node.atrium as { kind?: string })?.kind) === "diagram")
      ?.id as string,
  );
  expect(diagramNode?.type).toBe("text");
  expect(String(diagramNode?.text)).toContain("```mermaid");
  expect(String(diagramNode?.text)).toContain('n1["API"]');
  expect(
    (canvasAtrium(diagramNode).diagram as { graph: { nodes: unknown[] } }).graph.nodes.length,
  ).toBe(6);
  const canvasEdge = canvas.edges.find((edge) => edge.id === fixture.edgeId);
  expect(canvasEdge).toMatchObject({
    fromNode: fixture.cardIds.sticky,
    toNode: fixture.cardIds.chart,
    label: "tracked by",
    toEnd: "arrow",
  });
  for (const edge of canvas.edges) {
    expect(nodeById.has(String(edge.fromNode))).toBe(true);
    expect(nodeById.has(String(edge.toNode))).toBe(true);
  }
  expect(canvasRaw).not.toContain(AUDIO_SENTINEL);
  expect(canvasRaw).not.toContain(VIDEO_SENTINEL);
  expect(canvasRaw).not.toContain(audioBase64);
  expect(canvasRaw).not.toContain(videoBase64);

  // JSON Canvas (Garden) wraps each Board in a stable-id group and shifts cards inside.
  const gardenCanvas = JSON.parse(
    decode((await fetchBinary(open, `${gardenPrefix}/canvas`)).bytes),
  ) as { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
  const gardenNodes = new Map(gardenCanvas.nodes.map((node) => [String(node.id), node]));
  const mapGroup = gardenNodes.get(fixture.mapBoard.id);
  expect(mapGroup?.type).toBe("group");
  expect(canvasAtrium(mapGroup).kind).toBe("atrium-board");
  expect(gardenNodes.get(fixture.workBoard.id)?.type).toBe("group");
  expect(gardenNodes.get(fixture.cardIds.heading)?.type).toBe("text");
  expect(gardenNodes.has(fixture.frameId)).toBe(true);
  const workGroupY = Number(gardenNodes.get(fixture.workBoard.id)?.y);
  const mapGroupY = Number(mapGroup?.y);
  expect(workGroupY).toBeGreaterThan(mapGroupY);
  const mapSticky = gardenNodes.get(fixture.cardIds.sticky);
  expect(Number(mapSticky?.y)).toBeGreaterThan(mapGroupY);
  expect(Number(mapSticky?.y)).toBeLessThan(workGroupY);

  // Excalidraw (Board).
  const excalidrawRes = await fetchBinary(open, `${boardPrefix}/excalidraw`);
  expect(excalidrawRes.status).toBe(200);
  const excalidrawRaw = decode(excalidrawRes.bytes);
  const scene = JSON.parse(excalidrawRaw) as {
    type: string;
    version: number;
    elements: Array<Record<string, unknown>>;
    appState: Record<string, unknown>;
    files: Record<string, unknown>;
  };
  expect(scene.type).toBe("excalidraw");
  expect(scene.version).toBe(2);
  expect(typeof scene.appState).toBe("object");
  expect(scene.files).toEqual({});
  expect(scene.elements.length).toBeGreaterThan(20);
  const ids = scene.elements.map((element) => String(element.id));
  expect(new Set(ids).size).toBe(ids.length);
  for (const element of scene.elements) {
    expect(typeof element.id).toBe("string");
    expect(typeof element.type).toBe("string");
    expect(typeof element.x).toBe("number");
    expect(typeof element.y).toBe("number");
    expect(typeof element.width).toBe("number");
    expect(typeof element.height).toBe("number");
    expect(typeof element.seed).toBe("number");
    expect(typeof element.versionNonce).toBe("number");
  }
  const frameElement = scene.elements.find((element) => element.id === fixture.frameId);
  expect(frameElement?.type).toBe("frame");
  expect(frameElement?.name).toBe("Launch frame");
  const stickyRect = scene.elements.find((element) => element.id === fixture.cardIds.sticky);
  expect(stickyRect?.type).toBe("rectangle");
  expect(stickyRect?.frameId).toBe(fixture.frameId);
  const stickyText = scene.elements.find(
    (element) => element.id === `${fixture.cardIds.sticky}-text`,
  );
  expect(stickyText?.type).toBe("text");
  expect(String(stickyText?.text)).toContain("Ship export panel");
  const edgeArrow = scene.elements.find((element) => element.id === fixture.edgeId);
  expect(edgeArrow?.type).toBe("arrow");
  expect(edgeArrow?.endArrowhead).toBe("arrow");
  const voiceRect = scene.elements.find((element) => element.id === fixture.cardIds.voice);
  expect(voiceRect?.type).toBe("rectangle");
  const voiceText = scene.elements.find(
    (element) => element.id === `${fixture.cardIds.voice}-text`,
  );
  const voiceMeta = atriumOf(voiceText).media as { assetId: string };
  expect(voiceMeta.assetId).toBe(fixture.assets.voice.id);
  expect(String(voiceText?.text)).toContain("VOICE");
  expect(String(voiceText?.text)).toContain("note.ogg");
  // Diagram shapes, labels, connectors and GIF references are Excalidraw elements.
  const diagramNodeElements = scene.elements.filter(
    (element) =>
      (element.customData as { atrium?: { kind?: string; nodeId?: string } })?.atrium?.kind ===
      "diagram-node",
  );
  expect(
    diagramNodeElements
      .map((element) => (element.customData as { atrium: { nodeId: string } }).atrium.nodeId)
      .sort(),
  ).toEqual(["g1", "l1", "n1", "n2", "n3", "t1"]);
  const iconNode = diagramNodeElements.find(
    (element) => (element.customData as { atrium: { nodeId: string } }).atrium.nodeId === "n2",
  );
  expect(iconNode?.type).toBe("rectangle");
  expect(atriumOf(iconNode).icon).toBe("logos:postgres");
  const decoratedNode = diagramNodeElements.find(
    (element) => (element.customData as { atrium: { nodeId: string } }).atrium.nodeId === "n3",
  );
  expect(atriumOf(decoratedNode).gifAssetId).toBe(fixture.assets.heart.id);
  const diagramTexts = scene.elements
    .filter((element) => element.type === "text")
    .map((element) => String(element.text));
  expect(diagramTexts.some((text) => text.includes("Database"))).toBe(true);
  expect(diagramTexts.some((text) => text.includes("queries"))).toBe(true);
  expect(diagramTexts.some((text) => text.includes("Keep exports read-only"))).toBe(true);
  const diagramEdgeElements = scene.elements.filter(
    (element) =>
      (element.customData as { atrium?: { kind?: string; edgeId?: string } })?.atrium?.kind ===
        "diagram-edge" &&
      (element.customData as { atrium: { edgeId: string } }).atrium.edgeId === "e1",
  );
  expect(diagramEdgeElements).toHaveLength(1);
  expect(diagramEdgeElements[0]?.type).toBe("arrow");
  expect(diagramEdgeElements[0]?.startArrowhead).toBe("arrow");
  expect(diagramEdgeElements[0]?.endArrowhead).toBe("arrow");
  expect(diagramEdgeElements[0]?.strokeStyle).toBe("dashed");
  expect(excalidrawRaw).not.toContain(AUDIO_SENTINEL);
  expect(excalidrawRaw).not.toContain(VIDEO_SENTINEL);
  expect(excalidrawRaw).not.toContain(audioBase64);
  expect(excalidrawRaw).not.toContain(videoBase64);
  // Deterministic output.
  const excalidrawAgain = decode((await fetchBinary(open, `${boardPrefix}/excalidraw`)).bytes);
  expect(excalidrawAgain).toBe(excalidrawRaw);

  // Excalidraw (Garden) includes both Boards with stable board wrapper ids.
  const gardenScene = JSON.parse(
    decode((await fetchBinary(open, `${gardenPrefix}/excalidraw`)).bytes),
  ) as { elements: Array<Record<string, unknown>> };
  const gardenIds = new Set(gardenScene.elements.map((element) => element.id));
  expect(gardenIds.has(fixture.mapBoard.id)).toBe(true);
  expect(gardenIds.has(fixture.workBoard.id)).toBe(true);
  expect(gardenIds.has(fixture.cardIds.heading)).toBe(true);
  expect(
    gardenScene.elements.some(
      (element) => element.id === `${fixture.workDiagramId}-node-d1` && element.type === "ellipse",
    ),
  ).toBe(true);
  expect(
    gardenScene.elements.some(
      (element) =>
        (element.customData as { atrium?: { diagramId?: string } })?.atrium?.diagramId ===
        fixture.sequenceDiagramId,
    ),
  ).toBe(true);

  // Per-diagram .mmd: one Board export → one entry; Garden → one entry per diagram.
  const boardZipRes = await fetchBinary(open, `${boardPrefix}/mmd`);
  expect(boardZipRes.status).toBe(200);
  expect(boardZipRes.headers.get("content-type")).toBe("application/zip");
  expect(boardZipRes.headers.get("content-disposition")).toContain(".zip");
  expect(Array.from(boardZipRes.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  const boardEntries = zipEntries(boardZipRes.bytes);
  expect(boardEntries).toHaveLength(1);
  expect(boardEntries[0]?.method).toBe(0);
  expect(boardEntries[0]?.filename.endsWith(".mmd")).toBe(true);
  expect(boardEntries[0]?.filename).toContain("export-flow");
  expect(boardEntries[0]?.content).toContain("flowchart TB");
  expect(boardEntries[0]?.content).toContain('n1["API"]');
  expect(boardEntries[0]?.content).toContain("queries");

  const gardenZipRes = await fetchBinary(open, `${gardenPrefix}/mmd`);
  expect(gardenZipRes.status).toBe(200);
  const gardenEntries = zipEntries(gardenZipRes.bytes);
  expect(gardenEntries).toHaveLength(3);
  const filenames = gardenEntries.map((entry) => entry.filename);
  expect(new Set(filenames).size).toBe(3);
  for (const entry of gardenEntries) {
    expect(entry.filename.endsWith(".mmd")).toBe(true);
    expect(entry.filename).toMatch(/^atrium-test-garden-/);
  }
  const deploy = gardenEntries.find((entry) => entry.filename.includes("deploy-flow"));
  expect(deploy?.content).toContain("flowchart TB");
  expect(deploy?.content).toContain('d1@{ shape: cyl, label: "Artifacts" }');
  const sequence = gardenEntries.find((entry) => entry.filename.includes("handshake"));
  expect(sequence?.content.trim()).toBe(
    "sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi",
  );
});

test("exports stay read-only in read-only Gardens, never touch Temporary Boards or change logs, and reject bad targets/formats", async () => {
  const fixture = await seedGarden();
  const { open } = fixture;
  const temp = await ws.api<{
    board: BoardDto & { temp_until: string | null; temporary: boolean };
  }>(open, `/api/gardens/${fixture.gardenId}/boards`, {
    method: "POST",
    body: { type: "plan", space: "work", title: "Scratch board", temporary: true },
  });
  expect(temp.status).toBe(201);
  const tempBoard = temp.body.board;
  await createCard(open, tempBoard.id, {
    kind: "sticky",
    body: { text: "Scratch note" },
  });

  const beforeChanges = await ws.api<{
    changes: Array<{ rev: number; op: string }>;
    latest_rev: number;
  }>(open, `/api/gardens/${fixture.gardenId}/changes`);
  // The Board list is read-only for live Temporary Boards, so it shows their untouched state.
  const tempState = async () => {
    const listed = await ws.api<{
      boards: Array<{ id: string; rev: number; temp_until: string | null }>;
    }>(open, `/api/gardens/${fixture.gardenId}/boards`);
    const found = listed.body.boards.find((board) => board.id === tempBoard.id);
    if (!found) throw new Error("Expected Temporary Board in list");
    return found;
  };
  const beforeTemp = await tempState();
  const beforeMap = await ws.api<{ board: BoardDto; cards: CardDto[] }>(
    open,
    `/api/boards/${fixture.mapBoard.id}`,
  );
  const beforeDiagram = await ws.api<{ diagram: DiagramDto }>(
    open,
    `/api/diagrams/${fixture.mapDiagramId}`,
  );

  const on = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${fixture.gardenId}/settings`,
    { method: "PUT", body: { read_only: true } },
  );
  expect(on.status).toBe(200);
  const changesAtReadOnly = await ws.api<{ changes: unknown[]; latest_rev: number }>(
    open,
    `/api/gardens/${fixture.gardenId}/changes`,
  );

  // Every format works while the Garden is read-only (GET only).
  for (const format of ["png", "svg", "pdf", "md", "canvas", "mmd", "excalidraw"]) {
    const gardenExport = await fetchBinary(
      open,
      `/api/gardens/${fixture.gardenId}/export/${format}`,
    );
    expect(gardenExport.status, `Garden ${format}`).toBe(200);
    expect(gardenExport.bytes.length).toBeGreaterThan(0);
    const boardExport = await fetchBinary(
      open,
      `/api/boards/${fixture.mapBoard.id}/export/${format}`,
    );
    expect(boardExport.status, `Board ${format}`).toBe(200);
    expect(boardExport.bytes.length).toBeGreaterThan(0);
  }

  // Exports add no change rows, bump no revisions, and do not touch Temporary Boards.
  const afterChanges = await ws.api<{ changes: unknown[]; latest_rev: number }>(
    open,
    `/api/gardens/${fixture.gardenId}/changes`,
  );
  expect(afterChanges.body.changes.length).toBe(changesAtReadOnly.body.changes.length);
  expect(afterChanges.body.latest_rev).toBe(changesAtReadOnly.body.latest_rev);
  const afterTemp = await tempState();
  expect(afterTemp.rev).toBe(beforeTemp.rev);
  expect(afterTemp.temp_until).toBe(beforeTemp.temp_until);
  const afterMap = await ws.api<{ board: BoardDto; cards: CardDto[] }>(
    open,
    `/api/boards/${fixture.mapBoard.id}`,
  );
  expect(afterMap.body.board.rev).toBe(beforeMap.body.board.rev);
  expect(afterMap.body.cards.map((card) => card.rev)).toEqual(
    beforeMap.body.cards.map((card) => card.rev),
  );
  const afterDiagram = await ws.api<{ diagram: DiagramDto }>(
    open,
    `/api/diagrams/${fixture.mapDiagramId}`,
  );
  expect(afterDiagram.body.diagram.rev).toBe(beforeDiagram.body.diagram.rev);
  expect(beforeChanges.body.latest_rev).toBeGreaterThan(0);

  // Bad format / unknown targets / wrong method are structured errors, never files.
  const badFormat = await fetchBinary(open, `/api/boards/${fixture.mapBoard.id}/export/docx`);
  expect(badFormat.status).toBe(400);
  expect(JSON.parse(decode(badFormat.bytes)).error.code).toBe("invalid");
  expect(JSON.parse(decode(badFormat.bytes)).error.message).toContain("png");

  const badGardenFormat = await fetchBinary(open, `/api/gardens/${fixture.gardenId}/export/docx`);
  expect(badGardenFormat.status).toBe(400);
  expect(JSON.parse(decode(badGardenFormat.bytes)).error.code).toBe("invalid");

  const missingBoard = await fetchBinary(open, "/api/boards/not-a-board/export/svg");
  expect(missingBoard.status).toBe(404);
  expect(JSON.parse(decode(missingBoard.bytes)).error.code).toBe("not_found");

  const missingGarden = await fetchBinary(open, "/api/gardens/not-a-garden/export/md");
  expect(missingGarden.status).toBe(404);
  expect(JSON.parse(decode(missingGarden.bytes)).error.code).toBe("not_found");

  const wrongMethod = await ws.api<ErrorBody>(open, `/api/gardens/${fixture.gardenId}/export/png`, {
    method: "POST",
    body: {},
  });
  expect(wrongMethod.status).toBe(405);
  expect(wrongMethod.body.error.code).toBe("method_not_allowed");

  const unauthenticated = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${fixture.gardenId}/export/svg`,
  );
  expect(unauthenticated.status).toBe(401);
});
