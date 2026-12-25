import { expect, test } from "@playwright/test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

interface DiagramResponse {
  diagram: {
    id: string;
    rev: number;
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

test("builds a native diagram with palette nodes, Connect, styled edges, Tidy undo and reload", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open: OpenResult = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  // Insert a Diagram Card from the Insert menu; it starts as a flowchart.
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
    card: { id: string; x: number; y: number; w: number; h: number };
    diagram: { id: string };
  };
  const diagramId = created.diagram.id;
  const card = page.getByRole("article", { name: /Diagram card: New diagram/ });
  await expect(card).toBeVisible();
  const toolbar = page.getByRole("toolbar", { name: "Diagram tools" });
  await expect(toolbar).toBeVisible();
  await expect(page.getByLabel("flowchart diagram")).toBeVisible();

  async function addNode(buttonName: string, nodeLabel: string, shape: string) {
    const response = page.waitForResponse(
      (item) =>
        item.request().method() === "POST" &&
        new URL(item.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
        item.ok(),
    );
    await toolbar.getByRole("button", { name: buttonName, exact: true }).click();
    const payload = (await (await response).json()) as {
      nodes: Array<{ id: string; x: number; y: number; w: number; h: number }>;
      rev: number;
    };
    await expect(
      page.getByRole("button", { name: `Node ${nodeLabel}, ${shape}`, exact: true }),
    ).toBeVisible();
    return payload;
  }

  const boxAdd = await addNode("Add box", "Box", "box");
  await addNode("Add diamond", "Decision", "diamond");
  await addNode("Add pill", "Start", "pill");
  const originalBox = boxAdd.nodes[0];
  if (!originalBox) throw new Error("Expected created box node");

  // Labels edit in place by double-clicking a node.
  const renameResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Node Box, box", exact: true }).dblclick();
  const labelEditor = page.getByRole("textbox", { name: "Edit node label" });
  await expect(labelEditor).toBeVisible();
  await labelEditor.fill("API");
  await labelEditor.press("Enter");
  await renameResponse;
  await expect(page.getByRole("button", { name: "Node API, box", exact: true })).toBeVisible();

  // Drag a node to move it manually.
  const apiNode = page.getByRole("button", { name: "Node API, box", exact: true });
  const beforeDrag = await apiNode.boundingBox();
  if (!beforeDrag) throw new Error("Expected API node bounds");
  const dragResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
      response.ok(),
  );
  await page.mouse.move(beforeDrag.x + beforeDrag.width / 2, beforeDrag.y + beforeDrag.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    beforeDrag.x + beforeDrag.width / 2 + 70,
    beforeDrag.y + beforeDrag.height / 2 + 40,
    { steps: 6 },
  );
  await page.mouse.up();
  const dragged = (await (await dragResponse).json()) as DiagramResponse;
  const movedBox = dragged.diagram.graph.nodes.find((node) => node.id === "n1");
  if (!movedBox) throw new Error("Expected moved box node");
  expect(movedBox.x).toBeGreaterThan(originalBox.x + 20);
  expect(movedBox.y).toBeGreaterThan(originalBox.y + 10);

  // Resize the selected node with its in-place handle.
  const resizeHandle = page.getByRole("button", { name: "Resize node API", exact: true });
  await expect(resizeHandle).toBeVisible();
  const handleBox = await resizeHandle.boundingBox();
  if (!handleBox) throw new Error("Expected resize handle bounds");
  const resizeResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
      response.ok(),
  );
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    handleBox.x + handleBox.width / 2 + 54,
    handleBox.y + handleBox.height / 2 + 28,
    { steps: 5 },
  );
  await page.mouse.up();
  const resized = (await (await resizeResponse).json()) as DiagramResponse;
  const resizedBox = resized.diagram.graph.nodes.find((node) => node.id === "n1");
  if (!resizedBox) throw new Error("Expected resized box node");
  expect(resizedBox.w).toBeGreaterThan(movedBox.w + 20);
  expect(resizedBox.h).toBeGreaterThan(movedBox.h + 10);

  // Connect two existing nodes with the Connect tool.
  const connectButton = toolbar.getByRole("button", { name: "Connect", exact: true });
  await connectButton.click();
  await expect(connectButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("status")).toHaveText("Connect: pick the source node");
  await apiNode.click();
  await expect(page.getByRole("status")).toHaveText("Connect: pick the target node");
  const connectResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Node Decision, diamond", exact: true }).click();
  const connected = (await (await connectResponse).json()) as DiagramResponse;
  expect(connected.diagram.graph.edges).toHaveLength(1);
  expect(connected.diagram.graph.edges[0]).toMatchObject({
    id: "e1",
    from: "n1",
    to: "n2",
    label: "",
    style: "solid",
    arrow: "forward",
    routing: "elbow",
  });
  await expect(connectButton).toHaveAttribute("aria-pressed", "false");
  const firstEdge = page.getByRole("button", { name: "Edge API to Decision", exact: true });
  await expect(firstEdge).toBeVisible();

  // Connect the decision to the pill too.
  await connectButton.click();
  await page.getByRole("button", { name: "Node Decision, diamond", exact: true }).click();
  const secondConnect = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Node Start, pill", exact: true }).click();
  await secondConnect;
  await expect(
    page.getByRole("button", { name: "Edge Decision to Start", exact: true }),
  ).toBeVisible();

  // Select the edge with the keyboard and edit label, style, arrow and routing.
  const selectEdge = async () => {
    const edge = page.getByRole("button", { name: /^Edge API to Decision/ });
    await edge.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("group", { name: "Edge editor" })).toBeVisible();
    return edge;
  };
  const edgePatch = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
        response.ok(),
    );

  await selectEdge();
  const labelPatch = edgePatch();
  await page.getByRole("textbox", { name: "Edge label" }).fill("calls");
  await page.getByRole("textbox", { name: "Edge label" }).press("Enter");
  await labelPatch;

  const stylePatch = edgePatch();
  await page.getByRole("combobox", { name: "Edge style" }).selectOption("dashed");
  await stylePatch;

  const arrowPatch = edgePatch();
  await page.getByRole("combobox", { name: "Arrow" }).selectOption("both");
  await arrowPatch;

  const routingPatch = edgePatch();
  await page.getByRole("combobox", { name: "Routing" }).selectOption("arc");
  await routingPatch;

  const editedEdge = page.getByRole("button", { name: "Edge API to Decision: calls", exact: true });
  await expect(editedEdge).toBeVisible();
  await expect(editedEdge.getByText("calls")).toBeVisible();
  const renderedPaths = await editedEdge.locator("path").evaluateAll((paths) =>
    paths.map((path) => ({
      d: path.getAttribute("d") ?? "",
      dash: path.getAttribute("stroke-dasharray"),
      markerStart: path.getAttribute("marker-start"),
      markerEnd: path.getAttribute("marker-end"),
    })),
  );
  const arcPaths = renderedPaths.filter((item) => item.d.includes(" Q "));
  if (arcPaths.length === 0) throw new Error("Expected an arc edge path");
  expect(arcPaths.some((item) => item.dash)).toBe(true);
  expect(arcPaths.some((item) => item.markerStart)).toBe(true);
  expect(arcPaths.some((item) => item.markerEnd)).toBe(true);
  const arcPath = arcPaths[0];
  if (!arcPath) throw new Error("Expected an arc edge path");

  // Moving a node reroutes its attached edge live.
  const decisionNode = page.getByRole("button", { name: "Node Decision, diamond", exact: true });
  const decisionBox = await decisionNode.boundingBox();
  if (!decisionBox) throw new Error("Expected decision node bounds");
  const rerouteResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
      response.ok(),
  );
  await page.mouse.move(
    decisionBox.x + decisionBox.width / 2,
    decisionBox.y + decisionBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    decisionBox.x + decisionBox.width / 2 + 60,
    decisionBox.y + decisionBox.height / 2 + 45,
    { steps: 6 },
  );
  await page.mouse.up();
  await rerouteResponse;
  const reroutedD = await editedEdge
    .locator("path")
    .evaluateAll(
      (paths) =>
        paths.find((path) => (path.getAttribute("d") ?? "").includes(" Q "))?.getAttribute("d") ??
        "",
    );
  expect(reroutedD).not.toBe(arcPath.d);
  await expect(page.getByRole("button", { name: "Edge Decision to Start" })).toBeVisible();

  // Tidy lays out the whole diagram and undo restores the manual positions in one step.
  const beforeTidy = await ws.api<DiagramResponse>(open, `/api/diagrams/${diagramId}`);
  const apiNodeBeforeTidy = await apiNode.boundingBox();
  const tidyResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/layout` &&
      response.ok(),
  );
  await toolbar.getByRole("button", { name: "Tidy", exact: true }).click();
  const tidyPayload = (await (await tidyResponse).json()) as DiagramResponse & {
    positions: Array<{ id: string; x: number; y: number }>;
  };
  expect(tidyPayload.positions).toHaveLength(3);
  expect(tidyPayload.diagram.rev).toBe(beforeTidy.body.diagram.rev + 1);
  const beforeById = new Map(
    beforeTidy.body.diagram.graph.nodes.map((node) => [node.id, { x: node.x, y: node.y }]),
  );
  expect(
    tidyPayload.positions.some((position) => {
      const previous = beforeById.get(position.id);
      return previous?.x !== position.x || previous?.y !== position.y;
    }),
  ).toBe(true);

  const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
  const undoResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/undo") &&
      response.ok(),
  );
  const diagramRefetch = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === `/api/diagrams/${created.card.id}` &&
      response.ok(),
  );
  await page.keyboard.press(undoKey);
  await undoResponse;
  await diagramRefetch;
  const afterUndo = await ws.api<DiagramResponse>(open, `/api/diagrams/${diagramId}`);
  expect(afterUndo.body.diagram.graph.nodes).toEqual(beforeTidy.body.diagram.graph.nodes);
  if (apiNodeBeforeTidy) {
    await expect
      .poll(async () => {
        const box = await apiNode.boundingBox();
        if (!box) return Number.POSITIVE_INFINITY;
        return Math.abs(box.x - apiNodeBeforeTidy.x) + Math.abs(box.y - apiNodeBeforeTidy.y);
      })
      .toBeLessThan(6);
  }

  // The Diagram Card still moves through the existing card mechanics.
  const cardBox = await card.boundingBox();
  if (!cardBox) throw new Error("Expected diagram card bounds");
  const cardMove = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${created.card.id}` &&
      response.ok(),
  );
  await page.mouse.move(cardBox.x + 40, cardBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(cardBox.x + 40 + 45, cardBox.y + 10 + 25, { steps: 5 });
  await page.mouse.up();
  const movedCard = (await (await cardMove).json()) as {
    card: { x: number; y: number };
  };
  expect(movedCard.card.x).toBe(created.card.x + 45);
  expect(movedCard.card.y).toBe(created.card.y + 25);
  await expect(page.getByRole("button", { name: "Resize card" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Rotate card" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete card" })).toBeVisible();

  // Reload restores nodes, labels, styled connector and edited positions.
  await page.reload();
  await expect(page.getByRole("article", { name: /Diagram card: New diagram/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Node API, box", exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Node Decision, diamond", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Node Start, pill", exact: true })).toBeVisible();
  const reloadedEdge = page.getByRole("button", {
    name: "Edge API to Decision: calls",
    exact: true,
  });
  await expect(reloadedEdge).toBeVisible();
  await reloadedEdge.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Edge label" })).toHaveValue("calls");
  await expect(page.getByRole("combobox", { name: "Edge style" })).toHaveValue("dashed");
  await expect(page.getByRole("combobox", { name: "Arrow" })).toHaveValue("both");
  await expect(page.getByRole("combobox", { name: "Routing" })).toHaveValue("arc");
  const persisted = await ws.api<DiagramResponse>(open, `/api/diagrams/${diagramId}`);
  expect(persisted.body.diagram.graph.nodes.map((node) => node.label)).toEqual([
    "API",
    "Decision",
    "Start",
  ]);
  expect(persisted.body.diagram.graph.edges).toHaveLength(2);

  // Edges and nodes delete in place after the two-step confirmation; deleting a node also
  // removes its incident edge.
  const isConfirmedDiagramDelete = (response: {
    request(): { method(): string; postDataJSON(): unknown };
    url(): string;
    ok(): boolean;
  }) => {
    if (
      response.request().method() !== "DELETE" ||
      new URL(response.url()).pathname !== `/api/diagrams/${diagramId}/elements` ||
      !response.ok()
    ) {
      return false;
    }
    const body = response.request().postDataJSON() as { dry_run?: boolean } | null;
    return body?.dry_run !== true;
  };
  const deleteEdgeResponse = page.waitForResponse(isConfirmedDiagramDelete);
  await page.getByRole("button", { name: "Delete edge", exact: true }).click();
  await deleteEdgeResponse;
  await expect(page.getByRole("button", { name: /^Edge API to Decision/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Node Decision, diamond", exact: true }).click();
  const deleteNodeResponse = page.waitForResponse(isConfirmedDiagramDelete);
  await page.keyboard.press("Delete");
  await deleteNodeResponse;
  await expect(
    page.getByRole("button", { name: "Node Decision, diamond", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edge Decision to Start" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Node API, box", exact: true })).toBeVisible();
});

test("multi-selects nodes and Tidies only the selection, with undo restoring all positions", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const created = await ws.api<{
    card: { id: string };
    diagram: { id: string };
  }>(open, `/api/boards/${map.id}/diagrams`, {
    method: "POST",
    body: { diagram_type: "flowchart", title: "Selection flow", x: 60, y: 100 },
  });
  expect(created.status).toBe(201);
  const diagramId = created.body.diagram.id;
  const cardId = created.body.card.id;
  const added = await ws.api<{ rev: number }>(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "POST",
    body: {
      expected_rev: 1,
      nodes: [
        { id: "a", shape: "box", label: "A", x: 100, y: 500, w: 140, h: 52 },
        { id: "b", shape: "diamond", label: "B", x: 700, y: 100, w: 150, h: 84 },
        { id: "c", shape: "pill", label: "C", x: 900, y: 650, w: 128, h: 46 },
      ],
    },
  });
  expect(added.status).toBe(201);
  const connected = await ws.api(open, `/api/diagrams/${diagramId}/edges`, {
    method: "POST",
    body: {
      expected_rev: 2,
      edges: [
        { id: "e1", from: "a", to: "b" },
        { id: "e2", from: "b", to: "c" },
      ],
    },
  });
  expect(connected.status).toBe(201);

  await page.goto(open.url.toString());
  const card = page.getByRole("article", { name: /Diagram card: Selection flow/ });
  await expect(card).toBeVisible();
  const toolbar = page.getByRole("toolbar", { name: "Diagram tools" });
  await expect(toolbar).toBeVisible();

  const before = await ws.api<DiagramResponse>(open, `/api/diagrams/${diagramId}`);
  const nodeA = page.getByRole("button", { name: "Node A, box", exact: true });
  const nodeB = page.getByRole("button", { name: "Node B, diamond", exact: true });
  await nodeA.click();
  await nodeB.click({ modifiers: ["Shift"] });
  const tidySelection = toolbar.getByRole("button", { name: "Tidy selection", exact: true });
  await expect(tidySelection).toBeEnabled();

  const tidyResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/layout` &&
      response.ok(),
  );
  await tidySelection.click();
  const response = await tidyResponse;
  const requestBody = response.request().postDataJSON() as {
    scope?: { node_ids?: string[] };
    direction?: string;
  };
  expect(requestBody.scope?.node_ids?.slice().sort()).toEqual(["a", "b"]);
  expect(requestBody.direction).toBe("TB");
  const tidyPayload = (await response.json()) as DiagramResponse & {
    positions: Array<{ id: string; x: number; y: number }>;
  };
  expect(tidyPayload.positions.map((position) => position.id).sort()).toEqual(["a", "b"]);

  const beforeById = new Map(before.body.diagram.graph.nodes.map((node) => [node.id, node]));
  const afterById = new Map(
    tidyPayload.diagram.graph.nodes.map((node) => [node.id, { x: node.x, y: node.y }]),
  );
  const untouched = beforeById.get("c");
  const stillC = afterById.get("c");
  if (!untouched || !stillC) throw new Error("Expected unselected node C");
  expect(stillC).toEqual({ x: untouched.x, y: untouched.y });
  const moved = ["a", "b"].some((id) => {
    const beforeNode = beforeById.get(id);
    const afterNode = afterById.get(id);
    return (
      beforeNode && afterNode && (beforeNode.x !== afterNode.x || beforeNode.y !== afterNode.y)
    );
  });
  expect(moved).toBe(true);

  const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
  const undoResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/undo") &&
      response.ok(),
  );
  const diagramRefetch = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === `/api/diagrams/${cardId}` &&
      response.ok(),
  );
  await page.keyboard.press(undoKey);
  await undoResponse;
  await diagramRefetch;
  const afterUndo = await ws.api<DiagramResponse>(open, `/api/diagrams/${diagramId}`);
  expect(afterUndo.body.diagram.graph.nodes).toEqual(before.body.diagram.graph.nodes);
});

test("drags a node connection handle directly onto another node to draw an arrow", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const created = await ws.api<{
    card: { id: string };
    diagram: { id: string };
  }>(open, `/api/boards/${map.id}/diagrams`, {
    method: "POST",
    body: { diagram_type: "flowchart", title: "Drag flow", x: 60, y: 100 },
  });
  expect(created.status).toBe(201);
  const diagramId = created.body.diagram.id;
  const added = await ws.api(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "POST",
    body: {
      expected_rev: 1,
      nodes: [
        { id: "a", shape: "box", label: "A", x: 80, y: 130, w: 140, h: 58 },
        { id: "b", shape: "diamond", label: "B", x: 560, y: 130, w: 150, h: 84 },
      ],
    },
  });
  expect(added.status).toBe(201);

  await page.goto(open.url.toString());
  await expect(page.getByRole("article", { name: /Diagram card: Drag flow/ })).toBeVisible();
  const nodeA = page.getByRole("button", { name: "Node A, box", exact: true });
  const nodeB = page.getByRole("button", { name: "Node B, diamond", exact: true });
  await expect(nodeA).toBeVisible();
  await expect(nodeB).toBeVisible();

  await nodeA.hover();
  const handle = page.getByRole("button", { name: "Connect from A (right)", exact: true });
  await expect(handle).toBeVisible();
  const handleBox = await handle.boundingBox();
  const targetBox = await nodeB.boundingBox();
  if (!handleBox || !targetBox) throw new Error("Expected connection handle and node bounds");

  const edgeResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
      response.ok(),
  );
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, {
    steps: 10,
  });
  await expect(page.getByRole("status")).toHaveText("Release to connect to this node");
  await page.mouse.up();

  const connected = (await (await edgeResponse).json()) as DiagramResponse;
  expect(connected.diagram.graph.edges).toHaveLength(1);
  expect(connected.diagram.graph.edges[0]).toMatchObject({
    id: "e1",
    from: "a",
    to: "b",
    arrow: "forward",
    style: "solid",
    routing: "elbow",
  });
  await expect(page.getByRole("button", { name: "Edge A to B", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Edge editor" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "Edge A to B", exact: true })).toBeVisible();
});
