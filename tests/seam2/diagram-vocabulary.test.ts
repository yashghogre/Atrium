import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  callAddDiagramNodes,
  callConnectDiagramNodes,
  callCreateDiagram,
  callGetDiagram,
  callListBoards,
  callSearchIcons,
  callSetDiagramTheme,
  callTool,
  callUpdateDiagramNodes,
  connectMcp,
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

test("diagram MCP tools cover icons, shapes, nested groups, legends, notes, themes and overrides", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Vocabulary Agent" });

  const tools = await session.client.listTools();
  const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
  for (const name of [
    "create_diagram",
    "add_diagram_nodes",
    "update_diagram_nodes",
    "connect_diagram_nodes",
    "delete_diagram_elements",
    "layout_diagram",
    "get_diagram",
    "set_diagram_theme",
    "search_icons",
  ]) {
    expect(byName.has(name), `${name} registered`).toBe(true);
  }
  expect(byName.get("search_icons")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("search_icons")?.inputSchema.required ?? []).toContain("query");
  expect(byName.get("set_diagram_theme")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("set_diagram_theme")?.annotations?.destructiveHint).toBe(false);
  expect(byName.get("set_diagram_theme")?.inputSchema.required ?? []).toContain("diagram_id");
  const themeProps = Object.keys(
    (byName.get("set_diagram_theme")?.inputSchema.properties ?? {}) as Record<string, unknown>,
  );
  for (const field of ["preset", "typeface", "expected_rev", "garden_id"]) {
    expect(themeProps, `set_diagram_theme exposes ${field}`).toContain(field);
  }

  const found = await callSearchIcons(session, { query: "postgres" });
  expect(found.isError).toBe(false);
  expect(found.result?.ok).toBe(true);
  expect(found.result?.query).toBe("postgres");
  const names = (found.result?.icons ?? []).map((icon) => icon.name);
  expect(names).toContain("logos:postgres");
  expect(found.result?.icons[0]).toMatchObject({
    name: "logos:postgres",
    label: "PostgreSQL",
    source: "iconify",
    viewBox: "0 0 24 24",
  });
  expect(found.result?.icons[0]?.body).toContain("<");
  const limited = await callSearchIcons(session, { query: "cloud", limit: 1 });
  expect(limited.isError).toBe(false);
  expect(limited.result?.icons).toHaveLength(1);
  const invalidSearch = await callSearchIcons(session, { query: "cloud", limit: 0 });
  expect(invalidSearch.isError).toBe(true);
  expect(invalidSearch.error?.code).toBe("invalid");

  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const created = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "architecture",
    title: "Platform",
  });
  expect(created.isError).toBe(false);
  const diagramId = created.result?.diagram_id;
  if (!diagramId) throw new Error("Expected diagram id");

  const added = await callAddDiagramNodes(session, {
    diagram_id: diagramId,
    nodes: [
      { id: "g1", kind: "group", label: "Backend", x: 40, y: 40, w: 420, h: 320 },
      {
        id: "g2",
        kind: "group",
        label: "Storage",
        x: 70,
        y: 180,
        w: 260,
        h: 150,
        parentId: "g1",
      },
      { id: "api", kind: "shape", shape: "box", label: "API", x: 80, y: 80, parentId: "g1" },
      {
        id: "doc",
        shape: "document",
        label: "Spec",
        x: 520,
        y: 60,
        w: 140,
        h: 64,
      },
      { id: "db", shape: "cylinder", label: "Primary", x: 110, y: 210, parentId: "g2" },
      { id: "edge", shape: "cloud", label: "Edge", x: 520, y: 180 },
      { id: "pg", kind: "icon", icon: "logos:postgres", label: "Postgres", x: 110, y: 330 },
      { id: "lg", kind: "legend", label: "Legend", items: ["Solid - sync"], x: 520, y: 280 },
      { id: "nt", kind: "note", label: "Note", text: "Manual failover", x: 520, y: 400 },
    ],
    expected_rev: 1,
  });
  expect(added.isError).toBe(false);
  expect(added.result).toMatchObject({
    ok: true,
    ids: ["g1", "g2", "api", "doc", "db", "edge", "pg", "lg", "nt"],
    rev: 2,
  });
  const addedNodes = added.result?.nodes ?? [];
  expect(addedNodes.map((node) => node.kind)).toEqual([
    "group",
    "group",
    "shape",
    "shape",
    "shape",
    "shape",
    "icon",
    "legend",
    "note",
  ]);
  expect(addedNodes.find((node) => node.id === "doc")?.shape).toBe("document");
  expect(addedNodes.find((node) => node.id === "db")?.shape).toBe("cylinder");
  expect(addedNodes.find((node) => node.id === "edge")?.shape).toBe("cloud");
  expect(addedNodes.find((node) => node.id === "pg")).toMatchObject({
    kind: "icon",
    icon: "logos:postgres",
  });
  expect(addedNodes.find((node) => node.id === "lg")).toMatchObject({
    kind: "legend",
    items: ["Solid - sync"],
  });
  expect(addedNodes.find((node) => node.id === "nt")).toMatchObject({
    kind: "note",
    text: "Manual failover",
  });

  const invalidAdds: Array<[string, Array<Record<string, unknown>>]> = [
    ["unknown shape", [{ shape: "hexagon", label: "Hex" }]],
    ["unknown kind", [{ kind: "sticky", label: "Nope" }]],
    ["bad icon name", [{ kind: "icon", icon: "not an icon" }]],
    ["icon missing", [{ kind: "icon", label: "Nope" }]],
    ["group with icon", [{ kind: "group", icon: "logos:postgres" }]],
    ["missing parent", [{ kind: "shape", parentId: "ghost" }]],
    ["non-group parent", [{ kind: "note", parentId: "api" }]],
  ];
  for (const [label, nodes] of invalidAdds) {
    const response = await callAddDiagramNodes(session, {
      diagram_id: diagramId,
      nodes,
      expected_rev: 2,
    });
    expect(response.isError, label).toBe(true);
    expect(["invalid", "not_found"], label).toContain(response.error?.code ?? "");
  }

  const invalidConnects: Array<[string, Array<Record<string, unknown>>, string]> = [
    ["group source", [{ from: "g1", to: "api" }], "invalid"],
    ["legend target", [{ from: "api", to: "lg" }], "invalid"],
    ["note source", [{ from: "nt", to: "api" }], "invalid"],
    ["missing target", [{ from: "api", to: "ghost" }], "not_found"],
    ["bad style", [{ from: "api", to: "db", style: { line: "dotted" } }], "invalid"],
  ];
  for (const [label, edges, code] of invalidConnects) {
    const response = await callConnectDiagramNodes(session, {
      diagram_id: diagramId,
      edges,
      expected_rev: 2,
    });
    expect(response.isError, label).toBe(true);
    expect(response.error?.code, label).toBe(code);
  }

  const connected = await callConnectDiagramNodes(session, {
    diagram_id: diagramId,
    edges: [
      {
        from: "api",
        to: "db",
        label: "writes",
        style: { line: "dashed", color: "teal" },
        override: { width: 2 },
      },
      { from: "api", to: "pg", routing: "arc" },
    ],
    expected_rev: 2,
  });
  expect(connected.isError).toBe(false);
  expect(connected.result).toMatchObject({ ok: true, ids: ["e1", "e2"], rev: 3 });
  expect(connected.result?.edges[0]).toMatchObject({
    id: "e1",
    style: "dashed",
    override: { color: "teal", width: 2 },
  });

  const cycleUpdate = await callUpdateDiagramNodes(session, {
    diagram_id: diagramId,
    nodes: [{ id: "g1", patch: { parentId: "g2" } }],
    expected_rev: 3,
  });
  expect(cycleUpdate.isError).toBe(true);
  expect(cycleUpdate.error?.code).toBe("invalid");

  // Move the outer group: descendants shift together.
  const moved = await callUpdateDiagramNodes(session, {
    diagram_id: diagramId,
    nodes: [{ id: "g1", patch: { x: 90, y: 70 } }],
    expected_rev: 3,
  });
  expect(moved.isError).toBe(false);
  const movedGraph = (await callGetDiagram(session, { diagram_id: diagramId })).result?.graph;
  const movedById = new Map((movedGraph?.nodes ?? []).map((node) => [node.id, node]));
  expect(movedById.get("g1")).toMatchObject({ x: 90, y: 70 });
  expect(movedById.get("g2")).toMatchObject({ x: 120, y: 210 });
  expect(movedById.get("api")).toMatchObject({ x: 130, y: 110 });
  expect(movedById.get("db")).toMatchObject({ x: 160, y: 240 });

  // Per-element style overrides on a node and an edge.
  const styled = await callUpdateDiagramNodes(session, {
    diagram_id: diagramId,
    nodes: [
      { id: "api", patch: { style: { fill: "rose" } } },
      { id: "nt", patch: { style: { fill: "amber" }, text: "Failover is manual" } },
    ],
    expected_rev: 4,
  });
  expect(styled.isError).toBe(false);
  expect(styled.result?.nodes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "api", style: { fill: "rose" } }),
      expect.objectContaining({ id: "nt", style: { fill: "amber" }, text: "Failover is manual" }),
    ]),
  );
  const edgeStyled = await callConnectDiagramNodes(session, {
    diagram_id: diagramId,
    edges: [{ id: "e3", from: "db", to: "pg", override: { color: "amber", width: 4 } }],
    expected_rev: 5,
  });
  expect(edgeStyled.isError).toBe(false);
  expect(edgeStyled.result?.edges[0]).toMatchObject({
    id: "e3",
    style: "solid",
    override: { color: "amber", width: 4 },
  });

  // set_diagram_theme with revision checks, undo/change log integration and Mermaid classes.
  const invalidTheme = await callSetDiagramTheme(session, {
    diagram_id: diagramId,
    preset: "neon",
    expected_rev: 6,
  });
  expect(invalidTheme.isError).toBe(true);
  expect(invalidTheme.error?.code).toBe("invalid");
  const emptyTheme = await callSetDiagramTheme(session, {
    diagram_id: diagramId,
    expected_rev: 6,
  });
  expect(emptyTheme.isError).toBe(true);
  expect(emptyTheme.error?.code).toBe("invalid");
  const staleTheme = await callSetDiagramTheme(session, {
    diagram_id: diagramId,
    preset: "pastel",
    expected_rev: 5,
  });
  expect(staleTheme.isError).toBe(true);
  expect(staleTheme.error?.code).toBe("stale_rev");

  const themed = await callSetDiagramTheme(session, {
    diagram_id: diagramId,
    preset: "pastel",
    typeface: "rough",
    expected_rev: 6,
  });
  expect(themed.isError).toBe(false);
  expect(themed.result).toMatchObject({
    ok: true,
    ids: [diagramId],
    rev: 7,
    theme: { preset: "pastel", typeface: "rough" },
  });
  expect(typeof themed.result?.change_rev).toBe("number");
  const themeTypeface = await callSetDiagramTheme(session, {
    diagram_id: diagramId,
    typeface: "mono",
    expected_rev: 7,
  });
  expect(themeTypeface.isError).toBe(false);
  expect(themeTypeface.result?.theme).toEqual({ preset: "pastel", typeface: "mono" });
  expect(themeTypeface.result?.rev).toBe(8);

  const read = await callGetDiagram(session, { diagram_id: diagramId });
  expect(read.isError).toBe(false);
  expect(read.result?.rev).toBe(8);
  expect(read.result?.theme).toEqual({ preset: "pastel", typeface: "mono" });
  const graphNodes = read.result?.graph.nodes ?? [];
  const graphById = new Map(graphNodes.map((node) => [node.id, node]));
  expect(graphById.get("g2")).toMatchObject({ kind: "group", parentId: "g1", label: "Storage" });
  expect(graphById.get("doc")).toMatchObject({ kind: "shape", shape: "document" });
  expect(graphById.get("pg")).toMatchObject({ kind: "icon", icon: "logos:postgres" });
  expect(graphById.get("lg")).toMatchObject({ kind: "legend", items: ["Solid - sync"] });
  expect(graphById.get("nt")).toMatchObject({ kind: "note", text: "Failover is manual" });
  expect(graphById.get("api")?.style).toEqual({ fill: "rose" });
  expect(read.result?.graph.edges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "e1", style: "dashed", override: { color: "teal", width: 2 } }),
      expect.objectContaining({ id: "e3", override: { color: "amber", width: 4 } }),
    ]),
  );
  const mermaid = read.result?.mermaid ?? "";
  expect(mermaid).toContain("flowchart TB");
  expect(mermaid).toContain('subgraph g1["Backend"]');
  expect(mermaid).toContain('subgraph g2["Storage"]');
  expect(mermaid.indexOf("subgraph g2")).toBeGreaterThan(mermaid.indexOf("subgraph g1"));
  expect(mermaid.indexOf('api["API"]')).toBeGreaterThan(mermaid.indexOf("subgraph g2"));
  expect(mermaid).toContain('pg@{ icon: "logos:postgres", label: "Postgres", h: 104 }');
  expect(mermaid).toContain('doc@{ shape: doc, label: "Spec" }');
  expect(mermaid).toContain('db@{ shape: cyl, label: "Primary" }');
  expect(mermaid).toContain('edge@{ shape: cloud, label: "Edge" }');
  expect(mermaid).toContain('lg["Legend: Solid - sync"]');
  expect(mermaid).toContain('nt["Note: Failover is manual"]');
  expect(mermaid).toContain("classDef pastel");
  expect(mermaid).toContain("classDef mono");
  expect(mermaid).toContain("style api fill:#fb7185");
  expect(mermaid).toContain("style nt fill:#fbbf24");
  expect(mermaid).toContain("linkStyle 0 stroke:#2dd4bf");
  expect(mermaid).toContain("linkStyle 2 stroke:#fbbf24,stroke-width:4px");
  expect(read.result?.source_text).toBe(mermaid);

  const log = await callTool<{ changes: Array<{ op: string; actor: string; actor_kind: string }> }>(
    session,
    "changes_since",
    {},
  );
  const ops = log.result?.changes.map((change) => change.op) ?? [];
  expect(ops).toContain("diagrams.theme.set");
  expect(ops.filter((op) => op === "diagrams.theme.set")).toHaveLength(2);
  for (const change of log.result?.changes ?? []) {
    expect(change).toMatchObject({ actor: "Vocabulary Agent", actor_kind: "agent" });
  }

  // Reverting the typeface theme change restores the previous theme in one step.
  const themeChange = log.result?.changes
    .filter((change) => change.op === "diagrams.theme.set")
    .pop();
  const themeChangeRev = (
    await callTool<{ changes: Array<{ rev: number; op: string }> }>(session, "changes_since", {})
  ).result?.changes.findLast((change) => change.op === "diagrams.theme.set")?.rev;
  expect(themeChange).toBeDefined();
  const revertDry = await callTool<{ confirmation_token: string }>(session, "revert_change", {
    rev: themeChangeRev,
    dry_run: true,
  });
  expect(revertDry.isError).toBe(false);
  const revert = await callTool<{ ok: boolean; rev: number }>(session, "revert_change", {
    rev: themeChangeRev,
    confirmation_token: revertDry.result?.confirmation_token,
  });
  expect(revert.isError).toBe(false);
  const afterRevert = await callGetDiagram(session, { diagram_id: diagramId });
  expect(afterRevert.result?.theme).toEqual({ preset: "pastel", typeface: "rough" });
  expect(afterRevert.result?.mermaid).toContain("classDef rough");
  expect(afterRevert.result?.mermaid).not.toContain("classDef mono");
});
