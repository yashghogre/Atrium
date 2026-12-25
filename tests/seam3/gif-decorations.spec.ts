import { expect, type Locator, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  MOCK_PROVIDER_KEY,
  type MockGifProvider,
  startMockGifProvider,
} from "../helpers/gifProvider";
import { type OpenResult, REPO_ROOT, TestWorkspace } from "../helpers/workspace";

const HEART_GIF = new Uint8Array(
  readFileSync(path.join(REPO_ROOT, "packages/core/assets/gif-pack/heart.gif")),
);
const OVERSIZE_GIF = (() => {
  const bytes = new Uint8Array(2 * 1024 * 1024 + 1);
  bytes.set(HEART_GIF);
  return bytes;
})();

let ws: TestWorkspace;
let provider: MockGifProvider & { requestLog: string[] };

test.beforeEach(async () => {
  ws = new TestWorkspace();
  provider = await startMockGifProvider();
});

test.afterEach(async () => {
  await ws.dispose();
  await provider.close();
});

async function nonTransparentPixels(layer: Locator): Promise<number> {
  return layer.evaluate((element) => {
    const canvas = element.querySelector("canvas") as HTMLCanvasElement | null;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || canvas.width === 0 || canvas.height === 0) return 0;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let index = 3; index < data.length; index += 4) {
      if (data[index] !== 0) count += 1;
    }
    return count;
  });
}

async function canvasDataUrl(layer: Locator): Promise<string> {
  return layer.locator("canvas").evaluate((element) => (element as HTMLCanvasElement).toDataURL());
}

