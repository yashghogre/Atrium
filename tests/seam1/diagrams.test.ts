import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

interface DiagramNodeDto {
  id: string;
  kind: string;
  shape: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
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
}

interface DiagramDto {
  id: string;
  card_id: string;
  board_id: string;
  diagram_type: string;
  title: string;
  rev: number;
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
  rev: number;
}

interface ErrorBody {
  error: { code: string; message: string };
}

interface ChangeRow {
  rev: number;
  actor: string;
  actor_kind: string;
  op: string;
  board_id: string | null;
  node_id: string | null;
  patch: { summary?: string; items: Array<{ type: string; id: string }> };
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

async function createDiagram(
  open: OpenResult,
  boardId: string,
  body: Record<string, unknown> = {},
): Promise<{ diagram: DiagramDto; card: CardDto; change_rev: number }> {
  const response = await ws.api<{ diagram: DiagramDto; card: CardDto; change_rev: number }>(
    open,
    `/api/boards/${boardId}/diagrams`,
    {
      method: "POST",
      body: { diagram_type: "flowchart", title: "System flow", ...body },
    },
  );
  expect(response.status).toBe(201);
  return response.body;
}

async function getDiagram(open: OpenResult, diagramId: string): Promise<DiagramDto> {
  const response = await ws.api<{ diagram: DiagramDto } & ErrorBody>(
    open,
    `/api/diagrams/${diagramId}`,
  );
  expect(response.status).toBe(200);
  return response.body.diagram;
}

function agentHeaders(label = "Diagram Agent"): Record<string, string> {
  return {
    "x-atrium-actor-kind": "agent",
    "x-atrium-actor": encodeURIComponent(label),
  };
}

test("creates, edits, generates Mermaid and persists a native diagram across restart", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);

  const created = await createDiagram(open, boardId, {
    diagram_type: "flowchart",
    title: "Checkout flow",
    x: 120,
    y: 90,
  });
  expect(created.card).toMatchObject({
    board_id: boardId,
    kind: "diagram",
    x: 120,
    y: 90,
    w: 640,
    h: 420,
    rev: 1,
    body: { text: "Checkout flow", diagram_type: "flowchart" },
  });
  expect(created.diagram).toMatchObject({
    card_id: created.card.id,
    board_id: boardId,
    diagram_type: "flowchart",
    title: "Checkout flow",
    rev: 1,
    graph: { nodes: [], edges: [] },
    mermaid: "flowchart TB",
    source_text: "flowchart TB",
    source_lang: "mermaid",
    layout: { mode: "manual" },
    theme: {},
  });
  expect(created.diagram.source_hash.length).toBeGreaterThan(10);

  for (const diagramType of ["architecture", "freeform"]) {
    const other = await createDiagram(open, boardId, {
      diagram_type: diagramType,
      title: `A ${diagramType} diagram`,
    });
    expect(other.diagram.diagram_type).toBe(diagramType);
  }
  const unsupported = await ws.api<ErrorBody>(open, `/api/boards/${boardId}/diagrams`, {
    method: "POST",
    body: { diagram_type: "sequence", title: "Nope" },
  });
  expect(unsupported.status).toBe(400);
  expect(unsupported.body.error.code).toBe("invalid");
  const missingBoard = await ws.api<ErrorBody>(open, "/api/boards/missing/diagrams", {
    method: "POST",
    body: { diagram_type: "flowchart" },
  });
  expect(missingBoard.status).toBe(404);
  expect(missingBoard.body.error.code).toBe("not_found");

  const added = await ws.api<{ diagram: DiagramDto; nodes: DiagramNodeDto[]; rev: number }>(
    open,
    `/api/diagrams/${created.diagram.id}/nodes`,
    {
      method: "POST",
      body: {
        expected_rev: 1,
        nodes: [
          { shape: "box", label: "API" },
          { shape: "diamond", label: "Auth?" },
          { shape: "pill", label: "Start" },
        ],
      },
    },
  );
  expect(added.status).toBe(201);
  expect(added.body.nodes.map((node) => node.id)).toEqual(["n1", "n2", "n3"]);
  expect(added.body.nodes.map((node) => node.shape)).toEqual(["box", "diamond", "pill"]);
  expect(added.body.nodes[0]).toMatchObject({ kind: "shape", label: "API", w: 140, h: 52 });
  expect(added.body.rev).toBe(2);
  // Auto-placed nodes stack without overlapping.
  expect(added.body.nodes[1]?.y).toBeGreaterThan((added.body.nodes[0]?.y ?? 0) + 52);
  expect(added.body.nodes[2]?.y).toBeGreaterThan((added.body.nodes[1]?.y ?? 0) + 84);

