import { expect, test } from "@playwright/test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

interface DiagramNodeShape {
  id: string;
  kind: string;
  shape?: string;
  icon?: string;
  label: string;
  text?: string;
  items?: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  parentId?: string;
  style?: Record<string, unknown>;
}

interface DiagramShape {
  diagram: {
    id: string;
    rev: number;
    theme: Record<string, unknown>;
    graph: {
      nodes: DiagramNodeShape[];
      edges: Array<{
        id: string;
        from: string;
        to: string;
        style: string;
        override?: Record<string, unknown>;
      }>;
    };
  };
}

test("adds icons, shapes, nested groups, legend, note, theme and element overrides from the editor", async ({
  page,
}) => {
  const garden = ws.initGarden("alpha");
  const open: OpenResult = await ws.open("alpha");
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
    card: { id: string };
    diagram: { id: string };
  };
  const diagramId = created.diagram.id;
  const toolbar = page.getByRole("toolbar", { name: "Diagram tools" });
  await expect(toolbar).toBeVisible();
  const editor = page.locator(".diagramEditor");

  const getDiagram = async (): Promise<DiagramShape["diagram"]> => {
    const payload = await ws.api<DiagramShape>(open, `/api/diagrams/${diagramId}`);
    return payload.body.diagram;
  };
  const waitNodesPost = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
        response.ok(),
    );
  const waitNodesPatch = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === `/api/diagrams/${diagramId}/nodes` &&
        response.ok(),
    );

  async function addShape(
    buttonName: string,
    label: string,
    shape: string,
  ): Promise<{ id: string; x: number; y: number }> {
    const response = waitNodesPost();
    await toolbar.getByRole("button", { name: buttonName, exact: true }).click();
    const payload = (await (await response).json()) as {
      nodes: Array<{ id: string; x: number; y: number; shape: string; kind: string }>;
    };
    const node = payload.nodes[0];
    if (!node) throw new Error("Expected created shape");
    expect(node).toMatchObject({ kind: "shape", shape });
    await expect(
      page.getByRole("button", { name: `Node ${label}, ${shape}`, exact: true }),
    ).toBeVisible();
    return node;
  }

  const database = await addShape("Add cylinder", "Database", "cylinder");
  const documentNode = await addShape("Add document", "Document", "document");
  const cloud = await addShape("Add cloud", "Cloud", "cloud");
  expect(database.y).toBeLessThan(cloud.y + 300);
  await expect(
    page.locator(`[data-node-id="${database.id}"] .diagramNodeShape`).first(),
  ).toBeVisible();
  await expect(
    page.locator(`[data-node-id="${documentNode.id}"] path.diagramNodeShape`),
  ).toBeVisible();
  await expect(page.locator(`[data-node-id="${cloud.id}"] path.diagramNodeShape`)).toBeVisible();
  // Cylinder renders an ellipse cap and a body path.
  await expect(page.locator(`[data-node-id="${database.id}"] ellipse`)).toHaveCount(1);

  // Icon picker: search the offline catalog and add an icon node.
  await toolbar.getByRole("button", { name: "Add icon", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Icon picker" });
  await expect(picker).toBeVisible();
  await picker.getByLabel("Search icons").fill("postgres");
  await expect(picker.getByRole("button", { name: "Use icon PostgreSQL" })).toBeVisible();
  const iconPost = waitNodesPost();
  await picker.getByRole("button", { name: "Use icon PostgreSQL" }).click();
  const iconPayload = (await (await iconPost).json()) as {
    nodes: Array<{ id: string; kind: string; icon: string; label: string }>;
  };
  const postgresNode = iconPayload.nodes[0];
  if (!postgresNode) throw new Error("Expected icon node");
  expect(postgresNode).toMatchObject({ kind: "icon", icon: "logos:postgres" });
  await expect(picker).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Node PostgreSQL, icon", exact: true }),
  ).toBeVisible();
  await expect(page.locator(`[data-node-id="${postgresNode.id}"] ellipse`).first()).toBeVisible();

  // Custom SVG upload from the picker becomes a reusable icon node.
  await toolbar.getByRole("button", { name: "Add icon", exact: true }).click();
  await expect(picker).toBeVisible();
  const uploadResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/gardens/${open.gardenId}/icons` &&
      response.status() === 201,
  );
  const customPost = waitNodesPost();
  await picker.getByLabel("Upload custom SVG").setInputFiles({
    name: "Team badge.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#a78bfa"/></svg>',
    ),
  });
  await uploadResponse;
  const customPayload = (await (await customPost).json()) as {
    nodes: Array<{ id: string; kind: string; icon: string; label: string }>;
  };
  const customNode = customPayload.nodes[0];
  if (!customNode) throw new Error("Expected custom icon node");
  expect(customNode.kind).toBe("icon");
  expect(customNode.icon.startsWith("custom:")).toBe(true);
  expect(customNode.label).toBe("Team badge");
  await expect(
    page.getByRole("button", { name: "Node Team badge, icon", exact: true }),
  ).toBeVisible();
  await expect(page.locator(`[data-node-id="${customNode.id}"] circle[r="9"]`)).toBeVisible();

  // Legend and note are diagram elements rendered distinctly.
  const legendPost = waitNodesPost();
  await toolbar.getByRole("button", { name: "Add legend", exact: true }).click();
  const legendPayload = (await (await legendPost).json()) as {
    nodes: Array<{ id: string; kind: string; items: string[] }>;
  };
  const legendNode = legendPayload.nodes[0];
  if (!legendNode) throw new Error("Expected legend node");
  expect(legendNode.kind).toBe("legend");
  await expect(
    page.getByRole("button", { name: "Node Legend, legend", exact: true }),
  ).toBeVisible();
  await expect(page.locator(`[data-node-id="${legendNode.id}"]`)).toContainText("Service");

  const notePost = waitNodesPost();
  await toolbar.getByRole("button", { name: "Add note", exact: true }).click();
  const notePayload = (await (await notePost).json()) as {
    nodes: Array<{ id: string; kind: string; text: string }>;
  };
  const noteNode = notePayload.nodes[0];
  if (!noteNode) throw new Error("Expected note node");
  expect(noteNode.kind).toBe("note");
  await expect(page.getByRole("button", { name: "Node Note, note", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Node Note, note", exact: true }).click();
  const nodeEditor = page.getByRole("group", { name: "Node editor" });
  await expect(nodeEditor).toBeVisible();
  const notePatch = waitNodesPatch();
  await nodeEditor.getByLabel("Note text").fill("Check retries in the gateway");
  await nodeEditor.getByLabel("Note text").press("Tab");
  const notePatched = (await (await notePatch).json()) as {
    nodes: Array<{ id: string; text: string }>;
  };
  expect(notePatched.nodes[0]?.text).toBe("Check retries in the gateway");
  await expect(page.locator(`[data-node-id="${noteNode.id}"]`)).toContainText(
    "Check retries in the gateway",
  );

  // Groups nest, and dragging the outer group moves the nested group with it.
  const groupPost = waitNodesPost();
  await toolbar.getByRole("button", { name: "Add group", exact: true }).click();
  const groupPayload = (await (await groupPost).json()) as {
    nodes: Array<{ id: string; x: number; y: number; kind: string; label: string }>;
  };
  const outerGroup = groupPayload.nodes[0];
  if (!outerGroup) throw new Error("Expected outer group");
  expect(outerGroup.kind).toBe("group");
  await expect(page.getByRole("button", { name: "Node Group, group", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Node Group, group", exact: true }).click();
  const nestedButton = toolbar.getByRole("button", { name: "Add nested group", exact: true });
  await expect(nestedButton).toBeEnabled();
  const nestedPost = waitNodesPost();
  await nestedButton.click();
  const nestedPayload = (await (await nestedPost).json()) as {
    nodes: Array<{ id: string; x: number; y: number; parentId?: string; label: string }>;
  };
  const nestedGroup = nestedPayload.nodes[0];
  if (!nestedGroup) throw new Error("Expected nested group");
  expect(nestedGroup.parentId).toBe(outerGroup.id);
  await expect(
    page.getByRole("button", { name: "Node Group 2, group", exact: true }),
  ).toBeVisible();

  const beforeDrag = await getDiagram();
  const beforeOuter = beforeDrag.graph.nodes.find((node) => node.id === outerGroup.id);
  const beforeInner = beforeDrag.graph.nodes.find((node) => node.id === nestedGroup.id);
  const beforeNote = beforeDrag.graph.nodes.find((node) => node.id === noteNode.id);
  if (!beforeOuter || !beforeInner || !beforeNote) throw new Error("Expected group nodes");
  const outerBox = await page.locator(`[data-node-id="${outerGroup.id}"]`).boundingBox();
  if (!outerBox) throw new Error("Expected outer group bounds");
  const dragResponse = waitNodesPatch();
  await page.mouse.move(outerBox.x + outerBox.width / 2, outerBox.y + 8);
  await page.mouse.down();
  await page.mouse.move(outerBox.x + outerBox.width / 2 + 55, outerBox.y + 8 + 32, {
    steps: 6,
  });
  await page.mouse.up();
  await dragResponse;
  const afterDrag = await getDiagram();
  const afterOuter = afterDrag.graph.nodes.find((node) => node.id === outerGroup.id);
  const afterInner = afterDrag.graph.nodes.find((node) => node.id === nestedGroup.id);
  const afterNote = afterDrag.graph.nodes.find((node) => node.id === noteNode.id);
  if (!afterOuter || !afterInner || !afterNote) throw new Error("Expected moved group nodes");
  const outerDx = afterOuter.x - beforeOuter.x;
  const outerDy = afterOuter.y - beforeOuter.y;
  expect(outerDx).toBeGreaterThan(20);
  expect(outerDy).toBeGreaterThan(10);
  expect(afterInner.x - beforeInner.x).toBe(outerDx);
  expect(afterInner.y - beforeInner.y).toBe(outerDy);
  expect(afterNote.x).toBe(beforeNote.x);
  expect(afterNote.y).toBe(beforeNote.y);

  // Theme presets and typeface controls apply and persist through the daemon.
  const waitThemePatch = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === `/api/diagrams/${diagramId}/theme` &&
        response.ok(),
    );
  const presetSelect = toolbar.getByLabel("Color preset");
  const pastelResponse = waitThemePatch();
  await presetSelect.selectOption("pastel");
  const pastelPayload = (await (await pastelResponse).json()) as DiagramShape;
  expect(pastelPayload.diagram.theme.preset).toBe("pastel");
  await expect(editor).toHaveAttribute("data-theme-preset", "pastel");
  await expect(
    page.locator(`[data-node-id="${database.id}"] .diagramNodeShape`).first(),
  ).toHaveAttribute("fill", "#fce7f3");

  const boldResponse = waitThemePatch();
  await presetSelect.selectOption("bold");
  await boldResponse;
  await expect(editor).toHaveAttribute("data-theme-preset", "bold");

  const pastelAgain = waitThemePatch();
  await presetSelect.selectOption("pastel");
  await pastelAgain;

  const typefaceSelect = toolbar.getByLabel("Typeface");
  const roughResponse = waitThemePatch();
  await typefaceSelect.selectOption("rough");
  const roughPayload = (await (await roughResponse).json()) as DiagramShape;
  expect(roughPayload.diagram.theme).toEqual({ preset: "pastel", typeface: "rough" });
  await expect(editor).toHaveAttribute("data-theme-typeface", "rough");
  await expect(editor).toHaveAttribute("data-rough", "true");
  const roughFilter = await page
    .locator(`[data-node-id="${database.id}"] .diagramNodeShape`)
    .first()
    .getAttribute("filter");
  expect(roughFilter ?? "").toContain("rough");

  // Per-element override on a node takes precedence over the preset.
  await page.getByRole("button", { name: "Node Database, cylinder", exact: true }).click();
  await expect(nodeEditor).toBeVisible();
  const fillResponse = waitNodesPatch();
  await nodeEditor.getByLabel("Node fill").selectOption("teal");
  const fillPayload = (await (await fillResponse).json()) as {
    nodes: Array<{ id: string; style?: Record<string, unknown> }>;
  };
  expect(fillPayload.nodes[0]?.style).toEqual({ fill: "teal" });
  await expect(
    page.locator(`[data-node-id="${database.id}"] .diagramNodeShape`).first(),
  ).toHaveAttribute("fill", "#2dd4bf");

  // Connect two shapes and override the edge color from the edge editor.
  await toolbar.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("button", { name: "Node Database, cylinder", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Connect: pick the target node");
  const edgePost = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Node Document, document", exact: true }).click();
  const edgePayload = (await (await edgePost).json()) as {
    edges: Array<{ id: string; from: string; to: string }>;
  };
  const edge = edgePayload.edges[0];
  if (!edge) throw new Error("Expected edge");
  const edgeButton = page.getByRole("button", { name: "Edge Database to Document", exact: true });
  await expect(edgeButton).toBeVisible();
  await edgeButton.focus();
  await page.keyboard.press("Enter");
  const edgeEditor = page.getByRole("group", { name: "Edge editor" });
  await expect(edgeEditor).toBeVisible();
  const edgePatch = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/diagrams/${diagramId}/edges` &&
      response.ok(),
  );
  await edgeEditor.getByLabel("Edge color").selectOption("amber");
  const edgePatched = (await (await edgePatch).json()) as {
    edges: Array<{ id: string; override?: Record<string, unknown> }>;
  };
  expect(edgePatched.edges[0]?.override).toEqual({ color: "amber" });
  await page.getByLabel("flowchart diagram").click({ position: { x: 4, y: 4 } });
  await expect(edgeButton.locator(".diagramEdgeLine")).toHaveAttribute("stroke", "#fbbf24");

  // Reload restores rendering, theme, overrides, groups, legend and note.
  await page.reload();
  await expect(page.getByRole("article", { name: /Diagram card: New diagram/ })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Diagram tools" })).toBeVisible();
  const reloadedEditor = page.locator(".diagramEditor");
  await expect(reloadedEditor).toHaveAttribute("data-theme-preset", "pastel");
  await expect(reloadedEditor).toHaveAttribute("data-theme-typeface", "rough");
  await expect(
    page.getByRole("button", { name: "Node Database, cylinder", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Node Document, document", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Node Cloud, cloud", exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Node PostgreSQL, icon", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Node Team badge, icon", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Node Legend, legend", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Node Group, group", exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Node Group 2, group", exact: true }),
  ).toBeVisible();
  await expect(page.locator(`[data-node-id="${noteNode.id}"]`)).toContainText(
    "Check retries in the gateway",
  );
  await expect(page.locator(`[data-node-id="${customNode.id}"] circle[r="9"]`)).toBeVisible();
  await expect(
    page.locator(`[data-node-id="${database.id}"] .diagramNodeShape`).first(),
  ).toHaveAttribute("fill", "#2dd4bf");
  await expect(
    page.locator(`[data-node-id="${database.id}"] .diagramNodeShape`).first(),
  ).toHaveAttribute("filter", /rough/);
  const reloadedEdge = page.getByRole("button", { name: "Edge Database to Document", exact: true });
  await expect(reloadedEdge.locator(".diagramEdgeLine")).toHaveAttribute("stroke", "#fbbf24");

  const persisted = await getDiagram();
  expect(persisted.theme).toEqual({ preset: "pastel", typeface: "rough" });
  const persistedNode = persisted.graph.nodes.find((node) => node.id === database.id);
  expect(persistedNode?.style).toEqual({ fill: "teal" });
  expect(persisted.graph.nodes.find((node) => node.id === customNode.id)?.icon).toBe(
    customNode.icon,
  );
  expect(persisted.graph.nodes.find((node) => node.id === nestedGroup.id)?.parentId).toBe(
    outerGroup.id,
  );
  expect(persisted.graph.nodes.find((node) => node.id === noteNode.id)?.text).toBe(
    "Check retries in the gateway",
  );
  expect(persisted.graph.nodes.find((node) => node.id === legendNode.id)?.items).toEqual([
    "Service",
    "Database",
  ]);
  expect(persisted.graph.edges.find((item) => item.id === edge.id)?.override).toEqual({
    color: "amber",
  });
  expect(garden.id).toBeTruthy();
});
