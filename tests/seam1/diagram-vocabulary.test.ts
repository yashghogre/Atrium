import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

interface DiagramNodeDto {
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
  rev: number;
  graph: { nodes: DiagramNodeDto[]; edges: DiagramEdgeDto[] };
  mermaid: string;
  theme: Record<string, unknown>;
}

interface IconResult {
  name: string;
  label: string;
  source: string;
  body: string;
  viewBox: string;
  id?: string;
  svg?: string;
}

interface IconSearchResponse {
  query: string;
  icons: IconResult[];
  results: IconResult[];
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

async function createDiagram(open: OpenResult, boardId: string): Promise<DiagramDto> {
  const response = await ws.api<{ diagram: DiagramDto }>(open, `/api/boards/${boardId}/diagrams`, {
    method: "POST",
    body: { diagram_type: "architecture", title: "Vocabulary" },
  });
  expect(response.status).toBe(201);
  return response.body.diagram;
}

async function getDiagram(open: OpenResult, diagramId: string): Promise<DiagramDto> {
  const response = await ws.api<{ diagram: DiagramDto } & ErrorBody>(
    open,
    `/api/diagrams/${diagramId}`,
  );
  expect(response.status).toBe(200);
  return response.body.diagram;
}

test("icon search, custom SVG validation, shapes, theme presets and style overrides persist", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);
  const created = await createDiagram(open, boardId);
  const diagramId = created.id;

  // Offline curated catalog search.
  const postgres = await ws.api<IconSearchResponse>(
    open,
    `/api/gardens/${open.gardenId}/icons?q=postgres`,
  );
  expect(postgres.status).toBe(200);
  expect(postgres.body.icons.map((icon) => icon.name)).toContain("logos:postgres");
  expect(postgres.body.results).toEqual(postgres.body.icons);
  expect(postgres.body.icons[0]).toMatchObject({
    name: "logos:postgres",
    source: "iconify",
    viewBox: "0 0 24 24",
  });
  expect(postgres.body.icons[0]?.body.length).toBeGreaterThan(5);
  const cloud = await ws.api<IconSearchResponse>(
    open,
    `/api/gardens/${open.gardenId}/icons?q=cloud`,
  );
  expect(cloud.body.icons.map((icon) => icon.name)).toEqual(
    expect.arrayContaining(["logos:aws", "logos:google-cloud-platform", "logos:cloudflare"]),
  );
  const invalidLimit = await ws.api<ErrorBody>(
    open,
    `/api/gardens/${open.gardenId}/icons?q=cloud&limit=0`,
  );
  expect(invalidLimit.status).toBe(400);
  expect(invalidLimit.body.error.code).toBe("invalid");
  const missingGarden = await ws.api<ErrorBody>(open, "/api/gardens/missing/icons?q=cloud");
  expect(missingGarden.status).toBe(404);
  expect(missingGarden.body.error.code).toBe("not_found");