  const connected = await ws.api<{
    diagram: DiagramDto;
    edges: DiagramEdgeDto[];
    rev: number;
  }>(open, `/api/diagrams/${created.diagram.id}/edges`, {
    method: "POST",
    body: {
      expected_rev: 2,
      edges: [
        { from: "n1", to: "n2", label: "checks", style: "dashed", arrow: "both", routing: "arc" },
        { from: "n2", to: "n3", style: "solid", arrow: "back", routing: "straight" },
      ],
    },
  });
  expect(connected.status).toBe(201);
  expect(connected.body.edges).toEqual([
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
      arrow: "back",
      routing: "straight",
    },
  ]);
  expect(connected.body.rev).toBe(3);

  const expectedMermaid = [
    "flowchart TB",
    '  n1["API"]',
    '  n2{"Auth?"}',
    '  n3(["Start"])',
    '  n1 e1@<-.->|"checks"| n2',
    "  n2 e2@<-- n3",
  ].join("\n");
  expect(connected.body.diagram.mermaid).toBe(expectedMermaid);
  expect(connected.body.diagram.source_text).toBe(expectedMermaid);
  const hashBefore = connected.body.diagram.source_hash;
  expect(hashBefore.length).toBe(64);

  // Manual placement stays the default: moving and resizing a node keeps edges attached.
  const moved = await ws.api<{ diagram: DiagramDto; nodes: DiagramNodeDto[] }>(
    open,
    `/api/diagrams/${created.diagram.id}/nodes`,
    {
      method: "PATCH",
      body: {
        expected_rev: 3,
        nodes: [
          {
            id: "n1",
            patch: { x: 320, y: 140, w: 180, h: 64, label: "Gateway", style: { fill: "teal" } },
            expected_rev: 3,
          },
        ],
      },
    },
  );
  expect(moved.status).toBe(200);
  expect(moved.body.nodes[0]).toMatchObject({
    id: "n1",
    label: "Gateway",
    x: 320,
    y: 140,
    w: 180,
    h: 64,
    style: { fill: "teal" },
  });
  expect(moved.body.diagram.rev).toBe(4);
  expect(moved.body.diagram.graph.edges).toEqual(connected.body.edges);
  expect(moved.body.diagram.source_hash).not.toBe(hashBefore);
  expect(moved.body.diagram.mermaid).toContain('n1["Gateway"]');

  // Edge edits: label, style, arrow, routing persist and update the projection.
  const edgeEdit = await ws.api<{ diagram: DiagramDto; edges: DiagramEdgeDto[] }>(
    open,
    `/api/diagrams/${created.diagram.id}/edges`,
    {
      method: "PATCH",
      body: {
        expected_rev: 4,
        edges: [
          {
            id: "e2",
            patch: { label: "starts", style: "dashed", arrow: "forward", routing: "arc" },
            expected_rev: 4,
          },
        ],
      },
    },
  );
  expect(edgeEdit.status).toBe(200);
  expect(edgeEdit.body.edges[0]).toMatchObject({
    id: "e2",
    label: "starts",
    style: "dashed",
    arrow: "forward",
    routing: "arc",
  });
  expect(edgeEdit.body.diagram.mermaid).toContain('  n2 e2@-.->|"starts"| n3');

  const byCard = await getDiagram(open, created.card.id);
  expect(byCard.id).toBe(created.diagram.id);
  expect(byCard.rev).toBe(5);
  expect(byCard.graph.nodes.map((node) => node.label)).toEqual(["Gateway", "Auth?", "Start"]);
  expect(byCard.graph.edges.map((edge) => edge.id)).toEqual(["e1", "e2"]);

  // Card title edits flow through the generic Card route without losing the diagram type.
  const retitled = await ws.api<{ card: CardDto } & ErrorBody>(
    open,
    `/api/cards/${created.card.id}`,
    {
      method: "PATCH",
      body: { patch: { body: { text: "Renamed flow" } }, expected_rev: 1 },
    },
  );
  expect(retitled.status).toBe(200);
  expect(retitled.body.card.body).toMatchObject({
    text: "Renamed flow",
    diagram_type: "flowchart",
  });
  expect((await getDiagram(open, created.diagram.id)).title).toBe("Renamed flow");

  // Persist across a full daemon restart and stay attached to the Board detail.
  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await getDiagram(reopened, created.diagram.id);
  expect(persisted.rev).toBe(5);
  expect(persisted.graph.nodes).toHaveLength(3);
  expect(persisted.graph.nodes[0]).toMatchObject({ id: "n1", label: "Gateway", x: 320, y: 140 });
  expect(persisted.graph.edges).toHaveLength(2);
  expect(persisted.graph.edges[0]).toMatchObject({
    id: "e1",
    from: "n1",
    to: "n2",
    label: "checks",
    style: "dashed",
    arrow: "both",
    routing: "arc",
  });
  const board = await ws.api<{ cards: CardDto[] }>(reopened, `/api/boards/${boardId}`);
  const diagrams = board.body.cards.filter((card) => card.kind === "diagram");
  expect(diagrams).toHaveLength(3);
  const persistedCard = diagrams.find((card) => card.id === created.card.id);
  expect(persistedCard?.body).toMatchObject({
    text: "Renamed flow",
    diagram_type: "flowchart",
  });
});

