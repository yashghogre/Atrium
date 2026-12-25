import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  callAddDiagramNodes,
  callConnectDiagramNodes,
  callCreateDiagram,
  callDeleteDiagramElements,
  callGetDiagram,
  callLayoutDiagram,
  callListBoards,
  callTool,
  callUpdateDiagramNodes,
  connectMcp,
  type DiagramView,
  type McpSession,
} from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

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

test("diagram MCP tools expose annotations, edit the graph, generate Mermaid and enforce revisions", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Diagram Client" });

  const tools = await session.client.listTools();
  const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
  expect(byName.get("get_diagram")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("get_diagram")?.inputSchema.required ?? []).toContain("diagram_id");
  for (const name of [
    "create_diagram",
    "add_diagram_nodes",
    "update_diagram_nodes",
    "connect_diagram_nodes",
    "layout_diagram",
  ]) {
    expect(byName.get(name)?.annotations?.readOnlyHint, `${name} readOnlyHint`).toBe(false);
    expect(byName.get(name)?.annotations?.destructiveHint, `${name} destructiveHint`).toBe(false);
  }
  const remove = byName.get("delete_diagram_elements");
  expect(remove?.annotations?.readOnlyHint).toBe(false);
  expect(remove?.annotations?.destructiveHint).toBe(true);
  expect(byName.get("create_diagram")?.inputSchema.required ?? []).toContain("board_id");
  expect(byName.get("create_diagram")?.inputSchema.required ?? []).toContain("diagram_type");
  expect(byName.get("add_diagram_nodes")?.inputSchema.required ?? []).toContain("nodes");
  expect(byName.get("update_diagram_nodes")?.inputSchema.required ?? []).toContain("nodes");
  expect(byName.get("connect_diagram_nodes")?.inputSchema.required ?? []).toContain("edges");
  expect(byName.get("delete_diagram_elements")?.inputSchema.required ?? []).toContain("ids");
  expect(byName.get("layout_diagram")?.inputSchema.required ?? []).toContain("diagram_id");

  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "flowchart",
    title: "Agent flow",
    x: 40,
    y: 50,
  });
  expect(created.isError).toBe(false);
  const diagram = created.result?.diagram;
  if (!diagram) throw new Error("Expected created diagram");
  expect(created.result).toMatchObject({
    ok: true,
    id: diagram.id,
    diagram_id: diagram.id,
    card_id: diagram.card_id,
    ids: [diagram.id, diagram.card_id],
    rev: 1,
  });
  expect(typeof created.result?.change_rev).toBe("number");
  expect(diagram).toMatchObject({
    id: diagram.id,
    card_id: diagram.card_id,
    board_id: map.id,
    diagram_type: "flowchart",
    title: "Agent flow",
    rev: 1,
    graph: { nodes: [], edges: [] },
    mermaid: "flowchart TB",
    layout: { mode: "manual" },
    theme: {},
  });
  expect(diagram.source_hash.length).toBe(64);

  const unsupported = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "sequence",
  });
  expect(unsupported.isError).toBe(true);
  expect(unsupported.error?.code).toBe("invalid");
  const missingBoard = await callCreateDiagram(session, {
    board_id: "missing-board",
    diagram_type: "flowchart",
  });
  expect(missingBoard.isError).toBe(true);
  expect(missingBoard.error?.code).toBe("not_found");

  const added = await callAddDiagramNodes(session, {
    diagram_id: diagram.id,
    nodes: [
      { shape: "box", label: "API" },
      { shape: "diamond", label: "Auth?" },
      { shape: "pill", label: "Start" },
    ],
    expected_rev: 1,
  });
  expect(added.isError).toBe(false);
  expect(added.result).toMatchObject({ ok: true, ids: ["n1", "n2", "n3"], rev: 2 });
  expect(added.result?.nodes.map((node) => node.shape)).toEqual(["box", "diamond", "pill"]);
  expect(added.result?.nodes[0]).toMatchObject({ kind: "shape", shape: "box", label: "API" });

  const staleAdd = await callAddDiagramNodes(session, {
    diagram_id: diagram.id,
    nodes: [{ label: "Late" }],
    expected_rev: 1,
  });
  expect(staleAdd.isError).toBe(true);
  expect(staleAdd.error?.code).toBe("stale_rev");

  const updated = await callUpdateDiagramNodes(session, {
    diagram_id: diagram.id,
    nodes: [
      {
        id: "n1",
        patch: { label: "Gateway", x: 120, y: 80, w: 170, h: 60 },
        expected_rev: 2,
      },
    ],
    expected_rev: 2,
  });
  expect(updated.isError).toBe(false);
  expect(updated.result).toMatchObject({ ok: true, ids: ["n1"], rev: 3 });
  expect(updated.result?.nodes[0]).toMatchObject({
    id: "n1",
    label: "Gateway",
    x: 120,
    y: 80,
    w: 170,
    h: 60,
  });

  const staleUpdate = await callUpdateDiagramNodes(session, {
    diagram_id: diagram.id,
    nodes: [{ id: "n1", patch: { label: "Stale" }, expected_rev: 2 }],
    expected_rev: 2,
  });
  expect(staleUpdate.isError).toBe(true);
  expect(staleUpdate.error?.code).toBe("stale_rev");
  const unknownNode = await callUpdateDiagramNodes(session, {
    diagram_id: diagram.id,
    nodes: [{ id: "ghost", patch: { label: "Ghost" } }],
    expected_rev: 3,
  });
  expect(unknownNode.isError).toBe(true);
  expect(unknownNode.error?.code).toBe("not_found");
  const invalidPatch = await callUpdateDiagramNodes(session, {
    diagram_id: diagram.id,
    nodes: [{ id: "n1", patch: { shape: "hexagon" } }],
    expected_rev: 3,
  });
  expect(invalidPatch.isError).toBe(true);
  expect(invalidPatch.error?.code).toBe("invalid");

  const connected = await callConnectDiagramNodes(session, {
    diagram_id: diagram.id,
    edges: [
      { from: "n1", to: "n2", label: "checks", style: "dashed", arrow: "both", routing: "arc" },
      { from: "n2", to: "n3" },
    ],
    expected_rev: 3,
  });
  expect(connected.isError).toBe(false);
  expect(connected.result).toMatchObject({ ok: true, ids: ["e1", "e2"], rev: 4 });
  expect(connected.result?.edges).toEqual([
    {
      id: "e1",
      from: "n1",
      to: "n2",
      label: "checks",
      style: "dashed",
      arrow: "both",
      routing: "arc",
    },
    {
      id: "e2",
      from: "n2",
      to: "n3",
      label: "",
      style: "solid",
      arrow: "forward",
      routing: "elbow",
    },
  ]);

  const dangling = await callConnectDiagramNodes(session, {
    diagram_id: diagram.id,
    edges: [{ from: "n1", to: "missing" }],
    expected_rev: 4,
  });
  expect(dangling.isError).toBe(true);
  expect(dangling.error?.code).toBe("not_found");
  const selfEdge = await callConnectDiagramNodes(session, {
    diagram_id: diagram.id,
    edges: [{ from: "n1", to: "n1" }],
    expected_rev: 4,
  });
  expect(selfEdge.isError).toBe(true);
  expect(selfEdge.error?.code).toBe("invalid");

  const read = await callGetDiagram(session, { diagram_id: diagram.id });
  expect(read.isError).toBe(false);
  const graph = read.result as DiagramView;
  expect(graph.rev).toBe(4);
  expect(graph.graph.nodes.map((node) => node.id)).toEqual(["n1", "n2", "n3"]);
  expect(graph.graph.edges.map((edge) => edge.id)).toEqual(["e1", "e2"]);
  expect(graph.mermaid).toBe(
    [
      "flowchart TB",
      '  n1["Gateway"]',
      '  n2{"Auth?"}',
      '  n3(["Start"])',
      '  n1 e1@<-.->|"checks"| n2',
      "  n2 e2@--> n3",
    ].join("\n"),
  );
  expect(graph.source_text).toBe(graph.mermaid);
  expect(graph.layout).toEqual({ mode: "manual" });
  expect(graph.theme).toEqual({});
  const byCard = await callGetDiagram(session, { diagram_id: diagram.card_id });
  expect(byCard.result?.id).toBe(diagram.id);
  const missingDiagram = await callGetDiagram(session, { diagram_id: "missing-diagram" });
  expect(missingDiagram.isError).toBe(true);
  expect(missingDiagram.error?.code).toBe("not_found");

  const laidOut = await callLayoutDiagram(session, {
    diagram_id: diagram.id,
    algorithm: "dagre",
    direction: "TB",
    expected_rev: 4,
  });
  expect(laidOut.isError).toBe(false);
  expect(laidOut.result).toMatchObject({ ok: true, ids: ["n1", "n2", "n3"], rev: 5 });
  expect(laidOut.result?.positions).toHaveLength(3);
  const afterLayout = await callGetDiagram(session, { diagram_id: diagram.id });
  for (const position of laidOut.result?.positions ?? []) {
    const node = afterLayout.result?.graph.nodes.find((item) => item.id === position.id);
    expect(node).toMatchObject({ x: position.x, y: position.y });
  }
  const scoped = await callLayoutDiagram(session, {
    diagram_id: diagram.id,
    direction: "LR",
    scope: { node_ids: ["n1", "n2"] },
    expected_rev: 5,
  });
  expect(scoped.isError).toBe(false);
  expect(scoped.result).toMatchObject({ ok: true, ids: ["n1", "n2"], rev: 6 });
  const staleLayout = await callLayoutDiagram(session, {
    diagram_id: diagram.id,
    expected_rev: 5,
  });
  expect(staleLayout.isError).toBe(true);
  expect(staleLayout.error?.code).toBe("stale_rev");
  const badAlgorithm = await callLayoutDiagram(session, {
    diagram_id: diagram.id,
    algorithm: "elk",
    expected_rev: 6,
  });
  expect(badAlgorithm.isError).toBe(true);
  expect(badAlgorithm.error?.code).toBe("invalid");

  const dryRun = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["n3"],
    dry_run: true,
    expected_rev: 6,
  });
  expect(dryRun.isError).toBe(false);
  expect(dryRun.result).toMatchObject({
    ok: true,
    dry_run: true,
    operation: "delete_diagram_elements",
    would_delete: { nodes: ["n3"], edges: ["e2"] },
  });
  expect(typeof dryRun.result?.confirmation_token).toBe("string");
  expect(Number.isNaN(Date.parse(dryRun.result?.expires_at ?? ""))).toBe(false);
  expect((await callGetDiagram(session, { diagram_id: diagram.id })).result?.rev).toBe(6);

  const missingToken = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["n3"],
    expected_rev: 6,
  });
  expect(missingToken.isError).toBe(true);
  expect(missingToken.error?.code).toBe("invalid");
  const unknownToken = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["n3"],
    expected_rev: 6,
    confirmation_token: "unknown-token",
  });
  expect(unknownToken.isError).toBe(true);
  expect(unknownToken.error?.code).toBe("invalid");
  const wrongTarget = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["n1"],
    expected_rev: 6,
    confirmation_token: dryRun.result?.confirmation_token,
  });
  expect(wrongTarget.isError).toBe(true);
  expect(wrongTarget.error?.code).toBe("forbidden");
  expect((await callGetDiagram(session, { diagram_id: diagram.id })).result?.rev).toBe(6);

  const removed = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["n3"],
    expected_rev: 6,
    confirmation_token: dryRun.result?.confirmation_token,
  });
  expect(removed.isError).toBe(false);
  expect(removed.result).toMatchObject({
    ok: true,
    dry_run: false,
    ids: ["n3", "e2"],
    deleted: { nodes: ["n3"], edges: ["e2"] },
    rev: 7,
  });
  const afterDelete = await callGetDiagram(session, { diagram_id: diagram.id });
  expect(afterDelete.result?.graph.nodes.map((node) => node.id)).toEqual(["n1", "n2"]);
  expect(afterDelete.result?.graph.edges.map((edge) => edge.id)).toEqual(["e1"]);
  const reusedToken = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["n3"],
    expected_rev: 6,
    confirmation_token: dryRun.result?.confirmation_token,
  });
  expect(reusedToken.isError).toBe(true);
  expect(reusedToken.error?.code).toBe("invalid");

  const log = await callTool<{ changes: Array<{ op: string; actor: string; actor_kind: string }> }>(
    session,
    "changes_since",
    {},
  );
  const ops = log.result?.changes.map((change) => change.op) ?? [];
  expect(ops).toEqual([
    "diagrams.create",
    "diagrams.nodes.add",
    "diagrams.nodes.update",
    "diagrams.edges.connect",
    "diagrams.layout",
    "diagrams.layout",
    "diagrams.elements.delete",
  ]);
  for (const change of log.result?.changes ?? []) {
    expect(change).toMatchObject({ actor: "Diagram Client", actor_kind: "agent" });
  }

  const staleDry = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["n2"],
    dry_run: true,
    expected_rev: 7,
  });
  expect(staleDry.isError).toBe(false);
  const staleDiag = await callUpdateDiagramNodes(session, {
    diagram_id: diagram.id,
    nodes: [{ id: "n1", patch: { label: "N1 edited" } }],
    expected_rev: 7,
  });
  expect(staleDiag.isError).toBe(false);
  const staleDelete = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["n2"],
    expected_rev: 7,
    confirmation_token: staleDry.result?.confirmation_token,
  });
  expect(staleDelete.isError).toBe(true);
  expect(staleDelete.error?.code).toBe("stale_rev");
  const missingDelete = await callDeleteDiagramElements(session, {
    diagram_id: diagram.id,
    ids: ["ghost"],
    dry_run: true,
    expected_rev: 8,
  });
  expect(missingDelete.isError).toBe(true);
  expect(missingDelete.error?.code).toBe("not_found");
});