  // Custom SVG upload is validated, sanitized and searchable.
  const validSvg =
    '<svg viewBox="0 0 24 24"><!-- logo --><circle cx="12" cy="12" r="9" fill="#2dd4bf"/><path d="M7 12h10" stroke="#0b1220" stroke-width="2"/></svg>';
  const uploaded = await ws.api<{ icon: IconResult }>(open, `/api/gardens/${open.gardenId}/icons`, {
    method: "POST",
    body: { name: "Team logo", svg: validSvg },
  });
  expect(uploaded.status).toBe(201);
  const custom = uploaded.body.icon;
  expect(custom.name).toBe("Team logo");
  expect(custom.source).toBe("custom");
  expect(custom.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  expect(custom.svg).not.toContain("<!--");
  const customName = `custom:${custom.id}`;
  expect(customName.startsWith("custom:")).toBe(true);

  const unsafeSvgs: Array<[string, string]> = [
    [
      "script element",
      '<svg viewBox="0 0 24 24"><script>alert(1)</script><rect width="10" height="10"/></svg>',
    ],
    [
      "event handler",
      '<svg viewBox="0 0 24 24" onload="alert(1)"><circle cx="12" cy="12" r="8"/></svg>',
    ],
    [
      "event handler on child",
      '<svg viewBox="0 0 24 24"><path d="M0 0h10v10z" onclick="alert(1)"/></svg>',
    ],
    ["foreignObject", '<svg viewBox="0 0 24 24"><foreignObject><div>x</div></foreignObject></svg>'],
    [
      "external href",
      '<svg viewBox="0 0 24 24"><image href="https://example.com/a.png" width="10" height="10"/></svg>',
    ],
    [
      "javascript url",
      '<svg viewBox="0 0 24 24"><a href="javascript:alert(1)"><rect width="10" height="10"/></a></svg>',
    ],
    [
      "external url fill",
      '<svg viewBox="0 0 24 24"><rect width="10" height="10" fill="url(https://example.com/x.svg)"/></svg>',
    ],
    ["doctype", '<!DOCTYPE svg><svg viewBox="0 0 24 24"><rect width="10" height="10"/></svg>'],
    ["not svg", "<div><span>nope</span></div>"],
    ["empty drawing", '<svg viewBox="0 0 24 24"><g></g></svg>'],
    ["malformed tags", '<svg viewBox="0 0 24 24"><path d="M0 0h10v10z"></g></svg>'],
  ];
  for (const [label, svg] of unsafeSvgs) {
    const response = await ws.api<ErrorBody>(open, `/api/gardens/${open.gardenId}/icons`, {
      method: "POST",
      body: { name: "Bad", svg },
    });
    expect(response.status, label).toBe(400);
    expect(response.body.error.code, label).toBe("invalid");
    expect(response.body.error.message.length, label).toBeGreaterThan(0);
  }
  const badName = await ws.api<ErrorBody>(open, `/api/gardens/${open.gardenId}/icons`, {
    method: "POST",
    body: { name: "x".repeat(120), svg: validSvg },
  });
  expect(badName.status).toBe(400);
  expect(badName.body.error.code).toBe("invalid");

  const customSearch = await ws.api<IconSearchResponse>(
    open,
    `/api/gardens/${open.gardenId}/icons?q=team`,
  );
  expect(customSearch.body.icons.map((icon) => icon.name)).toContain(customName);
  const customSearchResult = customSearch.body.icons.find((icon) => icon.name === customName);
  expect(customSearchResult).toMatchObject({ source: "custom", label: "Team logo" });
  const customRead = await ws.api<{ icon: IconResult }>(
    open,
    `/api/gardens/${open.gardenId}/icons/custom/${custom.id}`,
  );
  expect(customRead.status).toBe(200);
  expect(customRead.body.icon.svg).toBe(custom.svg);

  // Add shapes, icon nodes (catalog + custom) with stable ids.
  const added = await ws.api<{ nodes: DiagramNodeDto[]; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/nodes`,
    {
      method: "POST",
      body: {
        nodes: [
          { shape: "cylinder", label: "Database" },
          { shape: "document", label: "Spec" },
          { shape: "cloud", label: "Edge" },
          { kind: "icon", icon: "logos:postgres", label: "Postgres" },
          { kind: "icon", icon: customName, label: "Team" },
        ],
        expected_rev: 1,
      },
    },
  );
  expect(added.status).toBe(201);
  expect(added.body.nodes.map((node) => node.id)).toEqual(["n1", "n2", "n3", "n4", "n5"]);
  expect(added.body.nodes[0]).toMatchObject({
    kind: "shape",
    shape: "cylinder",
    label: "Database",
  });
  expect(added.body.nodes[1]).toMatchObject({ shape: "document" });
  expect(added.body.nodes[2]).toMatchObject({ shape: "cloud" });
  expect(added.body.nodes[3]).toMatchObject({
    kind: "icon",
    icon: "logos:postgres",
    label: "Postgres",
  });
  expect(added.body.nodes[3]?.w).toBeGreaterThan(60);
  expect(added.body.nodes[4]).toMatchObject({ kind: "icon", icon: customName, label: "Team" });

  const invalidIconAdds: Array<[string, unknown]> = [
    ["malformed icon name", { nodes: [{ kind: "icon", icon: "not an icon" }] }],
    ["unknown custom icon", { nodes: [{ kind: "icon", icon: "custom:missing" }] }],
    ["icon node without icon", { nodes: [{ kind: "icon", label: "Nope" }] }],
    ["shape with icon field", { nodes: [{ shape: "box", icon: "logos:postgres" }] }],
  ];
  for (const [label, body] of invalidIconAdds) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/nodes`, {
      method: "POST",
      body: { expected_rev: 2, ...(body as Record<string, unknown>) },
    });
    expect(response.status, label).toBe(400);
    expect(response.body.error.code, label).toBe("invalid");
  }

