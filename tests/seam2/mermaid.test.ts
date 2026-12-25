import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  callAddDiagramNodes,
  callApplyMermaid,
  callConnectDiagramNodes,
  callCreateDiagram,
  callGetDiagram,
  callImportMermaid,
  callListBoards,
  callTool,
  connectMcp,
  type McpSession,
} from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

setDefaultTimeout(25_000);

let ws: TestWorkspace;
let session: McpSession | null = null;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  if (session) await session.close().catch(() => {});
  session = null;
  await ws.dispose();
});

interface ChangesView {
  changes: Array<{ rev: number; op: string; actor: string; actor_kind: string }>;
}

test("apply_mermaid diffs by stable IDs, keeps positions, reports inline-able errors and honors revisions", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Mermaid Agent" });

  const tools = await session.client.listTools();
  const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
  expect(byName.get("get_diagram")?.annotations?.readOnlyHint).toBe(true);
  for (const name of ["apply_mermaid", "import_mermaid"]) {
    const tool = byName.get(name);
    expect(tool?.annotations?.readOnlyHint, `${name} readOnlyHint`).toBe(false);
    expect(tool?.annotations?.destructiveHint, `${name} destructiveHint`).toBe(false);
  }
  expect(byName.get("apply_mermaid")?.inputSchema.required ?? []).toEqual(
    expect.arrayContaining(["diagram_id", "source"]),
  );
  expect(byName.get("import_mermaid")?.inputSchema.required ?? []).toEqual(
    expect.arrayContaining(["board_id", "source"]),
  );

  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const created = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "flowchart",
    title: "Agent flow",
    x: 40,
    y: 50,
  });
  const diagram = created.result?.diagram;
  if (!diagram) throw new Error("Expected created diagram");
  expect(created.result?.diagram.read_only).toBe(false);

  const added = await callAddDiagramNodes(session, {
    diagram_id: diagram.id,
    nodes: [
      { id: "n1", shape: "box", label: "API", x: 120, y: 80 },
      { id: "n2", shape: "diamond", label: "Decision", x: 360, y: 80 },
    ],
    expected_rev: 1,
  });
  expect(added.isError).toBe(false);
  const connected = await callConnectDiagramNodes(session, {
    diagram_id: diagram.id,
    edges: [
      {
        id: "e1",
        from: "n1",
        to: "n2",
        label: "checks",
        style: "dashed",
        arrow: "both",
        routing: "arc",
      },
    ],
    expected_rev: 2,
  });
  expect(connected.isError).toBe(false);
  expect((await callGetDiagram(session, { diagram_id: diagram.id })).result?.rev).toBe(3);

  const editedSource = [
    "flowchart TB",
    '  n1["Gateway"]',
    '  n2{"Decision"}',
    '  n3["Worker"]',
    '  n1 e1@-->|"calls"| n3',
  ].join("\n");
  const applied = await callApplyMermaid(session, {
    diagram_id: diagram.id,
    source: editedSource,
    expected_rev: 3,
  });
  expect(applied.isError).toBe(false);
  expect(applied.result).toMatchObject({
    ok: true,
    ids: [diagram.id],
    changed: true,
    rev: 4,
  });
  expect(typeof applied.result?.change_rev).toBe("number");
  expect(applied.result?.summary).toContain("added 1 node");
  expect(applied.result?.diagram.read_only).toBe(false);
  const nodes = applied.result?.diagram.graph.nodes ?? [];
  const edges = applied.result?.diagram.graph.edges ?? [];
  expect(nodes.map((node) => node.id)).toEqual(["n1", "n2", "n3"]);
  expect(nodes.find((node) => node.id === "n1")).toMatchObject({
    label: "Gateway",
    x: 120,
    y: 80,
  });
  expect(nodes.find((node) => node.id === "n2")).toMatchObject({
    label: "Decision",
    x: 360,
    y: 80,
  });
  const addedNode = nodes.find((node) => node.id === "n3");
  if (!addedNode) throw new Error("Expected auto-placed node");
  expect(addedNode.y).toBeGreaterThan(200);
  expect(edges).toHaveLength(1);
  expect(edges[0]).toMatchObject({
    id: "e1",
    from: "n1",
    to: "n3",
    label: "calls",
    style: "solid",
    arrow: "forward",
    routing: "arc",
  });

  // Invalid source fails structurally without changing the diagram.
  const invalid = await callApplyMermaid(session, {
    diagram_id: diagram.id,
    source: 'flowchart TB\n  n1["unterminated\n',
    expected_rev: 4,
  });
  expect(invalid.isError).toBe(true);
  expect(invalid.error?.code).toBe("invalid");
  expect(invalid.error?.message).toContain("Line");
  const afterInvalid = await callGetDiagram(session, { diagram_id: diagram.id });
  expect(afterInvalid.result?.rev).toBe(4);
  expect(afterInvalid.result?.graph).toEqual(applied.result?.diagram.graph);

  // Stale expected_rev leaves the diagram unchanged.
  const stale = await callApplyMermaid(session, {
    diagram_id: diagram.id,
    source: editedSource,
    expected_rev: 3,
  });
  expect(stale.isError).toBe(true);
  expect(stale.error?.code).toBe("stale_rev");
  expect((await callGetDiagram(session, { diagram_id: diagram.id })).result?.rev).toBe(4);

  // Applying the same generated source is a no-op with no new revision or change row.
  const currentSource = afterInvalid.result?.mermaid ?? "";
  const unchanged = await callApplyMermaid(session, {
    diagram_id: diagram.id,
    source: currentSource,
    expected_rev: 4,
  });
  expect(unchanged.isError).toBe(false);
  expect(unchanged.result).toMatchObject({ changed: false, rev: 4, change_rev: null });
  expect((await callGetDiagram(session, { diagram_id: diagram.id })).result?.rev).toBe(4);

  const missing = await callApplyMermaid(session, {
    diagram_id: "missing-diagram",
    source: "flowchart TB\n  a --> b",
    expected_rev: 4,
  });
  expect(missing.isError).toBe(true);
  expect(missing.error?.code).toBe("not_found");

  // Read-only Garden guard returns forbidden and writes nothing.
  const readOnly = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${garden.id}/settings`,
    { method: "PUT", body: { read_only: true } },
  );
  expect(readOnly.status).toBe(200);
  const forbidden = await callApplyMermaid(session, {
    diagram_id: diagram.id,
    source: editedSource,
    expected_rev: 4,
  });
  expect(forbidden.isError).toBe(true);
  expect(forbidden.error?.code).toBe("forbidden");
  await ws.api(open, `/api/gardens/${garden.id}/settings`, {
    method: "PUT",
    body: { read_only: false },
  });

  const log = await callTool<ChangesView>(session, "changes_since", {});
  const applyOps = (log.result?.changes ?? []).filter(
    (change) => change.op === "diagrams.mermaid.apply",
  );
  expect(applyOps).toHaveLength(1);
  expect(applyOps[0]).toMatchObject({ actor: "Mermaid Agent", actor_kind: "agent" });
});

test("import_mermaid creates native and read-only Diagram Cards with persisted rendering source", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Import Agent" });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const flowSource = ["flowchart LR", "  a[Start] --> b{Ready?}", "  b -->|yes| c([Done])"].join(
    "\n",
  );
  const flow = await callImportMermaid(session, {
    board_id: map.id,
    source: flowSource,
    title: "Imported flow",
    x: 70,
    y: 65,
  });
  expect(flow.isError).toBe(false);
  expect(flow.result).toMatchObject({
    ok: true,
    rev: 1,
    summary: expect.stringContaining("Imported flowchart"),
  });
  expect(flow.result?.id).toBe(flow.result?.diagram.id);
  expect(flow.result?.diagram_id).toBe(flow.result?.diagram.id);
  expect(flow.result?.card_id).toBe(flow.result?.diagram.card_id);
  expect(flow.result?.diagram).toMatchObject({
    diagram_type: "flowchart",
    title: "Imported flow",
    read_only: false,
    rev: 1,
  });
  expect(flow.result?.diagram.graph.nodes.map((node) => node.id)).toEqual(["a", "b", "c"]);
  expect(flow.result?.diagram.graph.edges).toHaveLength(2);

  const architecture = await callImportMermaid(session, {
    board_id: map.id,
    source: [
      "architecture-beta",
      "  group api(cloud)[API]",
      "  service db(database)[Database] in api",
      "  service server(server)[Server] in api",
      "  db:L -- R:server",
    ].join("\n"),
    title: "Imported architecture",
  });
  expect(architecture.isError).toBe(false);
  expect(architecture.result?.diagram).toMatchObject({
    diagram_type: "architecture",
    read_only: false,
  });

  const freeform = await callImportMermaid(session, {
    board_id: map.id,
    source: '%% freeform\nflowchart TB\n  x["A"] --> y["B"]',
    title: "Imported freeform",
  });
  expect(freeform.isError).toBe(false);
  expect(freeform.result?.diagram).toMatchObject({
    diagram_type: "freeform",
    read_only: false,
  });

  const readOnlySources = [
    {
      type: "sequence",
      title: "Sequence import",
      source: "sequenceDiagram\n  Alice->>Bob: Hello",
    },
    {
      type: "er",
      title: "ER import",
      source: "erDiagram\n  CUSTOMER ||--o{ ORDER : places",
    },
    {
      type: "bpmn",
      title: "BPMN import",
      source: "%% bpmn\nflowchart LR\n  start((Start)) --> approve[Approve]",
    },
    {
      type: "class",
      title: "Class import",
      source: "classDiagram\n  class Animal\n  Animal : +name",
    },
  ];
  const readOnlyIds: Array<{ id: string; type: string; source: string }> = [];
  for (const item of readOnlySources) {
    const imported = await callImportMermaid(session, {
      board_id: map.id,
      source: item.source,
      title: item.title,
    });
    expect(imported.isError).toBe(false);
    expect(imported.result?.diagram).toMatchObject({
      diagram_type: item.type,
      title: item.title,
      read_only: true,
      rev: 1,
      graph: { nodes: [], edges: [] },
      mermaid: item.source,
      source_text: item.source,
      source_hash: expect.any(String),
    });
    expect(imported.result?.card_id).toBe(imported.result?.diagram.card_id);
    readOnlyIds.push({
      id: imported.result?.diagram_id ?? "",
      type: item.type,
      source: item.source,
    });
    const nativeEdit = await callAddDiagramNodes(session, {
      diagram_id: imported.result?.diagram_id ?? "",
      nodes: [{ label: "Nope" }],
      expected_rev: 1,
    });
    expect(nativeEdit.isError).toBe(true);
    expect(nativeEdit.error?.code).toBe("invalid");
    const applyToReadOnly = await callApplyMermaid(session, {
      diagram_id: imported.result?.diagram_id ?? "",
      source: flowSource,
      expected_rev: 1,
    });
    expect(applyToReadOnly.isError).toBe(true);
    expect(applyToReadOnly.error?.code).toBe("invalid");
  }

  // Structured errors for invalid source and missing Board.
  const invalid = await callImportMermaid(session, {
    board_id: map.id,
    source: "not a diagram",
    title: "Bad",
  });
  expect(invalid.isError).toBe(true);
  expect(invalid.error?.code).toBe("invalid");
  const invalidSequence = await callImportMermaid(session, {
    board_id: map.id,
    source: "sequenceDiagram",
  });
  expect(invalidSequence.isError).toBe(true);
  expect(invalidSequence.error?.code).toBe("invalid");
  const missingBoard = await callImportMermaid(session, {
    board_id: "missing-board",
    source: flowSource,
  });
  expect(missingBoard.isError).toBe(true);
  expect(missingBoard.error?.code).toBe("not_found");

  // Read-only Garden switch blocks imports with forbidden.
  const open = await ws.open("alpha");
  const readOnly = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${garden.id}/settings`,
    { method: "PUT", body: { read_only: true } },
  );
  expect(readOnly.status).toBe(200);
  const forbidden = await callImportMermaid(session, {
    board_id: map.id,
    source: flowSource,
    title: "Blocked",
  });
  expect(forbidden.isError).toBe(true);
  expect(forbidden.error?.code).toBe("forbidden");
  await ws.api(open, `/api/gardens/${garden.id}/settings`, {
    method: "PUT",
    body: { read_only: false },
  });

  // Reconnect a fresh MCP session: imported source and read-only markers persist.
  await session.close();
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Import Agent 2" });
  for (const item of readOnlyIds) {
    const persisted = await callGetDiagram(session, { diagram_id: item.id });
    expect(persisted.isError).toBe(false);
    expect(persisted.result).toMatchObject({
      diagram_type: item.type,
      read_only: true,
      mermaid: item.source,
      source_text: item.source,
      graph: { nodes: [], edges: [] },
      rev: 1,
    });
  }
  const persistedNative = await callGetDiagram(session, {
    diagram_id: flow.result?.diagram_id ?? "",
  });
  expect(persistedNative.result).toMatchObject({
    diagram_type: "flowchart",
    read_only: false,
    title: "Imported flow",
  });
  expect(persistedNative.result?.graph.nodes.map((node) => node.id)).toEqual(["a", "b", "c"]);
});
