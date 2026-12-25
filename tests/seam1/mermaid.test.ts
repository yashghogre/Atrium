import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

interface DiagramNodeDto {
  id: string;
  kind: string;
  shape?: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  parentId?: string;
  style?: Record<string, unknown>;
}

interface DiagramEdgeDto {
  id: string;
  from: string;
  to: string;
  label: string;
  style: string;
  arrow: string;
  routing: string;
  override?: Record<string, unknown>;
}

interface DiagramDto {
  id: string;
  card_id: string;
  board_id: string;
  diagram_type: string;
  title: string;
  rev: number;
  read_only: boolean;
  graph: { nodes: DiagramNodeDto[]; edges: DiagramEdgeDto[] };
  mermaid: string;
  source_text: string;
  source_lang: string;
  source_hash: string;
  theme: Record<string, unknown>;
  layout: { mode: string };
}

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  body: { text?: string; diagram_type?: string };
}

interface ErrorBody {
  error: { code: string; message: string };
}

setDefaultTimeout(25_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

async function mapBoardId(open: OpenResult): Promise<string> {
  const listed = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = listed.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map.id;
}

async function getDiagram(open: OpenResult, diagramId: string): Promise<DiagramDto> {
  const response = await ws.api<{ diagram: DiagramDto } & ErrorBody>(
    open,
    `/api/diagrams/${diagramId}`,
  );
  expect(response.status).toBe(200);
  return response.body.diagram;
}

async function importMermaid(
  open: OpenResult,
  boardId: string,
  body: Record<string, unknown>,
): Promise<{ diagram: DiagramDto; card: CardDto }> {
  const response = await ws.api<{ diagram: DiagramDto; card: CardDto } & ErrorBody>(
    open,
    `/api/boards/${boardId}/diagrams/import`,
    { method: "POST", body },
  );
  expect(response.status).toBe(201);
  return response.body;
}

test("apply Mermaid diffs by stable IDs, keeps untouched positions and styles, and undoes in one step", async () => {
  ws.initGarden("alpha");
  let open = await ws.open("alpha");
  const boardId = await mapBoardId(open);

  const created = await ws.api<{ diagram: DiagramDto }>(open, `/api/boards/${boardId}/diagrams`, {
    method: "POST",
    body: { diagram_type: "flowchart", title: "Mermaid flow" },
  });
  expect(created.status).toBe(201);
  const diagramId = created.body.diagram.id;

  const added = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "POST",
    body: {
      nodes: [
        { id: "n1", shape: "box", label: "API", x: 120, y: 80 },
        { id: "n2", shape: "diamond", label: "Auth?", x: 360, y: 80 },
        { id: "n3", shape: "pill", label: "Start", x: 120, y: 220 },
      ],
      expected_rev: 1,
    },
  });
  expect(added.status).toBe(201);
  const styled = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "PATCH",
    body: { nodes: [{ id: "n1", patch: { style: { fill: "teal" } } }], expected_rev: 2 },
  });
  expect(styled.status).toBe(200);
  const connected = await ws.api<{ diagram: DiagramDto }>(
    open,
    `/api/diagrams/${diagramId}/edges`,
    {
      method: "POST",
      body: {
        edges: [
          {
            id: "e1",
            from: "n1",
            to: "n2",
            label: "checks",
            style: "dashed",
            arrow: "both",
            routing: "arc",
            override: { color: "teal", width: 3 },
          },
        ],
        expected_rev: 3,
      },
    },
  );
  expect(connected.status).toBe(201);
  const before = await getDiagram(open, diagramId);
  expect(before.rev).toBe(4);
  expect(before.read_only).toBe(false);
  expect(before.graph.nodes.map((node) => node.id)).toEqual(["n1", "n2", "n3"]);
  expect(before.mermaid).toContain("style n1 fill:#2dd4bf");

  const editedSource = [
    "flowchart TB",
    '  n1["Gateway"]',
    '  n2{"Auth?"}',
    '  n4["Audit log"]',
    '  n1 e1@<-.->|"checks"| n4',
    '  n2 e2@-->|"calls"| n4',
    "  style n1 fill:#2dd4bf",
    "  linkStyle 0 stroke:#2dd4bf,stroke-width:3px",
  ].join("\n");

  const applied = await ws.api<
    {
      diagram: DiagramDto;
      changed: boolean;
      rev: number;
      change_rev: number;
      summary: string;
    } & ErrorBody
  >(open, `/api/diagrams/${diagramId}/mermaid`, {
    method: "POST",
    body: { source: editedSource, expected_rev: 4 },
  });
  expect(applied.status).toBe(200);
  expect(applied.body).toMatchObject({ changed: true, rev: 5 });
  expect(typeof applied.body.change_rev).toBe("number");
  expect(applied.body.summary).toContain("added 1 node");

  const after = await getDiagram(open, diagramId);
  expect(after.rev).toBe(5);
  expect(after.graph.nodes.map((node) => node.id)).toEqual(["n1", "n2", "n4"]);
  const n1 = after.graph.nodes.find((node) => node.id === "n1");
  const n2 = after.graph.nodes.find((node) => node.id === "n2");
  const n4 = after.graph.nodes.find((node) => node.id === "n4");
  if (!n1 || !n2 || !n4) throw new Error("Expected merged nodes");
  expect(n1).toMatchObject({
    label: "Gateway",
    shape: "box",
    x: 120,
    y: 80,
    style: { fill: "teal" },
  });
  expect(n2).toMatchObject({ label: "Auth?", shape: "diamond", x: 360, y: 80 });
  expect(n4).toMatchObject({ label: "Audit log", shape: "box" });
  expect(n4.y).toBeGreaterThan(200);
  expect(n4.x).toBeGreaterThanOrEqual(40);
  expect(after.graph.edges).toHaveLength(2);
  expect(after.graph.edges[0]).toMatchObject({
    id: "e1",
    from: "n1",
    to: "n4",
    label: "checks",
    style: "dashed",
    arrow: "both",
    routing: "arc",
    override: { color: "teal", width: 3 },
  });
  expect(after.graph.edges[1]).toMatchObject({
    id: "e2",
    from: "n2",
    to: "n4",
    label: "calls",
    style: "solid",
    arrow: "forward",
    routing: "elbow",
  });
  expect(after.mermaid).toContain('n1["Gateway"]');
  expect(after.mermaid).toContain('n4["Audit log"]');
  expect(after.mermaid).not.toContain("n3");
  expect(after.source_text).toBe(after.mermaid);
  expect(after.source_hash.length).toBe(64);
  expect(after.layout).toEqual({ mode: "manual" });

  // Invalid or stale input leaves the diagram byte-for-byte unchanged.
  const broken = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/mermaid`, {
    method: "POST",
    body: { source: 'flowchart TB\n  n1["unterminated]\n', expected_rev: 5 },
  });
  expect(broken.status).toBe(400);
  expect(broken.body.error.code).toBe("invalid");
  expect(broken.body.error.message).toContain("Line");
  const badIcon = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/mermaid`, {
    method: "POST",
    body: {
      source: 'flowchart TB\n  n1@{ icon: "not an icon", label: "Bad" }',
      expected_rev: 5,
    },
  });
  expect(badIcon.status).toBe(400);
  expect(badIcon.body.error.code).toBe("invalid");
  expect((await getDiagram(open, diagramId)).graph).toEqual(after.graph);
  expect((await getDiagram(open, diagramId)).rev).toBe(5);

  const stale = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/mermaid`, {
    method: "POST",
    body: { source: editedSource, expected_rev: 4 },
  });
  expect(stale.status).toBe(409);
  expect(stale.body.error.code).toBe("stale_rev");

  // Restart the daemon: the applied graph, source and revision persist.
  await ws.stopDaemon();
  open = await ws.open("alpha");
  const reloaded = await getDiagram(open, diagramId);
  expect(reloaded.rev).toBe(5);
  expect(reloaded.graph).toEqual(after.graph);
  expect(reloaded.mermaid).toBe(after.mermaid);

  // One Cmd+Z (person undo) restores the whole prior graph and source in a single step.
  const undone = await ws.api<{ ok: boolean; reverted_rev: number }>(
    open,
    `/api/gardens/${open.gardenId}/undo`,
    { method: "POST" },
  );
  expect(undone.status).toBe(200);
  expect(undone.body.ok).toBe(true);
  const afterUndo = await getDiagram(open, diagramId);
  expect(afterUndo.graph).toEqual(before.graph);
  expect(afterUndo.mermaid).toBe(before.mermaid);
  expect(afterUndo.theme).toEqual(before.theme);
  expect(afterUndo.rev).toBe(6);
});

test("imports native flowchart, architecture and freeform Mermaid as editable diagrams", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);

  const flowchartSource = [
    "flowchart LR",
    "  a[Start] --> b{Ready?}",
    "  b -->|yes| c([Done])",
    "  style a fill:#2dd4bf",
    "  classDef pastel fill:#fce7f3,stroke:#db2777,color:#500724",
    "  class a,b,c pastel",
  ].join("\n");
  const flow = await importMermaid(open, boardId, {
    source: flowchartSource,
    title: "Imported flow",
    x: 80,
    y: 90,
  });
  expect(flow.diagram).toMatchObject({
    diagram_type: "flowchart",
    title: "Imported flow",
    read_only: false,
    rev: 1,
    theme: { preset: "pastel" },
  });
  expect(flow.card).toMatchObject({
    kind: "diagram",
    x: 80,
    y: 90,
    body: { text: "Imported flow", diagram_type: "flowchart" },
  });
  expect(flow.diagram.graph.nodes.map((node) => node.id)).toEqual(["a", "b", "c"]);
  expect(flow.diagram.graph.nodes.map((node) => node.shape)).toEqual(["box", "diamond", "pill"]);
  expect(flow.diagram.graph.nodes[0]?.style).toEqual({ fill: "#2dd4bf" });
  expect(flow.diagram.graph.edges.map((edge) => edge.id)).toEqual(["e1", "e2"]);
  expect(flow.diagram.graph.edges[1]).toMatchObject({ from: "b", to: "c", label: "yes" });
  const flowNode = flow.diagram.graph.nodes[0];
  const flowTarget = flow.diagram.graph.nodes[1];
  if (!flowNode || !flowTarget) throw new Error("Expected imported nodes");
  expect(flowNode.x === flowTarget.x && flowNode.y === flowTarget.y).toBe(false);
  expect(flow.diagram.mermaid).toContain("flowchart TB");
  expect(flow.diagram.source_text).toBe(flow.diagram.mermaid);

  const architectureSource = [
    "architecture-beta",
    "  group api(cloud)[API]",
    "  service db(database)[Database] in api",
    "  service server(server)[Server] in api",
    "  db:L -- R:server",
  ].join("\n");
  const arch = await importMermaid(open, boardId, {
    source: architectureSource,
    title: "Imported architecture",
  });
  expect(arch.diagram).toMatchObject({ diagram_type: "architecture", read_only: false });
  expect(arch.diagram.graph.nodes.find((node) => node.id === "api")).toMatchObject({
    kind: "group",
    label: "API",
  });
  expect(arch.diagram.graph.nodes.find((node) => node.id === "db")).toMatchObject({
    kind: "shape",
    label: "Database",
    parentId: "api",
  });
  expect(arch.diagram.graph.edges[0]).toMatchObject({ from: "db", to: "server" });

  const freeform = await importMermaid(open, boardId, {
    source: '%% freeform\nflowchart TB\n  x["A"] --> y["B"]',
    title: "Freeform import",
  });
  expect(freeform.diagram).toMatchObject({ diagram_type: "freeform", read_only: false });
  expect(freeform.diagram.graph.nodes.map((node) => node.id)).toEqual(["x", "y"]);
  expect(freeform.diagram.graph.edges[0]).toMatchObject({ from: "x", to: "y" });
});

test("imports sequence, ER, BPMN and class Mermaid read-only, persists them and rejects native edits", async () => {
  ws.initGarden("alpha");
  let open = await ws.open("alpha");
  const boardId = await mapBoardId(open);

  const cases = [
    {
      type: "sequence",
      title: "Sequence import",
      source: "sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi",
    },
    {
      type: "er",
      title: "ER import",
      source: "erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE_ITEM : contains",
    },
    {
      type: "bpmn",
      title: "BPMN import",
      source:
        "%% bpmn\nflowchart LR\n  start((Start)) --> approve[Approve]\n  approve --> done((Done))",
    },
    {
      type: "class",
      title: "Class import",
      source: "classDiagram\n  class Animal\n  Animal : +name\n  Animal <|-- Duck",
    },
  ];
  const imported: Array<{ id: string; type: string; source: string }> = [];
  for (const item of cases) {
    const result = await importMermaid(open, boardId, { source: item.source, title: item.title });
    expect(result.diagram).toMatchObject({
      diagram_type: item.type,
      title: item.title,
      read_only: true,
      rev: 1,
      graph: { nodes: [], edges: [] },
    });
    expect(result.diagram.mermaid).toBe(item.source);
    expect(result.diagram.source_text).toBe(item.source);
    expect(result.diagram.source_hash.length).toBe(64);
    expect(result.card.body.diagram_type).toBe(item.type);
    imported.push({ id: result.diagram.id, type: item.type, source: item.source });
  }

  // Read-only types reject native graph edits with a structured invalid error.
  const first = imported[0];
  if (!first) throw new Error("Expected sequence import");
  const nativeEdit = await ws.api<ErrorBody>(open, `/api/diagrams/${first.id}/nodes`, {
    method: "POST",
    body: { nodes: [{ label: "Nope" }] },
  });
  expect(nativeEdit.status).toBe(400);
  expect(nativeEdit.body.error.code).toBe("invalid");
  const applyToReadOnly = await ws.api<ErrorBody>(open, `/api/diagrams/${first.id}/mermaid`, {
    method: "POST",
    body: { source: "flowchart TB\n  a --> b" },
  });
  expect(applyToReadOnly.status).toBe(400);
  expect(applyToReadOnly.body.error.code).toBe("invalid");
  const layout = await ws.api<ErrorBody>(open, `/api/diagrams/${first.id}/layout`, {
    method: "POST",
    body: {},
  });
  expect(layout.status).toBe(400);
  expect(layout.body.error.code).toBe("invalid");

  // Invalid imports are structured errors and create nothing.
  const beforeCards = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}`);
  for (const badSource of [
    "",
    "   ",
    "not a diagram",
    "sequenceDiagram",
    "%% bpmn\nflowchart TB",
  ]) {
    const bad = await ws.api<ErrorBody>(open, `/api/boards/${boardId}/diagrams/import`, {
      method: "POST",
      body: { source: badSource, title: "Bad" },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid");
  }
  const missingBoard = await ws.api<ErrorBody>(open, "/api/boards/missing-board/diagrams/import", {
    method: "POST",
    body: { source: "flowchart TB\n  a --> b" },
  });
  expect(missingBoard.status).toBe(404);
  expect(missingBoard.body.error.code).toBe("not_found");
  const afterCards = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}`);
  expect(afterCards.body.cards.length).toBe(beforeCards.body.cards.length);

  // Read-only Garden guard blocks import and apply with forbidden and changes nothing.
  const readOnly = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${open.gardenId}/settings`,
    { method: "PUT", body: { read_only: true } },
  );
  expect(readOnly.status).toBe(200);
  const blockedImport = await ws.api<ErrorBody>(open, `/api/boards/${boardId}/diagrams/import`, {
    method: "POST",
    body: { source: "flowchart TB\n  blocked --> card", title: "Blocked" },
  });
  expect(blockedImport.status).toBe(403);
  expect(blockedImport.body.error.code).toBe("forbidden");
  const blockedApply = await ws.api<ErrorBody>(open, `/api/diagrams/${first.id}/mermaid`, {
    method: "POST",
    body: { source: first.source },
  });
  expect(blockedApply.status).toBe(403);
  expect(blockedApply.body.error.code).toBe("forbidden");
  await ws.api(open, `/api/gardens/${open.gardenId}/settings`, {
    method: "PUT",
    body: { read_only: false },
  });

  // Restart: every imported source, type and rendered-state revision persists.
  await ws.stopDaemon();
  open = await ws.open("alpha");
  for (const item of imported) {
    const reloaded = await getDiagram(open, item.id);
    expect(reloaded).toMatchObject({
      diagram_type: item.type,
      read_only: true,
      mermaid: item.source,
      source_text: item.source,
      graph: { nodes: [], edges: [] },
      rev: 1,
    });
  }
});