  const read = await ws.api<{
    diagram: DiagramDto;
    garden_id: string;
    icon_data: Record<string, { body: string; viewBox: string; label: string }>;
  }>(open, `/api/diagrams/${diagramId}`);
  expect(read.status).toBe(200);
  expect(read.body.garden_id).toBe(garden.id);
  expect(read.body.icon_data["logos:postgres"]?.body).toContain("<");
  expect(read.body.icon_data[customName]?.body).toContain("circle");
  expect(read.body.diagram.mermaid).toContain(
    'n4@{ icon: "logos:postgres", label: "Postgres", h: 104 }',
  );
  expect(read.body.diagram.mermaid).toContain('n1@{ shape: cyl, label: "Database" }');
  expect(read.body.diagram.mermaid).toContain('n2@{ shape: doc, label: "Spec" }');
  expect(read.body.diagram.mermaid).toContain('n3@{ shape: cloud, label: "Edge" }');

  // Connect and set a per-element override on the edge while keeping solid/dashed semantics.
  const connected = await ws.api<{ edges: DiagramEdgeDto[]; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/edges`,
    {
      method: "POST",
      body: {
        edges: [
          {
            from: "n1",
            to: "n4",
            label: "stores",
            style: { line: "dashed", color: "violet" },
            override: { width: 3 },
          },
        ],
        expected_rev: 2,
      },
    },
  );
  expect(connected.status).toBe(201);
  expect(connected.body.edges[0]).toMatchObject({
    id: "e1",
    style: "dashed",
    override: { color: "violet", width: 3 },
  });
  expect(connected.body.rev).toBe(3);

  // Theme presets + typeface on both axes; invalid values, empty patch and stale rev fail cleanly.
  const themed = await ws.api<{ diagram: DiagramDto; theme: Record<string, unknown>; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/theme`,
    { method: "PATCH", body: { preset: "pastel", typeface: "rough", expected_rev: 3 } },
  );
  expect(themed.status).toBe(200);
  expect(themed.body.theme).toEqual({ preset: "pastel", typeface: "rough" });
  expect(themed.body.rev).toBe(4);
  expect(themed.body.diagram.mermaid).toContain("classDef pastel");
  expect(themed.body.diagram.mermaid).toContain("class n1,");
  expect(themed.body.diagram.mermaid).toContain("classDef rough");
  const badThemes: Array<[string, unknown, number, string]> = [
    ["unknown preset", { preset: "neon" }, 400, "invalid"],
    ["unknown typeface", { typeface: "serif" }, 400, "invalid"],
    ["empty theme", {}, 400, "invalid"],
    ["stale rev", { preset: "bold", expected_rev: 3 }, 409, "stale_rev"],
  ];
  for (const [label, body, status, code] of badThemes) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/theme`, {
      method: "PATCH",
      body: { expected_rev: 4, ...(body as Record<string, unknown>) },
    });
    expect(response.status, label).toBe(status);
    expect(response.body.error.code, label).toBe(code);
  }

  // Only sending one axis keeps the other.
  const typefaceOnly = await ws.api<{ theme: Record<string, unknown>; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/theme`,
    { method: "PATCH", body: { typeface: "mono", expected_rev: 4 } },
  );
  expect(typefaceOnly.status).toBe(200);
  expect(typefaceOnly.body.theme).toEqual({ preset: "pastel", typeface: "mono" });
  expect(typefaceOnly.body.rev).toBe(5);

  const styled = await ws.api<{ nodes: DiagramNodeDto[]; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/nodes`,
    {
      method: "PATCH",
      body: {
        nodes: [{ id: "n1", patch: { style: { fill: "teal", stroke: "rose" } } }],
        expected_rev: 5,
      },
    },
  );
  expect(styled.status).toBe(200);
  expect(styled.body.nodes[0]?.style).toEqual({ fill: "teal", stroke: "rose" });
  const styledEdge = await ws.api<{ edges: DiagramEdgeDto[]; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/edges`,
    {
      method: "PATCH",
      body: {
        edges: [{ id: "e1", patch: { override: { color: "amber", width: 5 } } }],
        expected_rev: 6,
      },
    },
  );
  expect(styledEdge.status).toBe(200);
  expect(styledEdge.body.edges[0]?.override).toEqual({ color: "amber", width: 5 });
  expect(styledEdge.body.edges[0]?.style).toBe("dashed");

  const afterStyle = await getDiagram(open, diagramId);
  expect(afterStyle.rev).toBe(7);
  expect(afterStyle.theme).toEqual({ preset: "pastel", typeface: "mono" });
  expect(afterStyle.mermaid).toContain("style n1 fill:#2dd4bf,stroke:#fb7185");
  expect(afterStyle.mermaid).toContain("linkStyle 0 stroke:#fbbf24,stroke-width:5px");
  expect(afterStyle.graph.nodes[0]?.style).toEqual({ fill: "teal", stroke: "rose" });
  expect(afterStyle.graph.edges[0]?.override).toEqual({ color: "amber", width: 5 });

  // Undo restores the last person edge change in one step including the override.
  const undo = await ws.api<{ ok: boolean }>(open, `/api/gardens/${open.gardenId}/undo`, {
    method: "POST",
  });
  expect(undo.status).toBe(200);
  const afterUndo = await getDiagram(open, diagramId);
  expect(afterUndo.rev).toBe(8);
  expect(afterUndo.graph.edges[0]?.override).toEqual({ color: "violet", width: 3 });
  expect(afterUndo.mermaid).toContain("linkStyle 0 stroke:#a78bfa,stroke-width:3px");

  // Persist icons, shapes, theme and overrides across a daemon restart.
  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await getDiagram(reopened, diagramId);
  expect(persisted.theme).toEqual({ preset: "pastel", typeface: "mono" });
  expect(persisted.graph.nodes.map((node) => node.kind)).toEqual([
    "shape",
    "shape",
    "shape",
    "icon",
    "icon",
  ]);
  expect(persisted.graph.nodes[3]).toMatchObject({ kind: "icon", icon: "logos:postgres" });
  expect(persisted.graph.nodes[3]?.shape).toBeUndefined();
  expect(persisted.graph.nodes[4]?.icon).toBe(customName);
  expect(persisted.graph.nodes[0]?.style).toEqual({ fill: "teal", stroke: "rose" });
  expect(persisted.graph.edges[0]?.override).toEqual({ color: "violet", width: 3 });
  const persistedSearch = await ws.api<IconSearchResponse>(
    reopened,
    `/api/gardens/${reopened.gardenId}/icons?q=team`,
  );
  expect(persistedSearch.body.icons.map((icon) => icon.name)).toContain(customName);
});

