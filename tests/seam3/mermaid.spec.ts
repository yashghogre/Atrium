import { expect, type Page, test } from "@playwright/test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(async () => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

interface DiagramResponse {
  diagram: {
    id: string;
    rev: number;
    read_only: boolean;
    mermaid: string;
    graph: {
      nodes: Array<{ id: string; label: string; x: number; y: number; w: number; h: number }>;
      edges: Array<{
        id: string;
        from: string;
        to: string;
        label: string;
        style: string;
        arrow: string;
        routing: string;
      }>;
    };
  };
}

async function mapBoardId(open: OpenResult): Promise<string> {
  const listed = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = listed.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map.id;
}

async function seedNativeDiagram(
  open: OpenResult,
  boardId: string,
  title: string,
): Promise<string> {
  const created = await ws.api<{ diagram: DiagramResponse["diagram"] }>(
    open,
    `/api/boards/${boardId}/diagrams`,
    { method: "POST", body: { diagram_type: "flowchart", title, x: 60, y: 50 } },
  );
  expect(created.status).toBe(201);
  const diagramId = created.body.diagram.id;
  const added = await ws.api(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "POST",
    body: {
      nodes: [
        { id: "n1", shape: "box", label: "API", x: 120, y: 80 },
        { id: "n2", shape: "diamond", label: "Decision", x: 360, y: 80 },
      ],
      expected_rev: 1,
    },
  });
  expect(added.status).toBe(201);
  const connected = await ws.api(open, `/api/diagrams/${diagramId}/edges`, {
    method: "POST",
    body: {
      edges: [{ id: "e1", from: "n1", to: "n2", label: "checks", routing: "arc" }],
      expected_rev: 2,
    },
  });
  expect(connected.status).toBe(201);
  return diagramId;
}

async function importReadOnlyDiagram(
  open: OpenResult,
  boardId: string,
  input: { title: string; source: string; x: number; y: number },
): Promise<string> {
  const imported = await ws.api<{
    diagram: { id: string; read_only: boolean; mermaid: string };
  }>(open, `/api/boards/${boardId}/diagrams/import`, {
    method: "POST",
    body: { source: input.source, title: input.title, x: input.x, y: input.y },
  });
  expect(imported.status).toBe(201);
  expect(imported.body.diagram.read_only).toBe(true);
  expect(imported.body.diagram.mermaid).toBe(input.source);
  return imported.body.diagram.id;
}

async function grantClipboard(page: Page): Promise<void> {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
}