test("rejects invalid diagram graphs, dangling endpoints and stale revisions with structured errors", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);
  const { diagram } = await createDiagram(open, boardId);
  const id = diagram.id;

  const added = await ws.api<{ nodes: DiagramNodeDto[] }>(open, `/api/diagrams/${id}/nodes`, {
    method: "POST",
    body: { nodes: [{ id: "api", shape: "box", label: "API" }], expected_rev: 1 },
  });
  expect(added.status).toBe(201);
  expect(added.body.nodes[0]?.id).toBe("api");

  const invalidAdds: Array<[string, unknown]> = [
    ["unsupported shape", { nodes: [{ shape: "hexagon", label: "DB" }] }],
    ["unsafe id", { nodes: [{ id: "1bad", label: "Bad" }] }],
    ["reserved id", { nodes: [{ id: "end", label: "End" }] }],
    ["duplicate id", { nodes: [{ id: "api", label: "Again" }] }],
    ["negative size", { nodes: [{ shape: "box", w: -5 }] }],
    ["mismatched shape and kind", { nodes: [{ shape: "box", kind: "pill" }] }],
    ["empty node list", { nodes: [] }],
  ];
  for (const [label, body] of invalidAdds) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/nodes`, {
      method: "POST",
      body,
    });
    expect(response.status, label).toBe(400);
    expect(response.body.error.code, label).toBe("invalid");
  }

  const staleAdd = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/nodes`, {
    method: "POST",
    body: { nodes: [{ label: "Late" }], expected_rev: 1 },
  });
  expect(staleAdd.status).toBe(409);
  expect(staleAdd.body.error.code).toBe("stale_rev");

  const badConnects: Array<[string, unknown, number, string]> = [
    ["unknown source", { edges: [{ from: "missing", to: "api" }] }, 404, "not_found"],
    ["unknown target", { edges: [{ from: "api", to: "missing" }] }, 404, "not_found"],
    ["self edge", { edges: [{ from: "api", to: "api" }] }, 400, "invalid"],
    ["bad style", { edges: [{ from: "api", to: "api", style: "dotted" }] }, 400, "invalid"],
    ["bad arrow", { edges: [{ from: "api", to: "api", arrow: "sideways" }] }, 400, "invalid"],
    ["bad routing", { edges: [{ from: "api", to: "api", routing: "zigzag" }] }, 400, "invalid"],
  ];
  for (const [label, body, status, code] of badConnects) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/edges`, {
      method: "POST",
      body: { expected_rev: 2, ...(body as Record<string, unknown>) },
    });
    expect(response.status, label).toBe(status);
    expect(response.body.error.code, label).toBe(code);
  }

  // A failed connect leaves the graph and revision untouched.
  expect((await getDiagram(open, id)).rev).toBe(2);
  expect((await getDiagram(open, id)).graph.edges).toEqual([]);

  const second = await ws.api<{ nodes: DiagramNodeDto[] }>(open, `/api/diagrams/${id}/nodes`, {
    method: "POST",
    body: { nodes: [{ id: "db", shape: "pill", label: "DB" }], expected_rev: 2 },
  });
  expect(second.status).toBe(201);
  const linked = await ws.api<{ edges: DiagramEdgeDto[] }>(open, `/api/diagrams/${id}/edges`, {
    method: "POST",
    body: {
      edges: [{ id: "reads", from: "api", to: "db", label: "reads", routing: "elbow" }],
      expected_rev: 3,
    },
  });
  expect(linked.status).toBe(201);

  const badUpdates: Array<[string, unknown, number, string]> = [
    ["unknown node", { nodes: [{ id: "ghost", patch: { label: "x" } }] }, 404, "not_found"],
    ["empty patch", { nodes: [{ id: "api", patch: {} }] }, 400, "invalid"],
    ["stale rev", { nodes: [{ id: "api", patch: { x: 1 } }], expected_rev: 3 }, 409, "stale_rev"],
    [
      "stale item rev",
      { nodes: [{ id: "api", patch: { x: 1 }, expected_rev: 3 }], expected_rev: 4 },
      409,
      "stale_rev",
    ],
    [
      "shape conflict",
      { nodes: [{ id: "api", patch: { kind: "box", shape: "pill" } }] },
      400,
      "invalid",
    ],
  ];
  for (const [label, body, status, code] of badUpdates) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/nodes`, {
      method: "PATCH",
      body: { expected_rev: 4, ...(body as Record<string, unknown>) },
    });
    expect(response.status, label).toBe(status);
    expect(response.body.error.code, label).toBe(code);
  }

  const badEdgeUpdate = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/edges`, {
    method: "PATCH",
    body: { edges: [{ id: "missing", patch: { label: "x" } }], expected_rev: 4 },
  });
  expect(badEdgeUpdate.status).toBe(404);
  expect(badEdgeUpdate.body.error.code).toBe("not_found");

  const missingDelete = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/elements`, {
    method: "DELETE",
    body: { ids: ["ghost"], dry_run: true, expected_rev: 4 },
  });
  expect(missingDelete.status).toBe(404);
  expect(missingDelete.body.error.code).toBe("not_found");
  const staleDelete = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/elements`, {
    method: "DELETE",
    body: { ids: ["api"], dry_run: true, expected_rev: 3 },
  });
  expect(staleDelete.status).toBe(409);
  expect(staleDelete.body.error.code).toBe("stale_rev");

  // Dry run reports the node plus its incident edge and issues a single-use token.
  const dryRun = await ws.api<{
    dry_run: boolean;
    operation: string;
    deleted: { nodes: string[]; edges: string[] };
    rev: number;
    confirmation_token: string;
    expires_at: string;
  }>(open, `/api/diagrams/${id}/elements`, {
    method: "DELETE",
    body: { ids: ["api"], dry_run: true, expected_rev: 4 },
  });
  expect(dryRun.status).toBe(200);
  expect(dryRun.body).toMatchObject({
    dry_run: true,
    operation: "delete_diagram_elements",
    deleted: { nodes: ["api"], edges: ["reads"] },
    rev: 4,
  });
  expect(typeof dryRun.body.confirmation_token).toBe("string");
  expect(Number.isNaN(Date.parse(dryRun.body.expires_at))).toBe(false);
  const afterDry = await getDiagram(open, id);
  expect(afterDry.rev).toBe(4);
  expect(afterDry.graph.nodes.map((node) => node.id)).toEqual(["api", "db"]);
  expect(afterDry.graph.edges.map((edge) => edge.id)).toEqual(["reads"]);

  const missingToken = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/elements`, {
    method: "DELETE",
    body: { ids: ["api"], expected_rev: 4 },
  });
  expect(missingToken.status).toBe(400);
  expect(missingToken.body.error.code).toBe("invalid");
  const unknownToken = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/elements`, {
    method: "DELETE",
    body: { ids: ["api"], expected_rev: 4, confirmation_token: "not-a-token" },
  });
  expect(unknownToken.status).toBe(400);
  expect(unknownToken.body.error.code).toBe("invalid");
  const wrongTarget = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/elements`, {
    method: "DELETE",
    body: {
      ids: ["db"],
      expected_rev: 4,
      confirmation_token: dryRun.body.confirmation_token,
    },
  });
  expect(wrongTarget.status).toBe(403);
  expect(wrongTarget.body.error.code).toBe("forbidden");
  expect((await getDiagram(open, id)).rev).toBe(4);

  const deletedNode = await ws.api<{
    dry_run: boolean;
    deleted: { nodes: string[]; edges: string[] };
    rev: number;
  }>(open, `/api/diagrams/${id}/elements`, {
    method: "DELETE",
    body: { ids: ["api"], expected_rev: 4, confirmation_token: dryRun.body.confirmation_token },
  });
  expect(deletedNode.status).toBe(200);
  expect(deletedNode.body).toMatchObject({
    dry_run: false,
    deleted: { nodes: ["api"], edges: ["reads"] },
    rev: 5,
  });
  const reusedToken = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/elements`, {
    method: "DELETE",
    body: { ids: ["api"], expected_rev: 4, confirmation_token: dryRun.body.confirmation_token },
  });
  expect(reusedToken.status).toBe(400);
  expect(reusedToken.body.error.code).toBe("invalid");
  expect(reusedToken.body.error.message).toContain("already used");
  const afterDelete = await getDiagram(open, id);
  expect(afterDelete.graph.nodes.map((node) => node.id)).toEqual(["db"]);
  expect(afterDelete.graph.edges).toEqual([]);
  expect(afterDelete.mermaid).toBe('flowchart TB\n  db(["DB"])');

  const missing = await ws.api<ErrorBody>(open, "/api/diagrams/not-a-diagram");
  expect(missing.status).toBe(404);
  expect(missing.body.error.code).toBe("not_found");
});

test("Tidy layout runs on all or selected nodes, is deterministic and undoable in one step", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);
  const { diagram, card } = await createDiagram(open, boardId, { title: "Tidy flow" });
  const id = diagram.id;

  const added = await ws.api<{ diagram: DiagramDto }>(open, `/api/diagrams/${id}/nodes`, {
    method: "POST",
    body: {
      expected_rev: 1,
      nodes: [
        { id: "a", shape: "box", label: "A", x: 400, y: 300, w: 140, h: 52 },
        { id: "b", shape: "diamond", label: "B", x: 410, y: 310, w: 150, h: 84 },
        { id: "c", shape: "pill", label: "C", x: 420, y: 320, w: 128, h: 46 },
      ],
    },
  });
  expect(added.status).toBe(201);
  await ws.api(open, `/api/diagrams/${id}/edges`, {
    method: "POST",
    body: {
      expected_rev: 2,
      edges: [
        { id: "e1", from: "a", to: "b" },
        { id: "e2", from: "b", to: "c" },
      ],
    },
  });
  const before = await getDiagram(open, id);
  const sourceBefore = before.source_text;
  const sizes = new Map(before.graph.nodes.map((node) => [node.id, { w: node.w, h: node.h }]));
  expect(before.rev).toBe(3);

  const invalidAlgorithm = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/layout`, {
    method: "POST",
    body: { algorithm: "elk", expected_rev: 3 },
  });
  expect(invalidAlgorithm.status).toBe(400);
  expect(invalidAlgorithm.body.error.code).toBe("invalid");
  const unknownScope = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/layout`, {
    method: "POST",
    body: { scope: { node_ids: ["ghost"] }, expected_rev: 3 },
  });
  expect(unknownScope.status).toBe(404);
  expect(unknownScope.body.error.code).toBe("not_found");
  const staleLayout = await ws.api<ErrorBody>(open, `/api/diagrams/${id}/layout`, {
    method: "POST",
    body: { expected_rev: 2 },
  });
  expect(staleLayout.status).toBe(409);
  expect(staleLayout.body.error.code).toBe("stale_rev");

  const tidy = await ws.api<{
    diagram: DiagramDto;
    positions: Array<{ id: string; x: number; y: number }>;
    rev: number;
    change_rev: number;
  }>(open, `/api/diagrams/${id}/layout`, {
    method: "POST",
    body: { algorithm: "dagre", direction: "TB", expected_rev: 3 },
  });
  expect(tidy.status).toBe(200);
  expect(tidy.body.rev).toBe(4);
  expect(tidy.body.positions.map((position) => position.id)).toEqual(["a", "b", "c"]);
  const freshNodes = tidy.body.diagram.graph.nodes;
  for (const node of freshNodes) {
    const originalSize = sizes.get(node.id);
    if (!originalSize) throw new Error(`Expected original size for ${node.id}`);
    expect({ w: node.w, h: node.h }).toEqual(originalSize);
  }
  // TB flow stacks ranks vertically with positive gaps and no overlap.
  const [nodeA, nodeB, nodeC] = freshNodes;
  if (!nodeA || !nodeB || !nodeC) throw new Error("Expected three nodes");
  expect(nodeB.y).toBeGreaterThan(nodeA.y + nodeA.h);
  expect(nodeC.y).toBeGreaterThan(nodeB.y + nodeB.h);
  expect(tidy.body.diagram.source_text).toBe(sourceBefore);
  expect(tidy.body.diagram.graph.edges).toHaveLength(2);

  // Running Tidy again with the same direction is deterministic.
  const tidyAgain = await ws.api<{
    positions: Array<{ id: string; x: number; y: number }>;
    rev: number;
  }>(open, `/api/diagrams/${id}/layout`, {
    method: "POST",
    body: { direction: "TB", expected_rev: 4 },
  });
  expect(tidyAgain.status).toBe(200);
  expect(tidyAgain.body.positions).toEqual(tidy.body.positions);

  const beforeSelection = await getDiagram(open, id);
  const untouchedC = beforeSelection.graph.nodes.find((node) => node.id === "c");
  const scoped = await ws.api<{
    diagram: DiagramDto;
    positions: Array<{ id: string; x: number; y: number }>;
  }>(open, `/api/diagrams/${id}/layout`, {
    method: "POST",
    body: {
      direction: "LR",
      scope: { node_ids: ["a", "b"] },
      expected_rev: 5,
    },
  });
  expect(scoped.status).toBe(200);
  expect(scoped.body.positions.map((position) => position.id)).toEqual(["a", "b"]);
  const scopedA = scoped.body.diagram.graph.nodes.find((node) => node.id === "a");
  const scopedB = scoped.body.diagram.graph.nodes.find((node) => node.id === "b");
  const stillC = scoped.body.diagram.graph.nodes.find((node) => node.id === "c");
  if (!scopedA || !scopedB) throw new Error("Expected scoped nodes");
  expect(scopedB.x).toBeGreaterThan(scopedA.x + scopedA.w);
  expect(stillC).toEqual(untouchedC);

  // One undo restores every node position from the selection layout.
  const undo = await ws.api<{ ok: boolean; reverted_rev: number; rev: number }>(
    open,
    `/api/gardens/${open.gardenId}/undo`,
    { method: "POST" },
  );
  expect(undo.status).toBe(200);
  expect(undo.body.ok).toBe(true);
  const afterUndo = await getDiagram(open, id);
  expect(afterUndo.graph.nodes).toEqual(beforeSelection.graph.nodes);
  expect(afterUndo.rev).toBe(7);

  const log = await ws.api<{ changes: ChangeRow[] }>(open, `/api/gardens/${open.gardenId}/changes`);
  const diagramOps = log.body.changes.map((change) => change.op);
  expect(diagramOps).toEqual([
    "diagrams.create",
    "diagrams.nodes.add",
    "diagrams.edges.connect",
    "diagrams.layout",
    "diagrams.layout",
    "diagrams.layout",
    "undo",
  ]);
  const layoutRows = log.body.changes.filter((change) => change.op === "diagrams.layout");
  for (const row of layoutRows) {
    expect(row.patch.items.map((item) => item.type)).toEqual(["diagram"]);
  }

  // Agent diagram edits land in the change log with the agent actor and can be reverted.
  const addedByAgent = await ws.api<{ change_rev: number; diagram: DiagramDto }>(
    open,
    `/api/diagrams/${id}/nodes`,
    {
      method: "POST",
      body: { nodes: [{ id: "d", label: "Agent node" }], expected_rev: afterUndo.rev },
      headers: agentHeaders("Mermaid Bot"),
    },
  );
  expect(addedByAgent.status).toBe(201);
  const changesWithAgent = await ws.api<{ changes: ChangeRow[] }>(
    open,
    `/api/gardens/${open.gardenId}/changes?since=${addedByAgent.body.change_rev - 1}`,
  );
  expect(changesWithAgent.body.changes[0]).toMatchObject({
    rev: addedByAgent.body.change_rev,
    actor: "Mermaid Bot",
    actor_kind: "agent",
    op: "diagrams.nodes.add",
  });
  const revertDryRun = await ws.api<{ confirmation_token: string }>(
    open,
    `/api/gardens/${open.gardenId}/changes/${addedByAgent.body.change_rev}/revert`,
    { method: "POST", body: { dry_run: true } },
  );
  expect(revertDryRun.status).toBe(200);
  const reverted = await ws.api<{ ok: boolean }>(
    open,
    `/api/gardens/${open.gardenId}/changes/${addedByAgent.body.change_rev}/revert`,
    {
      method: "POST",
      body: { confirmation_token: revertDryRun.body.confirmation_token },
    },
  );
  expect(reverted.status).toBe(200);
  const afterRevert = await getDiagram(open, id);
  expect(afterRevert.graph.nodes.map((node) => node.id)).toEqual(["a", "b", "c"]);

  // Deleting the Diagram Card through card mechanics cascades, and undo restores the graph.
  const deletedCard = await ws.api<{ ok: boolean }>(open, `/api/cards/${card.id}?expected_rev=1`, {
    method: "DELETE",
  });
  expect(deletedCard.status).toBe(200);
  expect((await ws.api<ErrorBody>(open, `/api/diagrams/${id}`)).status).toBe(404);
  const undoDelete = await ws.api<{ ok: boolean }>(open, `/api/gardens/${open.gardenId}/undo`, {
    method: "POST",
  });
  expect(undoDelete.status).toBe(200);
  const restored = await getDiagram(open, id);
  expect(restored.graph.nodes.map((node) => node.id)).toEqual(["a", "b", "c"]);
  expect(restored.graph.edges.map((edge) => edge.id)).toEqual(["e1", "e2"]);
});

test("diagram writes broadcast WebSocket change events for the Diagram Card", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);
  interface LiveEvent {
    type: string;
    op: string;
    node_id: string | null;
    change_rev: number | null;
    changed: { cards: string[]; edges: string[] };
  }
  const socket = new WebSocket(
    `ws://127.0.0.1:${open.port}/ws?token=${encodeURIComponent(open.token)}&client=test`,
  );
  const events: LiveEvent[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WebSocket hello timed out")), 3000);
    socket.addEventListener("message", (event) => {
      const data = JSON.parse(String(event.data)) as Partial<LiveEvent>;
      if (data.type === "hello") {
        clearTimeout(timer);
        resolve();
      } else if (data.type === "change") {
        events.push(data as LiveEvent);
      }
    });
    socket.addEventListener("error", () => reject(new Error("WebSocket connection failed")));
  });
  const waitFor = async (predicate: (event: LiveEvent) => boolean): Promise<LiveEvent> => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const found = events.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("Timed out waiting for a diagram WebSocket event");
  };
  try {
    const created = await createDiagram(open, boardId);
    const createEvent = await waitFor(
      (event) => event.op === "diagrams.create" && event.changed.cards.includes(created.card.id),
    );
    expect(createEvent).toMatchObject({
      change_rev: created.change_rev,
      node_id: created.card.id,
    });
    const added = await ws.api<{ change_rev: number }>(
      open,
      `/api/diagrams/${created.diagram.id}/nodes`,
      {
        method: "POST",
        body: { nodes: [{ label: "A" }, { label: "B" }], expected_rev: 1 },
      },
    );
    const addEvent = await waitFor(
      (event) => event.op === "diagrams.nodes.add" && event.changed.cards.includes(created.card.id),
    );
    expect(addEvent.change_rev).toBe(added.body.change_rev);
    const layout = await ws.api<{ change_rev: number }>(
      open,
      `/api/diagrams/${created.diagram.id}/layout`,
      { method: "POST", body: { expected_rev: 2 } },
    );
    const layoutEvent = await waitFor(
      (event) => event.op === "diagrams.layout" && event.changed.cards.includes(created.card.id),
    );
    expect(layoutEvent.change_rev).toBe(layout.body.change_rev);
  } finally {
    socket.close();
  }
});

