import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  assertWellFormedXml,
  readZipEntries,
  zipEntryBytes,
  zipEntryText,
} from "../helpers/office";
import { type OpenResult, REPO_ROOT, TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

const HEART_GIF = new Uint8Array(
  readFileSync(path.join(REPO_ROOT, "packages/core/assets/gif-pack/heart.gif")),
);
const PNG_1X1 = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z7ZkAAAAASUVORK5CYII=",
    "base64",
  ),
);
const VIDEO_BYTES = new TextEncoder().encode("ftypmp42VIDEO_PLACEHOLDER_BYTES");

interface CardDto {
  id: string;
  kind: string;
  body: Record<string, unknown>;
}

interface DiagramDto {
  id: string;
  card_id: string;
}

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

async function uploadAsset(
  open: OpenResult,
  gardenId: string,
  bytes: Uint8Array,
  mime: string,
  filename: string,
): Promise<{ id: string; mime: string }> {
  const response = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${gardenId}/assets?filename=${encodeURIComponent(filename)}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${open.token}`, "content-type": mime },
      body: Buffer.from(bytes),
    },
  );
  if (response.status !== 201) throw new Error(`upload failed: ${response.status}`);
  const payload = (await response.json()) as { asset: { id: string; mime: string } };
  return payload.asset;
}

async function createCard(
  open: OpenResult,
  boardId: string,
  card: Record<string, unknown>,
): Promise<CardDto> {
  const response = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}/cards`, {
    method: "POST",
    body: { cards: [card] },
  });
  if (response.status !== 201) throw new Error(`card failed: ${JSON.stringify(response.body)}`);
  const created = response.body.cards[0];
  if (!created) throw new Error("Expected created card");
  return created;
}

interface SeededGarden {
  open: OpenResult;
  gardenId: string;
  mapBoardId: string;
  workBoardId: string;
  cardIds: { sticky: string; chart: string; image: string; video: string };
  diagramId: string;
  heartAssetId: string;
}