test("edits a native diagram through the <> Mermaid panel with Copy, Apply, inline errors and undo", async ({
  page,
}) => {
  await grantClipboard(page);
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);
  const diagramId = await seedNativeDiagram(open, boardId, "Mermaid flow");
  await page.goto(open.url.toString());

  const card = page.getByRole("article", { name: /Diagram card: Mermaid flow/ });
  await expect(card).toBeVisible();
  const apiNode = card.getByRole("button", { name: "Node API, box", exact: true });
  await expect(apiNode).toBeVisible();
  const beforeBox = await apiNode.boundingBox();
  if (!beforeBox) throw new Error("Expected API node bounds");

  // View mode shows generated Mermaid and Copy copies the generated source.
  const mermaidToggle = card.getByRole("button", { name: "Mermaid", exact: true });
  await mermaidToggle.click();
  const panel = card.getByRole("region", { name: "Mermaid panel" });
  await expect(panel).toBeVisible();
  const sourceView = panel.getByLabel("Mermaid source");
  await expect(sourceView).toBeVisible();
  await expect(sourceView).toContainText('n1["API"]');
  await expect(sourceView).toContainText("flowchart TB");
  const generated = await sourceView.textContent();
  if (!generated) throw new Error("Expected generated Mermaid text");
  await panel.getByRole("button", { name: "Copy Mermaid" }).click();
  await expect(panel.getByRole("button", { name: "Copy Mermaid" })).toHaveText("Copied");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(generated);

  // Edit + Apply: relabel n1, add n3, reconnect e1 to n3; n1/n2 positions stay.
  await panel.getByRole("button", { name: "Edit Mermaid" }).click();
  const sourceEditor = panel.getByLabel("Mermaid source");
  await expect(sourceEditor).toBeVisible();
  const editedSource = [
    "flowchart TB",
    '  n1["Gateway"]',
    '  n2{"Decision"}',
    '  n3["Worker"]',
    '  n1 e1@-->|"calls"| n3',
  ].join("\n");
  await sourceEditor.fill(editedSource);
  const applyResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/mermaid` &&
      response.ok(),
  );
  await panel.getByRole("button", { name: "Apply Mermaid" }).click();
  await applyResponse;
  await expect(panel.getByLabel("Mermaid source")).toContainText('n1["Gateway"]');
  await expect(panel.getByLabel("Mermaid source")).toContainText('n3["Worker"]');

  const applied = await ws.api<DiagramResponse>(open, `/api/diagrams/${diagramId}`);
  const appliedNode = applied.body.diagram.graph.nodes.find((node) => node.id === "n1");
  expect(appliedNode).toMatchObject({ label: "Gateway", x: 120, y: 80 });
  expect(applied.body.diagram.graph.nodes.find((node) => node.id === "n2")).toMatchObject({
    x: 360,
    y: 80,
  });
  expect(applied.body.diagram.graph.nodes.map((node) => node.id)).toEqual(["n1", "n2", "n3"]);
  expect(applied.body.diagram.graph.edges[0]).toMatchObject({
    id: "e1",
    from: "n1",
    to: "n3",
    label: "calls",
    routing: "arc",
  });

  // Close the panel: the untouched node stays at its prior canvas position.
  await panel.getByRole("button", { name: "Close Mermaid panel" }).click();
  await expect(panel).toHaveCount(0);
  const gatewayNode = card.getByRole("button", { name: "Node Gateway, box", exact: true });
  await expect(gatewayNode).toBeVisible();
  const afterBox = await gatewayNode.boundingBox();
  if (!afterBox) throw new Error("Expected Gateway node bounds");
  expect(Math.abs(afterBox.x - beforeBox.x)).toBeLessThan(3);
  expect(Math.abs(afterBox.y - beforeBox.y)).toBeLessThan(3);
  await expect(card.getByRole("button", { name: "Node Worker, box", exact: true })).toBeVisible();

  // Invalid source shows an inline error and leaves the diagram unchanged.
  const revBeforeInvalid = applied.body.diagram.rev;
  await mermaidToggle.click();
  const panelAgain = card.getByRole("region", { name: "Mermaid panel" });
  await panelAgain.getByRole("button", { name: "Edit Mermaid" }).click();
  await panelAgain.getByLabel("Mermaid source").fill('flowchart TB\n  n1["unterminated\n');
  await panelAgain.getByRole("button", { name: "Apply Mermaid" }).click();
  await expect(panelAgain.getByRole("alert")).toBeVisible();
  await expect(panelAgain.getByRole("alert")).toContainText("Line");
  const afterInvalid = await ws.api<DiagramResponse>(open, `/api/diagrams/${diagramId}`);
  expect(afterInvalid.body.diagram.rev).toBe(revBeforeInvalid);
  expect(afterInvalid.body.diagram.graph).toEqual(applied.body.diagram.graph);
  await panelAgain.getByRole("button", { name: "Cancel Mermaid edit" }).click();
  await panelAgain.getByRole("button", { name: "Close Mermaid panel" }).click();

  // One Cmd+Z undo restores the pre-apply diagram (all nodes and the edge) and the panel reflects it.
  const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
  const undoResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/undo") &&
      response.ok(),
  );
  await page.keyboard.press(undoKey);
  await undoResponse;
  const undone = await ws.api<DiagramResponse>(open, `/api/diagrams/${diagramId}`);
  expect(undone.body.diagram.graph.nodes.map((node) => node.id)).toEqual(["n1", "n2"]);
  expect(undone.body.diagram.graph.nodes[0]).toMatchObject({ label: "API", x: 120, y: 80 });
  expect(undone.body.diagram.graph.edges[0]).toMatchObject({
    id: "e1",
    from: "n1",
    to: "n2",
    label: "checks",
    routing: "arc",
  });
  await expect(card.getByRole("button", { name: "Node API, box", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Node Worker, box", exact: true })).toHaveCount(0);
  await mermaidToggle.click();
  const panelAfterUndo = card.getByRole("region", { name: "Mermaid panel" });
  await expect(panelAfterUndo.getByLabel("Mermaid source")).toContainText('n1["API"]');
  await expect(panelAfterUndo.getByLabel("Mermaid source")).not.toContainText("Gateway");
});

test("imports Mermaid from the Board toolbar dialog as a new Diagram Card", async ({ page }) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  await page.getByRole("button", { name: "Import Mermaid" }).click();
  const dialog = page.getByRole("dialog", { name: "Import Mermaid" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Diagram title").fill("Imported flow");
  await dialog
    .getByLabel("Mermaid source")
    .fill('flowchart TB\n  start["Start"] --> review["Review"]\n  review --> done["Done"]');
  const importResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/diagrams/import") &&
      response.ok(),
  );
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await importResponse;
  await expect(dialog).toHaveCount(0);

  const card = page.getByRole("article", { name: /Diagram card: Imported flow/ });
  await expect(card).toBeVisible();
  await expect(card.getByRole("toolbar", { name: "Diagram tools" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Add box", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Node Start, box", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Node Review, box", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Node Done, box", exact: true })).toBeVisible();

  const listed = await ws.api<{ cards: Array<{ kind: string; body: { diagram_type?: string } }> }>(
    open,
    `/api/boards/${await mapBoardId(open)}`,
  );
  expect(listed.body.cards).toHaveLength(1);
  expect(listed.body.cards[0]).toMatchObject({
    kind: "diagram",
    body: { diagram_type: "flowchart" },
  });

  await page.reload();
  await expect(page.getByRole("article", { name: /Diagram card: Imported flow/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Node Start, box", exact: true })).toBeVisible();
});

test("renders sequence, ER, BPMN and class Mermaid read-only with SVG, view/copy and no native editing, surviving reload", async ({
  page,
}) => {
  await grantClipboard(page);
  await page.setViewportSize({ width: 1800, height: 1400 });
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);

  const cases = [
    {
      type: "sequence",
      title: "Sequence card",
      source: "sequenceDiagram\n  Alice->>Bob: Hello",
      marker: "Hello",
      position: { x: 20, y: 20 },
    },
    {
      type: "er",
      title: "ER card",
      source: "erDiagram\n  CUSTOMER ||--o{ ORDER : places",
      marker: "CUSTOMER",
      position: { x: 700, y: 20 },
    },
    {
      type: "bpmn",
      title: "BPMN card",
      source: "%% bpmn\nflowchart LR\n  start((Start)) --> approve[Approve]",
      marker: "Approve",
      position: { x: 20, y: 500 },
    },
    {
      type: "class",
      title: "Class card",
      source: "classDiagram\n  class Animal\n  Animal : +name",
      marker: "Animal",
      position: { x: 700, y: 500 },
    },
  ];
  for (const item of cases) {
    await importReadOnlyDiagram(open, boardId, {
      title: item.title,
      source: item.source,
      x: item.position.x,
      y: item.position.y,
    });
  }
  await page.goto(open.url.toString());

  for (const item of cases) {
    const card = page.getByRole("article", { name: new RegExp(`Diagram card: ${item.title}`) });
    await expect(card).toBeVisible();
    const svg = card.locator(".mermaidRender svg").first();
    await expect(svg).toBeVisible({ timeout: 20_000 });
    await expect(card.locator(".mermaidRender")).toContainText(item.marker);

    // No native node/edge editing palette or Connect tool on read-only types.
    await expect(card.getByRole("button", { name: "Add box", exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Add icon", exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Tidy", exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: /^Node / })).toHaveCount(0);
    await expect(card.getByText(`${item.type} · read-only`)).toBeVisible();

    // Mermaid view + Copy still work on the persisted source.
    await card.getByRole("button", { name: "Mermaid", exact: true }).click();
    const panel = card.getByRole("region", { name: "Mermaid panel" });
    await expect(panel).toBeVisible();
    await expect(panel.getByLabel("Mermaid source")).toHaveText(item.source);
    await expect(panel.getByRole("button", { name: "Edit Mermaid" })).toHaveCount(0);
    await panel.getByRole("button", { name: "Copy Mermaid" }).click();
    await expect(panel.getByRole("button", { name: "Copy Mermaid" })).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(item.source);
    await panel.getByRole("button", { name: "Close Mermaid panel" }).click();
    await expect(panel).toHaveCount(0);
  }

  // A read-only Diagram Card still selects, moves, resizes, rotates and deletes via card mechanics.
  const sequenceCard = page.getByRole("article", { name: /Diagram card: Sequence card/ });
  const before = await sequenceCard.boundingBox();
  if (!before) throw new Error("Expected sequence card bounds");
  const movePatch = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await page.mouse.move(before.x + before.width / 2, before.y + 28);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 42, before.y + 28 + 24, { steps: 5 });
  await page.mouse.up();
  await movePatch;
  await expect(page.getByRole("button", { name: "Resize card" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Rotate card" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete card" })).toBeVisible();
  const moved = await sequenceCard.boundingBox();
  if (!moved) throw new Error("Expected moved card bounds");
  expect(Math.round(moved.x - before.x)).toBe(42);
  expect(Math.round(moved.y - before.y)).toBe(24);

  // Reload persists all four sources and re-renders their SVG from the saved Mermaid.
  await page.reload();
  for (const item of cases) {
    const card = page.getByRole("article", { name: new RegExp(`Diagram card: ${item.title}`) });
    await expect(card).toBeVisible();
    await expect(card.locator(".mermaidRender svg").first()).toBeVisible({ timeout: 20_000 });
    await expect(card.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
  }
});