test("diagram element deletes require an actor-bound confirmation token that expires", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha", { extraEnv: { ATRIUM_CONFIRM_TTL_MS: "150" } });
  const boardId = await mapBoardId(open);
  const { diagram } = await createDiagram(open, boardId, { title: "Confirm flow" });
  const added = await ws.api<{ rev: number }>(open, `/api/diagrams/${diagram.id}/nodes`, {
    method: "POST",
    body: {
      nodes: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      expected_rev: 1,
    },
  });
  expect(added.status).toBe(201);
  const endpoint = `/api/diagrams/${diagram.id}/elements`;
  const dry = await ws.api<{ confirmation_token: string }>(open, endpoint, {
    method: "DELETE",
    body: { ids: ["a"], dry_run: true, expected_rev: 2 },
    headers: agentHeaders("Diagram Deletor"),
  });
  expect(dry.status).toBe(200);

  const missingToken = await ws.api<ErrorBody>(open, endpoint, {
    method: "DELETE",
    body: { ids: ["a"], expected_rev: 2 },
    headers: agentHeaders("Diagram Deletor"),
  });
  expect(missingToken.status).toBe(400);
  expect(missingToken.body.error.code).toBe("invalid");

  const wrongActor = await ws.api<ErrorBody>(open, endpoint, {
    method: "DELETE",
    body: { ids: ["a"], expected_rev: 2, confirmation_token: dry.body.confirmation_token },
    headers: agentHeaders("Other Agent"),
  });
  expect(wrongActor.status).toBe(403);
  expect(wrongActor.body.error.code).toBe("forbidden");
  expect((await getDiagram(open, diagram.id)).rev).toBe(2);

  await Bun.sleep(220);
  const expired = await ws.api<ErrorBody>(open, endpoint, {
    method: "DELETE",
    body: { ids: ["a"], expected_rev: 2, confirmation_token: dry.body.confirmation_token },
    headers: agentHeaders("Diagram Deletor"),
  });
  expect(expired.status).toBe(400);
  expect(expired.body.error.code).toBe("invalid");
  expect(expired.body.error.message).toContain("expired");
  expect((await getDiagram(open, diagram.id)).rev).toBe(2);

  const fresh = await ws.api<{ confirmation_token: string }>(open, endpoint, {
    method: "DELETE",
    body: { ids: ["a"], dry_run: true, expected_rev: 2 },
    headers: agentHeaders("Diagram Deletor"),
  });
  expect(fresh.status).toBe(200);
  const deleted = await ws.api<{ ok: boolean; rev: number }>(open, endpoint, {
    method: "DELETE",
    body: { ids: ["a"], expected_rev: 2, confirmation_token: fresh.body.confirmation_token },
    headers: agentHeaders("Diagram Deletor"),
  });
  expect(deleted.status).toBe(200);
  expect(deleted.body.rev).toBe(3);
  expect((await getDiagram(open, diagram.id)).graph.nodes.map((node) => node.id)).toEqual(["b"]);
});

