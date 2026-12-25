import { expect, test } from "@playwright/test";
import { callGetContext, connectMcp } from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

interface ContextBody {
  source: "ui" | "fallback";
  active_board: { id: string; title: string } | null;
  selected_cards: Array<{ id: string; title: string }>;
  selected_diagram_node_ids: string[];
  camera: { x: number; y: number; z: number };
  updated_at: string | null;
}

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

test("selecting a Card, panning and zooming, and switching Boards publish live context for get_context", async ({
  page,
}) => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await ws.api<{ boards: Array<{ id: string; space: string; title: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const seeded = await ws.api<{ cards: Array<{ id: string }> }>(
    open,
    `/api/boards/${map.id}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          { kind: "sticky", body: { text: "Context A" }, x: 100, y: 160, w: 240, h: 170 },
          { kind: "sticky", body: { text: "Context B" }, x: 500, y: 160, w: 240, h: 170 },
        ],
      },
    },
  );
  const [cardA, cardB] = seeded.body.cards;
  if (!cardA || !cardB) throw new Error("Expected two cards");

  const readContext = async (): Promise<ContextBody> => {
    const response = await ws.api<ContextBody>(open, `/api/gardens/${open.gardenId}/context`);
    if (response.status !== 200) throw new Error(`context failed: ${response.status}`);
    return response.body;
  };

  await page.goto(open.url.toString());
  const cardAEl = page.getByRole("article", { name: /Sticky note card: Context A/ });
  const cardBEl = page.getByRole("article", { name: /Sticky note card: Context B/ });
  await expect(cardAEl).toBeVisible();
  await expect(cardBEl).toBeVisible();

  await expect.poll(async () => (await readContext()).source).toBe("ui");
  const initial = await readContext();
  expect(initial.active_board).toMatchObject({ id: map.id, title: "Map" });
  expect(initial.selected_cards).toEqual([]);
  expect(initial.camera).toEqual({ x: 0, y: 0, z: 1 });
  expect(initial.selected_diagram_node_ids).toEqual([]);

  // Select a Card in the real UI.
  await cardAEl.click();
  await expect
    .poll(async () => (await readContext()).selected_cards.map((card) => card.id))
    .toEqual([cardA.id]);
  const selected = await readContext();
  expect(selected.selected_cards[0]).toMatchObject({ id: cardA.id, title: "Context A" });

  // Zoom in with the toolbar; camera publishes to context.
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByRole("button", { name: "Reset zoom" })).toHaveText("125%");
  await expect.poll(async () => (await readContext()).camera.z).toBe(1.25);
  const zoomed = await readContext();
  expect(zoomed.selected_cards.map((card) => card.id)).toEqual([cardA.id]);

  // Pan the canvas; camera x/y publish and the canvas click clears selection.
  await page.mouse.move(850, 600);
  await page.mouse.down();
  await page.mouse.move(910, 640, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const camera = (await readContext()).camera;
      return (
        Math.abs(camera.x - (zoomed.camera.x + 60)) < 2 &&
        Math.abs(camera.y - (zoomed.camera.y + 40)) < 2
      );
    })
    .toBe(true);
  const panned = await readContext();
  expect(panned.selected_cards).toEqual([]);
  expect(panned.camera.z).toBe(1.25);

  // Switch to Inbox: active Board follows the sidebar and selection stays empty.
  const spaces = page.getByRole("navigation", { name: "Spaces" });
  await spaces.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox", exact: true })).toBeVisible();
  await expect.poll(async () => (await readContext()).active_board?.title).toBe("Inbox");
  const inbox = await readContext();
  expect(inbox.selected_cards).toEqual([]);
  expect(inbox.camera).toEqual({ x: 0, y: 0, z: 1 });

  // Back to Map and select the second Card; a real MCP client reads the same live context.
  await spaces.getByRole("button", { name: /^Map/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();
  await expect(cardBEl).toBeVisible();
  await cardBEl.click();
  await expect
    .poll(async () => (await readContext()).selected_cards.map((card) => card.id))
    .toEqual([cardB.id]);

  const session = await connectMcp(ws, { cwd: garden.dir });
  try {
    const outcome = await callGetContext(session);
    expect(outcome.isError).toBe(false);
    expect(outcome.result).toMatchObject({
      source: "ui",
      active_board: { id: map.id, title: "Map" },
      selected_cards: [{ id: cardB.id, title: "Context B" }],
      selected_diagram_node_ids: [],
    });
    expect(outcome.result?.camera.z).toBe(1.25);
    expect(outcome.result?.updated_at).not.toBeNull();
  } finally {
    await session.close();
  }
});

test("diagram node selection publishes diagram id and node ids to get_context and clears on deselect", async ({
  page,
}) => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const diagramCreated = await ws.api<{ diagram: { id: string; rev: number } }>(
    open,
    `/api/boards/${map.id}/diagrams`,
    { method: "POST", body: { diagram_type: "flowchart", title: "Live diagram" } },
  );
  expect(diagramCreated.status).toBe(201);
  const diagramId = diagramCreated.body.diagram.id;
  const nodesAdded = await ws.api<{ rev: number }>(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "POST",
    body: {
      expected_rev: 1,
      nodes: [
        { id: "a", shape: "box", label: "Alpha", x: 60, y: 80, w: 160, h: 60 },
        { id: "b", shape: "diamond", label: "Beta", x: 60, y: 210, w: 160, h: 80 },
      ],
    },
  });
  expect(nodesAdded.status).toBe(201);
  const seeded = await ws.api<{ cards: Array<{ id: string }> }>(
    open,
    `/api/boards/${map.id}/cards`,
    {
      method: "POST",
      body: {
        cards: [{ kind: "sticky", body: { text: "Other card" }, x: 260, y: 500, w: 200, h: 120 }],
      },
    },
  );
  expect(seeded.status).toBe(201);

  const readContext = async (): Promise<ContextBody & { selected_diagram_id: string | null }> => {
    const response = await ws.api<ContextBody & { selected_diagram_id: string | null }>(
      open,
      `/api/gardens/${open.gardenId}/context`,
    );
    if (response.status !== 200) throw new Error(`context failed: ${response.status}`);
    return response.body;
  };

  await page.goto(open.url.toString());
  const nodeA = page.getByRole("button", { name: "Node Alpha, box", exact: true });
  const nodeB = page.getByRole("button", { name: "Node Beta, diamond", exact: true });
  await expect(nodeA).toBeVisible();
  await expect(nodeB).toBeVisible();

  await nodeA.click();
  await expect
    .poll(async () => {
      const context = await readContext();
      return [context.selected_diagram_id, context.selected_diagram_node_ids];
    })
    .toEqual([diagramId, ["a"]]);

  await nodeB.click({ modifiers: ["Shift"] });
  await expect
    .poll(async () => (await readContext()).selected_diagram_node_ids.slice().sort())
    .toEqual(["a", "b"]);
  const selected = await readContext();
  expect(selected.selected_diagram_id).toBe(diagramId);

  const session = await connectMcp(ws, { cwd: garden.dir });
  try {
    const outcome = await callGetContext(session);
    expect(outcome.isError).toBe(false);
    expect(outcome.result).toMatchObject({
      source: "ui",
      selected_diagram_id: diagramId,
    });
    expect((outcome.result?.selected_diagram_node_ids ?? []).slice().sort()).toEqual(["a", "b"]);
  } finally {
    await session.close();
  }

  // Clicking another Card clears the published diagram selection.
  await page.getByRole("article", { name: /Sticky note card: Other card/ }).click();
  await expect
    .poll(async () => {
      const context = await readContext();
      return [context.selected_diagram_id, context.selected_diagram_node_ids];
    })
    .toEqual([null, []]);

  // Selecting a node again and switching Boards also clears it.
  await nodeA.click();
  await expect
    .poll(async () => {
      const context = await readContext();
      return [context.selected_diagram_id, context.selected_diagram_node_ids];
    })
    .toEqual([diagramId, ["a"]]);
  const spaces = page.getByRole("navigation", { name: "Spaces" });
  await spaces.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect.poll(async () => (await readContext()).active_board?.title).toBe("Inbox");
  const switched = await readContext();
  expect(switched.selected_diagram_id).toBeNull();
  expect(switched.selected_diagram_node_ids).toEqual([]);
});