async function uploadAsset(
  open: OpenResult,
  gardenId: string,
  bytes: Uint8Array,
  filename: string,
) {
  const response = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${gardenId}/assets?filename=${encodeURIComponent(filename)}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${open.token}`, "content-type": "image/gif" },
      body: Buffer.from(bytes),
    },
  );
  if (response.status !== 201) throw new Error(`Asset upload failed (${response.status})`);
  return (await response.json()) as { asset: { id: string } };
}

test("attaches GIF Decorations to a node and edge on canvas, persists, pauses offscreen, respects reduced motion and rejects oversize GIFs", async ({
  page,
}) => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", {
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url },
  });
  const pack = await ws.api(open, "/api/settings/gif-pack", {
    method: "PUT",
    body: { enabled: true },
  });
  expect(pack.status).toBe(200);
  const key = await ws.api(open, "/api/settings/gif-provider/key", {
    method: "PUT",
    body: { apiKey: MOCK_PROVIDER_KEY },
  });
  expect(key.status).toBe(200);

  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  const createResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/diagrams") &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Diagram", exact: true })
    .click();
  const created = (await (await createResponse).json()) as {
    card: { id: string; x: number; y: number; rev: number };
    diagram: { id: string };
  };
  const diagramId = created.diagram.id;
  const cardId = created.card.id;
  const toolbar = page.getByRole("toolbar", { name: "Diagram tools" });
  await expect(toolbar).toBeVisible();

  async function addNode(buttonName: string, nodeLabel: string, shape: string) {
    const response = page.waitForResponse(
      (item) =>
        item.request().method() === "POST" &&
        new URL(item.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
        item.ok(),
    );
    await toolbar.getByRole("button", { name: buttonName, exact: true }).click();
    await response;
    await expect(
      page.getByRole("button", { name: `Node ${nodeLabel}, ${shape}`, exact: true }),
    ).toBeVisible();
  }
  await addNode("Add box", "Box", "box");
  await addNode("Add diamond", "Decision", "diamond");

  // Connect Box -> Decision.
  const connectButton = toolbar.getByRole("button", { name: "Connect", exact: true });
  await connectButton.click();
  await page.getByRole("button", { name: "Node Box, box", exact: true }).click();
  const connectResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Node Decision, diamond", exact: true }).click();
  await connectResponse;

  // Decorate the Box node with a local pack GIF and switch its placement.
  const boxNode = page.getByRole("button", { name: "Node Box, box", exact: true });
  await boxNode.click();
  const nodeEditor = page.getByRole("group", { name: "Node editor" });
  await expect(nodeEditor).toBeVisible();
  await page.getByRole("button", { name: "Choose node GIF", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "GIF picker" });
  await expect(picker).toBeVisible();
  const nodePatch = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
      response.ok(),
  );
  await picker.getByRole("button", { name: "Add Pixel Heart from the local pack" }).click();
  await nodePatch;
  await expect(picker).toBeHidden();
  const decoratedBox = page.getByRole("button", {
    name: "Node Box, box, GIF decoration",
    exact: true,
  });
  await expect(decoratedBox).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Node GIF placement" })).toHaveValue("tile");
  const nodeCanvas = page.locator('[data-gif-layer="node"]');
  const edgeCanvas = page.locator('[data-gif-layer="edge"]');
  await expect(nodeCanvas).toHaveAttribute("data-gif-decorations", "1");
  await expect(nodeCanvas).toHaveAttribute("data-gif-state", "playing");
  await expect.poll(() => nonTransparentPixels(nodeCanvas)).toBeGreaterThan(0);

  const placementResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
      response.ok(),
  );
  await page.getByRole("combobox", { name: "Node GIF placement" }).selectOption("background");
  const placementPayload = (await (await placementResponse).json()) as {
    nodes: Array<{ gifPlacement?: string }>;
  };
  expect(placementPayload.nodes[0]?.gifPlacement).toBe("background");
  await expect(decoratedBox).toHaveAttribute("data-gif-decoration", "background");

  // Decorate the edge with an online search GIF and move its sticker near the head.
  const edge = page.getByRole("button", { name: "Edge Box to Decision", exact: true });
  await edge.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("group", { name: "Edge editor" })).toBeVisible();
  await page.getByRole("button", { name: "Choose edge GIF", exact: true }).click();
  const edgePicker = page.getByRole("dialog", { name: "GIF picker" });
  await expect(edgePicker).toBeVisible();
  await edgePicker.getByLabel("Search GIFs").fill("cats");
  await edgePicker.getByRole("button", { name: "Search", exact: true }).click();
  const catResult = edgePicker.getByRole("button", { name: "Add GIF: Cat One" });
  await expect(catResult).toBeVisible();
  const edgePatch = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
      response.ok(),
  );
  await catResult.click();
  await edgePatch;
  await expect(edgePicker).toBeHidden();
  const decoratedEdge = page.getByRole("button", {
    name: "Edge Box to Decision, GIF decoration",
    exact: true,
  });
  await expect(decoratedEdge).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Edge GIF placement" })).toHaveValue("midpoint");
  await expect(edgeCanvas).toHaveAttribute("data-gif-decorations", "1");
  await expect(edgeCanvas).toHaveAttribute("data-gif-state", "playing");
  await expect.poll(() => nonTransparentPixels(edgeCanvas)).toBeGreaterThan(0);

  const edgePlacementResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
      response.ok(),
  );
  await page.getByRole("combobox", { name: "Edge GIF placement" }).selectOption("head");
  await edgePlacementResponse;
  await expect(decoratedEdge).toHaveAttribute("data-gif-decoration", "head");

  const persisted = await ws.api<{
    diagram: {
      graph: {
        nodes: Array<{ gifAssetId?: string; gifPlacement?: string }>;
        edges: Array<{ gifAssetId?: string; gifPlacement?: string }>;
      };
    };
  }>(open, `/api/diagrams/${diagramId}`);
  const heartAssetId = persisted.body.diagram.graph.nodes[0]?.gifAssetId;
  expect(heartAssetId).toBeTruthy();
  expect(persisted.body.diagram.graph.nodes[0]?.gifPlacement).toBe("background");
  expect(persisted.body.diagram.graph.edges[0]?.gifAssetId).toBeTruthy();
  expect(persisted.body.diagram.graph.edges[0]?.gifPlacement).toBe("head");

  // Reload keeps both decorations and their placements.
  await page.reload();
  const reloadedBox = page.getByRole("button", {
    name: "Node Box, box, GIF decoration",
    exact: true,
  });
  const reloadedEdge = page.getByRole("button", {
    name: "Edge Box to Decision, GIF decoration",
    exact: true,
  });
  await expect(reloadedBox).toBeVisible();
  await expect(reloadedEdge).toBeVisible();
  await expect(nodeCanvas).toHaveAttribute("data-gif-state", "playing");
  await expect(edgeCanvas).toHaveAttribute("data-gif-state", "playing");
  await expect.poll(() => nonTransparentPixels(nodeCanvas)).toBeGreaterThan(0);
  await expect.poll(() => nonTransparentPixels(edgeCanvas)).toBeGreaterThan(0);
  await reloadedBox.click();
  await expect(page.getByRole("combobox", { name: "Node GIF placement" })).toHaveValue(
    "background",
  );
  await reloadedEdge.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Edge GIF placement" })).toHaveValue("head");

  // The editor animates when motion is allowed.
  const playingFrame = await canvasDataUrl(nodeCanvas);
  await expect.poll(() => canvasDataUrl(nodeCanvas)).not.toBe(playingFrame);

  // Reduced motion shows only the first frame and stays still.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(nodeCanvas).toHaveAttribute("data-gif-reduced-motion", "true");
  await expect(nodeCanvas).toHaveAttribute("data-gif-state", "reduced-motion");
  await expect(edgeCanvas).toHaveAttribute("data-gif-state", "reduced-motion");
  await expect.poll(() => nonTransparentPixels(nodeCanvas)).toBeGreaterThan(0);
  const reducedFrameOne = await canvasDataUrl(nodeCanvas);
  await page.waitForTimeout(500);
  const reducedFrameTwo = await canvasDataUrl(nodeCanvas);
  expect(reducedFrameTwo).toBe(reducedFrameOne);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.reload();
  await expect(nodeCanvas).toHaveAttribute("data-gif-state", "playing");

  // Moving the Diagram Card offscreen pauses the animation and stabilises the canvas.
  const movedAway = await ws.api(open, `/api/cards/${cardId}`, {
    method: "PATCH",
    body: { patch: { x: -4000, y: -4000 }, expected_rev: created.card.rev },
  });
  expect(movedAway.status).toBe(200);
  await expect(nodeCanvas).toHaveAttribute("data-gif-offscreen", "true");
  await expect(nodeCanvas).toHaveAttribute("data-gif-state", "paused-offscreen");
  await expect(edgeCanvas).toHaveAttribute("data-gif-state", "paused-offscreen");
  const pausedFrameOne = await canvasDataUrl(nodeCanvas);
  await page.waitForTimeout(450);
  const pausedFrameTwo = await canvasDataUrl(nodeCanvas);
  expect(pausedFrameTwo).toBe(pausedFrameOne);

  const movedBack = await ws.api(open, `/api/cards/${cardId}`, {
    method: "PATCH",
    body: { patch: { x: created.card.x, y: created.card.y }, expected_rev: created.card.rev + 1 },
  });
  expect(movedBack.status).toBe(200);
  await expect(nodeCanvas).toHaveAttribute("data-gif-offscreen", "false");
  await expect(nodeCanvas).toHaveAttribute("data-gif-state", "playing");
  await expect(edgeCanvas).toHaveAttribute("data-gif-state", "playing");

  // Oversize GIF Assets are rejected with a clear message and leave the decoration intact.
  const big = await uploadAsset(open, garden.id, OVERSIZE_GIF, "big.gif");
  const visibleBox = page.getByRole("button", {
    name: "Node Box, box, GIF decoration",
    exact: true,
  });
  await visibleBox.click();
  await expect(page.getByRole("button", { name: "Change node GIF", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Change node GIF", exact: true }).click();
  const assetPicker = page.getByRole("dialog", { name: "GIF picker" });
  await expect(assetPicker).toBeVisible();
  const bigTile = assetPicker.getByRole("button", { name: "Use GIF asset big.gif" });
  await expect(bigTile).toBeVisible();
  const rejectedPatch = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
      response.status() === 400,
  );
  await bigTile.click();
  await rejectedPatch;
  await expect(assetPicker.getByRole("alert")).toContainText("2 MB");
  await expect(assetPicker).toBeVisible();
  const afterReject = await ws.api<{
    diagram: { graph: { nodes: Array<{ gifAssetId?: string; gifPlacement?: string }> } };
  }>(open, `/api/diagrams/${diagramId}`);
  expect(afterReject.body.diagram.graph.nodes[0]?.gifAssetId).toBe(heartAssetId);
  expect(afterReject.body.diagram.graph.nodes[0]?.gifPlacement).toBe("background");
  expect(big.asset.id).not.toBe(heartAssetId);
  await assetPicker.getByRole("button", { name: "Close GIF picker" }).click();
  await expect(assetPicker).toBeHidden();

  // Removing the node decoration clears the canvas layer and accessible state.
  const removeResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Remove node GIF", exact: true }).click();
  await removeResponse;
  await expect(page.getByRole("button", { name: "Node Box, box", exact: true })).toBeVisible();
  await expect(nodeCanvas).toHaveAttribute("data-gif-decorations", "0");
  await expect(nodeCanvas).toHaveAttribute("data-gif-state", "idle");
  await expect(edgeCanvas).toHaveAttribute("data-gif-decorations", "1");
});