async function seedGarden(): Promise<SeededGarden> {
  const garden = ws.initGarden("Export UI Garden");
  const open = await ws.open("Export UI Garden");
  open.gardenId = garden.id;
  const boards = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${garden.id}/boards`,
  );
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const workCreated = await ws.api<{ board: { id: string } }>(
    open,
    `/api/gardens/${garden.id}/boards`,
    { method: "POST", body: { type: "plan", space: "work", title: "Plan board" } },
  );
  expect(workCreated.status).toBe(201);
  const workBoardId = workCreated.body.board.id;

  const heart = await uploadAsset(open, garden.id, HEART_GIF, "image/gif", "heart.gif");
  const png = await uploadAsset(open, garden.id, PNG_1X1, "image/png", "pixel.png");
  const video = await uploadAsset(open, garden.id, VIDEO_BYTES, "video/mp4", "clip.mp4");

  const sticky = await createCard(open, map.id, {
    kind: "sticky",
    body: { text: "Export me" },
    x: 40,
    y: 40,
    w: 240,
    h: 170,
    status: "todo",
    tags: ["ui"],
  });
  const chart = await createCard(open, map.id, {
    kind: "chart",
    body: {
      chartType: "bar",
      columns: ["Stage", "Count"],
      rows: [
        { label: "Plan", value: 4 },
        { label: "Build", value: 7 },
      ],
    },
    x: 320,
    y: 40,
    w: 360,
    h: 260,
  });
  const image = await createCard(open, map.id, {
    kind: "image",
    body: { asset_id: png.id, filename: "pixel.png", text: "Pixel image" },
    x: 40,
    y: 250,
    w: 300,
    h: 220,
  });
  const videoCard = await createCard(open, map.id, {
    kind: "video",
    body: { asset_id: video.id, filename: "clip.mp4", text: "Demo clip" },
    x: 360,
    y: 340,
    w: 300,
    h: 200,
  });
  const diagramCreated = await ws.api<{ diagram: DiagramDto; card: CardDto }>(
    open,
    `/api/boards/${map.id}/diagrams`,
    {
      method: "POST",
      body: { diagram_type: "flowchart", title: "UI flow", x: 720, y: 40, w: 640, h: 480 },
    },
  );
  expect(diagramCreated.status).toBe(201);
  const diagramId = diagramCreated.body.diagram.id;
  const nodes = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "POST",
    body: {
      expected_rev: 1,
      nodes: [
        {
          id: "n1",
          shape: "box",
          label: "API",
          x: 40,
          y: 60,
          w: 140,
          h: 52,
          gifAssetId: heart.id,
          gifPlacement: "background",
        },
        {
          id: "n2",
          icon: "logos:postgres",
          label: "Database",
          x: 300,
          y: 60,
          w: 124,
          h: 104,
        },
      ],
    },
  });
  expect(nodes.status).toBe(201);
  const edges = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${diagramId}/edges`, {
    method: "POST",
    body: {
      expected_rev: 2,
      edges: [{ id: "e1", from: "n1", to: "n2", label: "queries", arrow: "forward" }],
    },
  });
  expect(edges.status).toBe(201);
  await ws.api(open, `/api/diagrams/${diagramId}/theme`, {
    method: "PATCH",
    body: { preset: "pastel", typeface: "clean", expected_rev: 3 },
  });

  await createCard(open, workBoardId, {
    kind: "heading",
    body: { text: "Plan heading" },
    x: 40,
    y: 40,
    w: 340,
    h: 90,
  });
  await createCard(open, workBoardId, {
    kind: "note",
    body: { text: "Roadmap note" },
    x: 40,
    y: 160,
    w: 270,
    h: 180,
  });

  return {
    open,
    gardenId: garden.id,
    mapBoardId: map.id,
    workBoardId,
    cardIds: { sticky: sticky.id, chart: chart.id, image: image.id, video: videoCard.id },
    diagramId,
    heartAssetId: heart.id,
  };
}

async function downloadFromMenu(
  page: Page,
  scope: "board" | "garden",
  label: string,
): Promise<{ filename: string; bytes: Buffer }> {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Export" });
  await expect(menu).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    menu.getByRole("menuitem", { name: `Export ${scope} as ${label}` }).click(),
  ]);
  const filePath = await download.path();
  if (!filePath) throw new Error("Expected a downloaded file path");
  return { filename: download.suggestedFilename(), bytes: readFileSync(filePath) };
}