test("Mermaid import and apply preserve nested subgraph membership and pipe/quote/newline labels", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);

  const nestedSource = [
    "flowchart TB",
    '  subgraph outer["Outer Group"]',
    '    subgraph inner["Inner Group"]',
    '      a["API"]',
    "      a --> b",
    "    end",
    '    c["Cache"]',
    "  end",
    '  d["Outside"]',
    '  b -->|"a|b"| d',
    '  c -->|"checks"| d',
  ].join("\n");
  const imported = await importMermaid(open, boardId, {
    source: nestedSource,
    title: "Nested groups",
  });
  const diagram = imported.diagram;
  const byId = new Map(diagram.graph.nodes.map((node) => [node.id, node]));
  expect(byId.get("outer")).toMatchObject({ kind: "group", label: "Outer Group" });
  expect(byId.get("outer")?.parentId).toBeUndefined();
  expect(byId.get("inner")).toMatchObject({
    kind: "group",
    label: "Inner Group",
    parentId: "outer",
  });
  expect(byId.get("a")?.parentId).toBe("inner");
  expect(byId.get("b")?.parentId).toBe("inner");
  expect(byId.get("c")?.parentId).toBe("outer");
  expect(byId.get("d")?.parentId).toBeUndefined();
  expect(diagram.graph.edges.find((edge) => edge.label === "a|b")).toBeDefined();

  // Generated Mermaid of nested groups can be applied without losing membership.
  const roundTrip = await ws.api<{ diagram: DiagramDto; changed: boolean } & ErrorBody>(
    open,
    `/api/diagrams/${diagram.id}/mermaid`,
    {
      method: "POST",
      body: { source: diagram.mermaid, expected_rev: diagram.rev },
    },
  );
  expect(roundTrip.status).toBe(200);
  expect(roundTrip.body.changed).toBe(false);
  const afterRoundTrip = await getDiagram(open, diagram.id);
  expect(afterRoundTrip.graph.nodes.find((node) => node.id === "a")?.parentId).toBe("inner");
  expect(afterRoundTrip.graph.nodes.find((node) => node.id === "inner")?.parentId).toBe("outer");
  expect(afterRoundTrip.mermaid).toContain("subgraph outer");
  expect(afterRoundTrip.mermaid).toContain('subgraph inner["Inner Group"]');

  // Labels containing |, quotes and newlines escape and parse back stably.
  const second = await ws.api<{ diagram: DiagramDto } & ErrorBody>(
    open,
    `/api/boards/${boardId}/diagrams`,
    { method: "POST", body: { diagram_type: "flowchart", title: "Labels" } },
  );
  expect(second.status).toBe(201);
  const labelsId = second.body.diagram.id;
  const added = await ws.api<{ diagram: DiagramDto } & ErrorBody>(
    open,
    `/api/diagrams/${labelsId}/nodes`,
    {
      method: "POST",
      body: {
        nodes: [
          { id: "n1", label: 'line1\nline2 "quoted" a|b' },
          { id: "n2", label: "Target" },
        ],
        expected_rev: 1,
      },
    },
  );
  expect(added.status).toBe(201);
  const connected = await ws.api<{ diagram: DiagramDto } & ErrorBody>(
    open,
    `/api/diagrams/${labelsId}/edges`,
    {
      method: "POST",
      body: {
        edges: [
          {
            id: "e1",
            from: "n1",
            to: "n2",
            label: 'edge|label "quoted"\nnext line',
          },
        ],
        expected_rev: 2,
      },
    },
  );
  expect(connected.status).toBe(201);
  const withLabels = await getDiagram(open, labelsId);
  expect(withLabels.mermaid).toContain("#124;");
  expect(withLabels.mermaid).toContain("#quot;");
  const applied = await ws.api<{ diagram: DiagramDto; changed: boolean } & ErrorBody>(
    open,
    `/api/diagrams/${labelsId}/mermaid`,
    {
      method: "POST",
      body: { source: withLabels.mermaid, expected_rev: withLabels.rev },
    },
  );
  expect(applied.status).toBe(200);
  const labelNode = applied.body.diagram.graph.nodes.find((node) => node.id === "n1");
  const labelEdge = applied.body.diagram.graph.edges.find((edge) => edge.id === "e1");
  expect(labelNode?.label).toBe('line1 line2 "quoted" a|b');
  expect(labelEdge?.label).toBe('edge|label "quoted" next line');
  const secondApply = await ws.api<{ diagram: DiagramDto; changed: boolean } & ErrorBody>(
    open,
    `/api/diagrams/${labelsId}/mermaid`,
    {
      method: "POST",
      body: { source: applied.body.diagram.mermaid, expected_rev: applied.body.diagram.rev },
    },
  );
  expect(secondApply.status).toBe(200);
  expect(secondApply.body.changed).toBe(false);
});