test("existing Diagram mutations require expected_rev", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);
  const { diagram } = await createDiagram(open, boardId);
  const id = diagram.id;
  const calls: Array<[string, string, string, Record<string, unknown>]> = [
    ["add nodes", "POST", `/api/diagrams/${id}/nodes`, { nodes: [{ label: "A" }] }],
    [
      "update nodes",
      "PATCH",
      `/api/diagrams/${id}/nodes`,
      { nodes: [{ id: "n1", patch: { label: "A" } }] },
    ],
    ["connect edges", "POST", `/api/diagrams/${id}/edges`, { edges: [{ from: "a", to: "b" }] }],
    [
      "update edges",
      "PATCH",
      `/api/diagrams/${id}/edges`,
      { edges: [{ id: "e1", patch: { label: "x" } }] },
    ],
    ["delete elements", "DELETE", `/api/diagrams/${id}/elements`, { ids: ["n1"], dry_run: true }],
    ["layout", "POST", `/api/diagrams/${id}/layout`, { direction: "LR" }],
    ["apply mermaid", "POST", `/api/diagrams/${id}/mermaid`, { source: "flowchart TB\n a --> b" }],
    ["set theme", "PATCH", `/api/diagrams/${id}/theme`, { preset: "bold" }],
  ];
  for (const [label, method, path, body] of calls) {
    const response = await ws.api<ErrorBody>(open, path, { method, body });
    expect(response.status, label).toBe(400);
    expect(response.body.error.code, label).toBe("invalid");
    expect(response.body.error.message.toLowerCase(), label).toContain("expected_rev");
  }
  const after = await getDiagram(open, id);
  expect(after.rev).toBe(1);
  expect(after.graph).toEqual({ nodes: [], edges: [] });
});