test("nested groups, legends and notes render in the graph, move with descendants and stay out of edges", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open);
  const created = await createDiagram(open, boardId);
  const diagramId = created.id;

  const added = await ws.api<{ nodes: DiagramNodeDto[]; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/nodes`,
    {
      method: "POST",
      body: {
        expected_rev: 1,
        nodes: [
          { id: "g1", kind: "group", label: "Backend", x: 100, y: 100, w: 400, h: 300 },
          {
            id: "g2",
            kind: "group",
            label: "Data tier",
            x: 130,
            y: 170,
            w: 240,
            h: 180,
            parentId: "g1",
          },
          {
            id: "api",
            shape: "box",
            label: "API",
            x: 150,
            y: 130,
            w: 140,
            h: 52,
            parentId: "g1",
          },
          {
            id: "db",
            kind: "icon",
            icon: "logos:postgres",
            label: "Postgres",
            x: 180,
            y: 210,
            w: 124,
            h: 104,
            parentId: "g2",
          },
          {
            id: "lg",
            kind: "legend",
            label: "Legend",
            items: ["API - service", "DB - database"],
            x: 560,
            y: 120,
          },
          {
            id: "nt",
            kind: "note",
            label: "Note",
            text: "Retries happen upstream.",
            x: 560,
            y: 300,
          },
        ],
      },
    },
  );
  expect(added.status).toBe(201);
  expect(added.body.nodes.map((node) => node.kind)).toEqual([
    "group",
    "group",
    "shape",
    "icon",
    "legend",
    "note",
  ]);
  expect(added.body.nodes[1]).toMatchObject({ id: "g2", parentId: "g1" });
  expect(added.body.nodes[2]).toMatchObject({ id: "api", parentId: "g1", shape: "box" });
  expect(added.body.nodes[3]).toMatchObject({ id: "db", parentId: "g2", kind: "icon" });
  expect(added.body.nodes[4]).toMatchObject({
    kind: "legend",
    label: "Legend",
    items: ["API - service", "DB - database"],
  });
  expect(added.body.nodes[5]).toMatchObject({
    kind: "note",
    label: "Note",
    text: "Retries happen upstream.",
  });
  expect(added.body.nodes[4]?.w).toBeGreaterThan(100);
  expect(added.body.nodes[5]?.h).toBeGreaterThan(60);

  const read = await getDiagram(open, diagramId);
  expect(read.mermaid).toContain('subgraph g1["Backend"]');
  expect(read.mermaid).toContain('subgraph g2["Data tier"]');
  const g1Index = read.mermaid.indexOf("subgraph g1");
  const g2Index = read.mermaid.indexOf("subgraph g2");
  const dbIndex = read.mermaid.indexOf("db@{");
  const endMatches = [...read.mermaid.matchAll(/^\s*end$/gm)];
  expect(g1Index).toBeGreaterThan(-1);
  expect(g2Index).toBeGreaterThan(g1Index);
  expect(dbIndex).toBeGreaterThan(g2Index);
  expect(endMatches.length).toBe(2);
  expect(read.mermaid).toContain('lg["Legend: API - service; DB - database"]');
  expect(read.mermaid).toContain('nt["Note: Retries happen upstream."]');

  // Parent validation: non-group parent, unknown parent, self and cycle are rejected.
  const badParents: Array<[string, unknown, number, string]> = [
    ["parent is not a group", { nodes: [{ label: "x", parentId: "api" }] }, 400, "invalid"],
    ["unknown parent", { nodes: [{ label: "x", parentId: "ghost" }] }, 404, "not_found"],
    ["self parent", { nodes: [{ id: "g1", kind: "group", parentId: "g1" }] }, 400, "invalid"],
    [
      "cycle in batch",
      {
        nodes: [
          { id: "ca", kind: "group", parentId: "cb" },
          { id: "cb", kind: "group", parentId: "ca" },
        ],
      },
      400,
      "invalid",
    ],
  ];
  for (const [label, body, status, code] of badParents) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/nodes`, {
      method: "POST",
      body: { expected_rev: 2, ...(body as Record<string, unknown>) },
    });
    expect(response.status, label).toBe(status);
    expect(response.body.error.code, label).toBe(code);
  }
  const cycleUpdate = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "PATCH",
    body: { nodes: [{ id: "g1", patch: { parentId: "g2" } }], expected_rev: 2 },
  });
  expect(cycleUpdate.status).toBe(400);
  expect(cycleUpdate.body.error.code).toBe("invalid");
  const nonGroupParentUpdate = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/nodes`, {
    method: "PATCH",
    body: { nodes: [{ id: "nt", patch: { parentId: "api" } }], expected_rev: 2 },
  });
  expect(nonGroupParentUpdate.status).toBe(400);
  expect(nonGroupParentUpdate.body.error.code).toBe("invalid");

  // Edges connect shapes and icons only; groups, legends and notes are rejected clearly.
  const connected = await ws.api<{ edges: DiagramEdgeDto[]; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/edges`,
    {
      method: "POST",
      body: { edges: [{ id: "e1", from: "api", to: "db", label: "reads" }], expected_rev: 2 },
    },
  );
  expect(connected.status).toBe(201);
  expect(connected.body.rev).toBe(3);
  const badEdges: Array<[string, { from: string; to: string }, number, string]> = [
    ["from group", { from: "g1", to: "api" }, 400, "invalid"],
    ["to group", { from: "api", to: "g1" }, 400, "invalid"],
    ["legend endpoint", { from: "lg", to: "nt" }, 400, "invalid"],
    ["note endpoint", { from: "nt", to: "api" }, 400, "invalid"],
    ["missing node", { from: "api", to: "ghost" }, 404, "not_found"],
  ];
  for (const [label, edge, status, code] of badEdges) {
    const response = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/edges`, {
      method: "POST",
      body: { edges: [edge], expected_rev: 3 },
    });
    expect(response.status, label).toBe(status);
    expect(response.body.error.code, label).toBe(code);
  }
  const badEdgeUpdate = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/edges`, {
    method: "POST",
    body: { edges: [{ from: "api", to: "db", style: { line: "dotted" } }], expected_rev: 3 },
  });
  expect(badEdgeUpdate.status).toBe(400);
  expect(badEdgeUpdate.body.error.code).toBe("invalid");

  // Moving a group shifts every descendant group/node; unrelated legend/note stay put.
  const moved = await ws.api<{ nodes: DiagramNodeDto[]; diagram: DiagramDto; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/nodes`,
    {
      method: "PATCH",
      body: {
        nodes: [{ id: "g1", patch: { x: 200, y: 150 } }],
        expected_rev: 3,
      },
    },
  );
  expect(moved.status).toBe(200);
  const movedById = new Map(moved.body.diagram.graph.nodes.map((node) => [node.id, node]));
  expect(movedById.get("g1")).toMatchObject({ x: 200, y: 150 });
  expect(movedById.get("g2")).toMatchObject({ x: 230, y: 220 });
  expect(movedById.get("api")).toMatchObject({ x: 250, y: 180 });
  expect(movedById.get("db")).toMatchObject({ x: 280, y: 260 });
  expect(movedById.get("lg")).toMatchObject({ x: 560, y: 120 });
  expect(movedById.get("nt")).toMatchObject({ x: 560, y: 300 });

  // Moving the inner group shifts only its own descendants.
  const innerMoved = await ws.api<{ nodes: DiagramNodeDto[]; diagram: DiagramDto; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/nodes`,
    {
      method: "PATCH",
      body: {
        nodes: [{ id: "g2", patch: { x: 260, y: 240 } }],
        expected_rev: 4,
      },
    },
  );
  const innerById = new Map(innerMoved.body.diagram.graph.nodes.map((node) => [node.id, node]));
  expect(innerById.get("g2")).toMatchObject({ x: 260, y: 240 });
  expect(innerById.get("db")).toMatchObject({ x: 310, y: 280 });
  expect(innerById.get("api")).toMatchObject({ x: 250, y: 180 });

  // Legends and notes accept updates and style overrides; groups accept style overrides too.
  const updated = await ws.api<{ nodes: DiagramNodeDto[]; rev: number }>(
    open,
    `/api/diagrams/${diagramId}/nodes`,
    {
      method: "PATCH",
      body: {
        nodes: [
          {
            id: "lg",
            patch: { items: ["API - service", "DB - primary"], style: { fill: "slate" } },
          },
          { id: "nt", patch: { text: "Retries happen in the gateway.", style: { fill: "amber" } } },
          { id: "g1", patch: { style: { stroke: "blue" } } },
        ],
        expected_rev: 5,
      },
    },
  );
  expect(updated.status).toBe(200);
  const updatedById = new Map(updated.body.nodes.map((node) => [node.id, node]));
  expect(updatedById.get("lg")).toMatchObject({
    items: ["API - service", "DB - primary"],
    style: { fill: "slate" },
  });
  expect(updatedById.get("nt")).toMatchObject({
    text: "Retries happen in the gateway.",
    style: { fill: "amber" },
  });
  expect(updatedById.get("g1")?.style).toEqual({ stroke: "blue" });

  // Tidy is tolerant of groups, icons, legends and notes and wraps groups around descendants.
  const tidy = await ws.api<{
    positions: Array<{ id: string; x: number; y: number; w?: number; h?: number }>;
    diagram: DiagramDto;
    rev: number;
  }>(open, `/api/diagrams/${diagramId}/layout`, {
    method: "POST",
    body: { direction: "TB", expected_rev: 6 },
  });
  expect(tidy.status).toBe(200);
  expect(tidy.body.rev).toBe(7);
  expect(tidy.body.positions.map((position) => position.id)).toContain("api");
  expect(tidy.body.positions.map((position) => position.id)).toContain("g1");
  const tidyNodes = new Map(tidy.body.diagram.graph.nodes.map((node) => [node.id, node]));
  const outer = tidyNodes.get("g1");
  const inner = tidyNodes.get("g2");
  const api = tidyNodes.get("api");
  const db = tidyNodes.get("db");
  if (!outer || !inner || !api || !db) throw new Error("Expected tidy nodes");
  expect(outer.x).toBeLessThan(api.x);
  expect(outer.y).toBeLessThan(api.y);
  expect(outer.x + outer.w).toBeGreaterThan(api.x + api.w);
  expect(inner.x).toBeLessThan(db.x);
  expect(inner.y).toBeLessThan(db.y);
  expect(inner.x + inner.w).toBeGreaterThan(db.x + db.w);
  expect(tidy.body.diagram.graph.edges.map((edge) => edge.id)).toEqual(["e1"]);

  // Deleting a group keeps its children, clears their parent, and keeps their edges.
  const dryDelete = await ws.api<{
    dry_run: boolean;
    deleted: { nodes: string[]; edges: string[] };
    confirmation_token: string;
  }>(open, `/api/diagrams/${diagramId}/elements`, {
    method: "DELETE",
    body: { ids: ["g2"], dry_run: true, expected_rev: 7 },
  });
  expect(dryDelete.status).toBe(200);
  expect(dryDelete.body.deleted).toEqual({ nodes: ["g2"], edges: [] });
  expect(typeof dryDelete.body.confirmation_token).toBe("string");
  const deleted = await ws.api<{
    deleted: { nodes: string[]; edges: string[] };
    rev: number;
  }>(open, `/api/diagrams/${diagramId}/elements`, {
    method: "DELETE",
    body: {
      ids: ["g2"],
      expected_rev: 7,
      confirmation_token: dryDelete.body.confirmation_token,
    },
  });
  expect(deleted.status).toBe(200);
  const afterDelete = await getDiagram(open, diagramId);
  expect(afterDelete.graph.nodes.map((node) => node.id)).toContain("db");
  expect(afterDelete.graph.nodes.find((node) => node.id === "db")?.parentId).toBeUndefined();
  expect(afterDelete.graph.edges.map((edge) => edge.id)).toEqual(["e1"]);

  // Persist across restart.
  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await getDiagram(reopened, diagramId);
  expect(persisted.graph.nodes.map((node) => node.id)).toContain("lg");
  expect(persisted.graph.nodes.find((node) => node.id === "nt")?.text).toBe(
    "Retries happen in the gateway.",
  );
  expect(persisted.mermaid).toContain('subgraph g1["Backend"]');
  expect(persisted.mermaid).not.toContain("subgraph g2");
});