test("downloads every export format for a board and the whole garden from the Export menu", async ({
  page,
}) => {
  const seeded = await seedGarden();
  await page.goto(seeded.open.url.toString());
  await expect(page.getByRole("article", { name: /Sticky note card: Export me/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export", exact: true })).toBeVisible();

  // PNG
  const png = await downloadFromMenu(page, "board", "PNG");
  expect(png.filename).toMatch(/^[a-z0-9-]+\.png$/);
  expect(Array.from(png.bytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const pngView = new DataView(png.bytes.buffer, png.bytes.byteOffset, png.bytes.byteLength);
  expect(pngView.getUint32(16)).toBeGreaterThan(100);
  expect(pngView.getUint32(20)).toBeGreaterThan(100);
  expect(png.bytes.length).toBeGreaterThan(3000);

  // SVG
  const svg = await downloadFromMenu(page, "board", "SVG");
  expect(svg.filename).toMatch(/^[a-z0-9-]+\.svg$/);
  const svgText = svg.bytes.toString("utf8");
  expect(svgText.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svgText.endsWith("</svg>")).toBe(true);
  for (const text of [
    "Export me",
    "Plan",
    "Build",
    "Pixel image",
    "clip.mp4",
    "API",
    "Database",
    "queries",
  ]) {
    expect(svgText, `SVG contains ${text}`).toContain(text);
  }
  expect(svgText).toContain('data-node-icon="logos:postgres"');
  expect(svgText).toContain('fill="#fdf2f8"');
  expect(svgText).toContain("data:image/png;base64,");
  expect(svgText).not.toContain("data:image/gif");
  expect(svgText).toContain(`data-card-id="${seeded.cardIds.chart}"`);

  // PDF
  const pdf = await downloadFromMenu(page, "board", "PDF");
  expect(pdf.filename).toMatch(/^[a-z0-9-]+\.pdf$/);
  const pdfText = pdf.bytes.toString("latin1");
  expect(pdfText.startsWith("%PDF-1.4")).toBe(true);
  expect(pdfText).toContain("/Count 1");
  expect(pdfText).toMatch(/\/Type \/Page\b/);
  expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);

  // Markdown
  const markdown = await downloadFromMenu(page, "board", "Markdown");
  expect(markdown.filename).toMatch(/^[a-z0-9-]+\.md$/);
  const markdownText = markdown.bytes.toString("utf8");
  expect(markdownText).toContain(seeded.cardIds.sticky);
  expect(markdownText).toContain("Export me");
  expect(markdownText).toContain(`atrium-asset:${seeded.heartAssetId}`);
  expect(markdownText).toContain("```mermaid");
  expect(markdownText).toContain('n1["API"]');
  expect(markdownText).toContain("queries");

  // JSON Canvas
  const canvas = await downloadFromMenu(page, "board", "JSON Canvas");
  expect(canvas.filename).toMatch(/^[a-z0-9-]+\.canvas$/);
  const canvasJson = JSON.parse(canvas.bytes.toString("utf8")) as {
    nodes: Array<{ id: string; type: string }>;
    edges: Array<{ id: string; fromNode: string; toNode: string }>;
  };
  expect(canvasJson.nodes.find((node) => node.id === seeded.cardIds.sticky)?.type).toBe("text");
  expect(canvasJson.nodes.find((node) => node.id === seeded.cardIds.image)?.type).toBe("file");
  expect(canvasJson.edges).toHaveLength(0);

  // Excalidraw
  const excalidraw = await downloadFromMenu(page, "board", "Excalidraw");
  expect(excalidraw.filename).toMatch(/^[a-z0-9-]+\.excalidraw$/);
  const excalidrawJson = JSON.parse(excalidraw.bytes.toString("utf8")) as {
    type: string;
    version: number;
    elements: Array<{ id: string; type: string }>;
    files: Record<string, unknown>;
  };
  expect(excalidrawJson.type).toBe("excalidraw");
  expect(excalidrawJson.version).toBe(2);
  expect(excalidrawJson.files).toEqual({});
  expect(excalidrawJson.elements.some((element) => element.id === seeded.cardIds.sticky)).toBe(
    true,
  );
  expect(
    excalidrawJson.elements.some((element) => element.id === `${seeded.diagramId}-node-n1`),
  ).toBe(true);
  expect(
    excalidrawJson.elements.some((element) => element.id === `${seeded.diagramId}-edge-e1`),
  ).toBe(true);

  // Mermaid (.mmd) bundle: one .mmd file inside a ZIP.
  const mmd = await downloadFromMenu(page, "board", "Mermaid (.mmd)");
  expect(mmd.filename).toMatch(/^[a-z0-9-]+-mmd\.zip$/);
  expect(Array.from(mmd.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  const zipText = mmd.bytes.toString("utf8");
  expect(zipText).toContain(".mmd");
  expect(zipText).toContain("flowchart TB");
  expect(zipText).toContain('n1["API"]');

  // Whole-Garden export: SVG stacks every Board and the Garden Canvas wraps Boards.
  const gardenSvg = await downloadFromMenu(page, "garden", "SVG");
  expect(gardenSvg.filename).toMatch(/^export-ui-garden\.svg$/);
  const gardenSvgText = gardenSvg.bytes.toString("utf8");
  for (const text of ["Export me", "Roadmap note", "Plan heading", "API", "Database"]) {
    expect(gardenSvgText, `Garden SVG contains ${text}`).toContain(text);
  }
  expect(gardenSvgText).toContain("WORK / Plan board");
  expect(gardenSvgText).not.toContain("data:image/gif");

  const gardenCanvas = await downloadFromMenu(page, "garden", "JSON Canvas");
  expect(gardenCanvas.filename).toBe("export-ui-garden.canvas");
  const gardenCanvasJson = JSON.parse(gardenCanvas.bytes.toString("utf8")) as {
    nodes: Array<{ id: string; type: string }>;
  };
  expect(gardenCanvasJson.nodes.find((node) => node.id === seeded.mapBoardId)?.type).toBe("group");
  expect(gardenCanvasJson.nodes.find((node) => node.id === seeded.workBoardId)?.type).toBe("group");
});

test("downloads draw.io, Visio and PowerPoint exports for a board, garden and diagram from the UI", async ({
  page,
}) => {
  const seeded = await seedGarden();
  await page.goto(seeded.open.url.toString());
  await expect(page.getByRole("article", { name: /Sticky note card: Export me/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export", exact: true })).toBeVisible();

  // Board draw.io: editable XML with cards, diagram shapes and connected connectors.
  const drawio = await downloadFromMenu(page, "board", "draw.io");
  expect(drawio.filename).toMatch(/^[a-z0-9-]+\.drawio$/);
  const drawioText = drawio.bytes.toString("utf8");
  assertWellFormedXml(drawioText, "UI board drawio");
  expect(drawioText).toContain("<mxfile");
  expect(drawioText).toContain("<mxGraphModel");
  expect(drawioText).toContain(seeded.cardIds.sticky);
  expect(drawioText).toContain(seeded.cardIds.chart);
  expect(drawioText).toContain("Export me");
  expect(drawioText).toContain("Plan: 4");
  expect(drawioText).toContain(`${seeded.diagramId}-node-n1`);
  expect(drawioText).toContain(`${seeded.diagramId}-node-n2`);
  expect(drawioText).toContain(`${seeded.diagramId}-edge-e1`);
  expect(drawioText).toContain('value="queries"');
  expect(drawioText).toContain(`source="${seeded.diagramId}-node-n1"`);
  expect(drawioText).toContain(`target="${seeded.diagramId}-node-n2"`);
  expect(drawioText).not.toContain("GIF89a");

  // Board Visio: OPC package with one rendered PNG page.
  const vsdx = await downloadFromMenu(page, "board", "Visio");
  expect(vsdx.filename).toMatch(/^[a-z0-9-]+\.vsdx$/);
  expect(Array.from(vsdx.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  const vsdxEntries = readZipEntries(new Uint8Array(vsdx.bytes));
  const vsdxNames = vsdxEntries.map((entry) => entry.filename);
  expect(vsdxNames).toContain("[Content_Types].xml");
  expect(vsdxNames).toContain("visio/pages/pages.xml");
  expect(vsdxNames).toContain("visio/pages/page1.xml");
  expect(vsdxNames).toContain("visio/media/image1.png");
  expect(zipEntryText(vsdxEntries, "visio/pages/page1.xml")).toContain('Type="Foreign"');
  const vsdxMedia = zipEntryBytes(vsdxEntries, "visio/media/image1.png");
  expect(Array.from(vsdxMedia.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(vsdxMedia.length).toBeGreaterThan(3000);
  expect(Buffer.from(vsdxMedia).includes(Buffer.from("GIF89a"))).toBe(false);

  // Board PowerPoint: OOXML package with one rendered PNG slide.
  const pptx = await downloadFromMenu(page, "board", "PowerPoint");
  expect(pptx.filename).toMatch(/^[a-z0-9-]+\.pptx$/);
  expect(Array.from(pptx.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  const pptxEntries = readZipEntries(new Uint8Array(pptx.bytes));
  const pptxNames = pptxEntries.map((entry) => entry.filename);
  expect(pptxNames).toContain("[Content_Types].xml");
  expect(pptxNames).toContain("ppt/presentation.xml");
  expect(pptxNames).toContain("ppt/slides/slide1.xml");
  expect(pptxNames).toContain("ppt/theme/theme1.xml");
  expect(pptxNames).toContain("ppt/media/image1.png");
  expect(zipEntryText(pptxEntries, "ppt/slides/slide1.xml")).toContain("<p:pic>");
  const pptxMedia = zipEntryBytes(pptxEntries, "ppt/media/image1.png");
  expect(Array.from(pptxMedia.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(pptxMedia.length).toBeGreaterThan(3000);
  expect(Buffer.from(pptxMedia).includes(Buffer.from("GIF89a"))).toBe(false);

  // Whole-Garden Office exports: one page/slide per Board.
  const gardenDrawio = await downloadFromMenu(page, "garden", "draw.io");
  expect(gardenDrawio.filename).toBe("export-ui-garden.drawio");
  const gardenDrawioText = gardenDrawio.bytes.toString("utf8");
  assertWellFormedXml(gardenDrawioText, "UI garden drawio");
  expect((gardenDrawioText.match(/<diagram\b/g) ?? []).length).toBe(3);
  expect(gardenDrawioText).toContain("Export me");
  expect(gardenDrawioText).toContain("Roadmap note");
  expect(gardenDrawioText).toContain("Plan heading");
  expect(gardenDrawioText).toContain("WORK / Plan board");

  const gardenVsdx = await downloadFromMenu(page, "garden", "Visio");
  expect(gardenVsdx.filename).toBe("export-ui-garden.vsdx");
  const gardenVsdxEntries = readZipEntries(new Uint8Array(gardenVsdx.bytes));
  expect(
    (zipEntryText(gardenVsdxEntries, "visio/pages/pages.xml").match(/<Page\b/g) ?? []).length,
  ).toBe(3);
  for (let index = 1; index <= 3; index += 1) {
    const media = zipEntryBytes(gardenVsdxEntries, `visio/media/image${index}.png`);
    expect(Array.from(media.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(media.length).toBeGreaterThan(2000);
  }

  const gardenPptx = await downloadFromMenu(page, "garden", "PowerPoint");
  expect(gardenPptx.filename).toBe("export-ui-garden.pptx");
  const gardenPptxEntries = readZipEntries(new Uint8Array(gardenPptx.bytes));
  expect(
    (zipEntryText(gardenPptxEntries, "ppt/presentation.xml").match(/<p:sldId\b/g) ?? []).length,
  ).toBe(3);
  for (let index = 1; index <= 3; index += 1) {
    const media = zipEntryBytes(gardenPptxEntries, `ppt/media/image${index}.png`);
    expect(Array.from(media.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(media.length).toBeGreaterThan(2000);
  }

  // Diagram toolbar affordance downloads the Diagram-only draw.io file.
  const [diagramDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export diagram as draw.io" }).click(),
  ]);
  const diagramPath = await diagramDownload.path();
  if (!diagramPath) throw new Error("Expected a downloaded diagram file path");
  const diagramDrawioText = readFileSync(diagramPath, "utf8");
  assertWellFormedXml(diagramDrawioText, "UI diagram drawio");
  expect(diagramDownload.suggestedFilename()).toMatch(/^[a-z0-9-]+\.drawio$/);
  expect(diagramDrawioText).toContain(`${seeded.diagramId}-node-n1`);
  expect(diagramDrawioText).toContain(`${seeded.diagramId}-edge-e1`);
  expect(diagramDrawioText).not.toContain(seeded.cardIds.sticky);
});
