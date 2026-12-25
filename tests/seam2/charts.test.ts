import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { callListBoards, callTool, connectMcp, type McpSession } from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

interface ChartBody {
  chartType: string;
  columns: [string, string];
  rows: Array<{ label: string; value: number }>;
}

interface ChartCard {
  id: string;
  board_id: string;
  kind: string;
  body: ChartBody;
  x: number;
  y: number;
  w: number;
  h: number;
  rev: number;
}

setDefaultTimeout(20_000);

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

test("create_nodes, update_nodes and get_node round-trip chart data for bar, line and pie", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const bar: ChartBody = {
    chartType: "bar",
    columns: ["Stage", "Count"],
    rows: [
      { label: "Plan", value: 4 },
      { label: "Build", value: 7 },
    ],
  };
  const line: ChartBody = {
    chartType: "line",
    columns: ["Day", "Velocity"],
    rows: [
      { label: "Mon", value: 2.5 },
      { label: "Tue", value: -1 },
    ],
  };
  const pie: ChartBody = {
    chartType: "pie",
    columns: ["Area", "Share"],
    rows: [
      { label: "API", value: 60 },
      { label: "Web", value: 40 },
    ],
  };

  const created = await callTool<{ ok: boolean; ids: string[]; cards: ChartCard[] }>(
    session,
    "create_nodes",
    {
      board_id: map.id,
      nodes: [
        { kind: "chart", body: bar, x: 10, y: 20 },
        { kind: "chart", body: line },
        { kind: "chart", body: pie, x: 300 },
      ],
    },
  );
  expect(created.isError).toBe(false);
  expect(created.result?.ok).toBe(true);
  expect(created.result?.ids).toHaveLength(3);
  const [barCard, lineCard, pieCard] = created.result?.cards ?? [];
  if (!barCard || !lineCard || !pieCard) throw new Error("Expected three chart cards");
  expect(barCard).toMatchObject({
    board_id: map.id,
    kind: "chart",
    body: bar,
    x: 10,
    y: 20,
    w: 360,
    h: 260,
    rev: 1,
  });
  expect(lineCard.body).toEqual(line);
  expect(pieCard.body).toEqual(pie);
  expect(barCard.id).toBe(created.result?.ids[0] as string);

  for (const card of [barCard, lineCard, pieCard]) {
    const read = await callTool<ChartCard>(session, "get_node", { id: card.id });
    expect(read.isError).toBe(false);
    expect(read.result).toMatchObject({ id: card.id, kind: "chart", body: card.body, rev: 1 });
  }

  const nextBar: ChartBody = {
    chartType: "pie",
    columns: ["Stage", "Done"],
    rows: [
      { label: "Plan", value: 6 },
      { label: "Build", value: 2 },
    ],
  };
  const updated = await callTool<{ ok: boolean; ids: string[]; cards: ChartCard[] }>(
    session,
    "update_nodes",
    {
      nodes: [
        { id: barCard.id, patch: { body: nextBar }, expected_rev: 1 },
        { id: lineCard.id, patch: { x: 80, status: "in progress" }, expected_rev: 1 },
      ],
    },
  );
  expect(updated.isError).toBe(false);
  expect(updated.result?.ok).toBe(true);
  expect(updated.result?.ids).toEqual([barCard.id, lineCard.id]);
  expect(updated.result?.cards[0]).toMatchObject({
    id: barCard.id,
    kind: "chart",
    body: nextBar,
    rev: 2,
  });
  expect(updated.result?.cards[1]).toMatchObject({
    id: lineCard.id,
    kind: "chart",
    body: line,
    x: 80,
    status: "in progress",
    rev: 2,
  });

  const reread = await callTool<ChartCard>(session, "get_node", { id: barCard.id });
  expect(reread.isError).toBe(false);
  expect(reread.result).toMatchObject({ body: nextBar, rev: 2 });
  const rereadLine = await callTool<ChartCard & { status: string | null }>(session, "get_node", {
    id: lineCard.id,
  });
  expect(rereadLine.result).toMatchObject({ body: line, x: 80, status: "in progress", rev: 2 });
});

test("create_nodes and update_nodes reject invalid chart data with structured invalid errors", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const validBody: ChartBody = {
    chartType: "bar",
    columns: ["Stage", "Count"],
    rows: [{ label: "Plan", value: 4 }],
  };
  const invalidCreates: Array<[string, Record<string, unknown>]> = [
    ["empty rows", { kind: "chart", body: { chartType: "bar", columns: ["A", "B"], rows: [] } }],
    [
      "unknown chart type",
      {
        kind: "chart",
        body: { chartType: "radar", columns: ["A", "B"], rows: [{ label: "x", value: 1 }] },
      },
    ],
    [
      "negative pie value",
      {
        kind: "chart",
        body: {
          chartType: "pie",
          columns: ["A", "B"],
          rows: [{ label: "x", value: -1 }],
        },
      },
    ],
    [
      "all-zero pie",
      {
        kind: "chart",
        body: {
          chartType: "pie",
          columns: ["A", "B"],
          rows: [{ label: "x", value: 0 }],
        },
      },
    ],
    ["text body", { kind: "chart", body: { text: "Not a chart" } }],
    ["missing body", { kind: "chart" }],
  ];
  for (const [label, node] of invalidCreates) {
    const result = await callTool(session, "create_nodes", { board_id: map.id, nodes: [node] });
    expect(result.isError, `${label}: isError`).toBe(true);
    expect(result.error?.code, `${label}: code`).toBe("invalid");
    expect(result.error?.message.length, `${label}: message`).toBeGreaterThan(0);
  }

  const created = await callTool<{ cards: ChartCard[] }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "chart", body: validBody }],
  });
  expect(created.isError).toBe(false);
  const card = created.result?.cards[0];
  if (!card) throw new Error("Expected created chart card");

  const invalidUpdates: Array<[string, Record<string, unknown>]> = [
    ["empty rows", { chartType: "line", columns: ["A", "B"], rows: [] }],
    [
      "negative pie",
      {
        chartType: "pie",
        columns: ["A", "B"],
        rows: [
          { label: "Plan", value: -3 },
          { label: "Build", value: 4 },
        ],
      },
    ],
    [
      "non-numeric value",
      { chartType: "bar", columns: ["A", "B"], rows: [{ label: "Plan", value: "4" }] },
    ],
    ["text body", { text: "Nope" }],
  ];
  for (const [label, body] of invalidUpdates) {
    const result = await callTool(session, "update_nodes", {
      nodes: [{ id: card.id, patch: { body }, expected_rev: 1 }],
    });
    expect(result.isError, `${label}: isError`).toBe(true);
    expect(result.error?.code, `${label}: code`).toBe("invalid");
    expect(result.error?.message.length, `${label}: message`).toBeGreaterThan(0);
  }

  const unchanged = await callTool<ChartCard>(session, "get_node", { id: card.id });
  expect(unchanged.isError).toBe(false);
  expect(unchanged.result).toMatchObject({ body: validBody, rev: 1 });
});