test("diagram tools resolve the Garden from the project folder and honor explicit garden_id", async () => {
  const alpha = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  session = await connectMcp(ws, { cwd: beta.dir });

  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const created = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "architecture",
    title: "Beta architecture",
  });
  expect(created.isError).toBe(false);
  const diagramId = created.result?.diagram_id;
  if (!diagramId) throw new Error("Expected diagram id");
  expect(created.result?.diagram.board_id).toBe(map.id);

  const unknownGarden = await callGetDiagram(session, {
    diagram_id: diagramId,
    garden_id: "not-a-garden",
  });
  expect(unknownGarden.isError).toBe(true);
  expect(unknownGarden.error?.code).toBe("not_found");

  // From a different Garden folder, garden_id selects the Garden that owns the diagram.
  await session.close();
  session = await connectMcp(ws, { cwd: alpha.dir });
  const explicit = await callGetDiagram(session, {
    diagram_id: diagramId,
    garden_id: beta.id,
  });
  expect(explicit.isError).toBe(false);
  expect(explicit.result?.diagram_type).toBe("architecture");

  // Outside any Garden without garden_id, a read fails structurally and never creates one.
  await session.close();
  session = await connectMcp(ws, { cwd: ws.root });
  const outside = await callGetDiagram(session, { diagram_id: diagramId });
  expect(outside.isError).toBe(true);
  expect(outside.error?.code).toBe("not_found");
  const themeless = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "flowchart",
  });
  expect(themeless.isError).toBe(true);
  expect(themeless.error?.code).toBe("not_found");
});
