import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

interface ChartBody {
  chartType: string;
  columns: [string, string];
  rows: Array<{ label: string; value: number }>;
}

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  parent_id: string | null;
  body: { text?: string } & Partial<ChartBody>;
  style: Record<string, unknown>;
  rev: number;
  source_paths: string[];
  verified_commit: string | null;
  status: string | null;
  tags: string[];
  updated_by: string | null;
  updated_at: string;
}

interface ApiErrorBody {
  error: { code: string; message: string };
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

async function mapBoardId(open: OpenResult, gardenId: string): Promise<string> {
  const listed = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${gardenId}/boards`,
  );
  expect(listed.status).toBe(200);
  const map = listed.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map.id;
}

test("creates, reads, updates and persists bar, line and pie chart Cards with inline data", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden.id);

  const barBody: ChartBody = {
    chartType: "bar",
    columns: ["Stage", "Count"],
    rows: [
      { label: "Plan", value: 4 },
      { label: "Build", value: 7 },
    ],
  };
  const lineBody: ChartBody = {
    chartType: "line",
    columns: ["Day", "Velocity"],
    rows: [
      { label: "Mon", value: 2.5 },
      { label: "Tue", value: -1 },
    ],
  };
  const pieBody: ChartBody = {
    chartType: "pie",
    columns: ["Area", "Share"],
    rows: [
      { label: "API", value: 60 },
      { label: "Web", value: 40 },
      { label: "Unused", value: 0 },
    ],
  };

  const created = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}/cards`, {
    method: "POST",
    body: {
      cards: [
        { kind: "chart", body: barBody },
        {
          kind: "chart",
          body: {
            chartType: "line",
            columns: [" Day ", " Velocity "],
            rows: [
              { label: " Mon ", value: 2.5 },
              { label: " Tue ", value: -1 },
            ],
          },
        },
        { kind: "chart", body: pieBody },
      ],
    },
  });
  expect(created.status).toBe(201);
  expect(created.body.cards).toHaveLength(3);
  const [barCard, lineCard, pieCard] = created.body.cards;
  if (!barCard || !lineCard || !pieCard) throw new Error("Expected three chart cards");
  expect(barCard).toMatchObject({
    board_id: boardId,
    kind: "chart",
    body: barBody,
    x: 0,
    y: 0,
    w: 360,
    h: 260,
    rot: 0,
    style: {},
    rev: 1,
    parent_id: null,
    source_paths: [],
    verified_commit: null,
    status: null,
    tags: [],
    updated_by: "you",
  });
  expect(barCard.body).not.toHaveProperty("text");
  expect(Object.keys(barCard.body).sort()).toEqual(["chartType", "columns", "rows"]);
  expect(Object.keys(barCard.body.rows?.[0] ?? {}).sort()).toEqual(["label", "value"]);
  expect(lineCard.body).toEqual(lineBody);
  expect(pieCard.body).toEqual(pieBody);

  const fetched = await ws.api<{ card: CardDto }>(open, `/api/cards/${barCard.id}`);
  expect(fetched.status).toBe(200);
  expect(fetched.body.card.body).toEqual(barBody);

  const updatedBody: ChartBody = {
    chartType: "pie",
    columns: ["Stage", "Done"],
    rows: [
      { label: "Plan", value: 3 },
      { label: "Build", value: 5 },
    ],
  };
  const updated = await ws.api<{ card: CardDto }>(open, `/api/cards/${barCard.id}`, {
    method: "PATCH",
    body: { patch: { body: updatedBody }, expected_rev: 1 },
  });
  expect(updated.status).toBe(200);
  expect(updated.body.card).toMatchObject({
    id: barCard.id,
    kind: "chart",
    body: updatedBody,
    rev: 2,
    updated_by: "you",
  });

  const moved = await ws.api<{ card: CardDto }>(open, `/api/cards/${lineCard.id}`, {
    method: "PATCH",
    body: { patch: { x: 50, status: "in progress" }, expected_rev: 1 },
  });
  expect(moved.status).toBe(200);
  expect(moved.body.card).toMatchObject({
    x: 50,
    status: "in progress",
    body: lineBody,
    rev: 2,
  });

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await ws.api<{ cards: CardDto[] }>(reopened, `/api/boards/${boardId}/cards`);
  expect(persisted.status).toBe(200);
  expect(persisted.body.cards).toHaveLength(3);
  expect(persisted.body.cards.find((card) => card.id === barCard.id)).toMatchObject({
    kind: "chart",
    body: updatedBody,
    rev: 2,
  });
  expect(persisted.body.cards.find((card) => card.id === lineCard.id)).toMatchObject({
    kind: "chart",
    body: lineBody,
    rev: 2,
    status: "in progress",
  });
  expect(persisted.body.cards.find((card) => card.id === pieCard.id)).toMatchObject({
    kind: "chart",
    body: pieBody,
    rev: 1,
  });
});

test("rejects invalid chart data on create and update with structured invalid and never persists it", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden.id);

  const validRow = [{ label: "Plan", value: 4 }];
  const tooManyRows = Array.from({ length: 101 }, (_, index) => ({
    label: `Row ${index}`,
    value: index,
  }));
  const invalidBodies: Array<[string, unknown]> = [
    ["unknown chart type", { chartType: "area", columns: ["A", "B"], rows: validRow }],
    ["missing chart type", { columns: ["A", "B"], rows: validRow }],
    ["one column", { chartType: "bar", columns: ["A"], rows: validRow }],
    ["three columns", { chartType: "bar", columns: ["A", "B", "C"], rows: validRow }],
    ["empty column name", { chartType: "bar", columns: [" ", "B"], rows: validRow }],
    ["numeric column name", { chartType: "bar", columns: ["A", 3], rows: validRow }],
    ["too long column name", { chartType: "bar", columns: ["A".repeat(81), "B"], rows: validRow }],
    ["empty rows", { chartType: "bar", columns: ["A", "B"], rows: [] }],
    ["too many rows", { chartType: "bar", columns: ["A", "B"], rows: tooManyRows }],
    [
      "empty row label",
      { chartType: "bar", columns: ["A", "B"], rows: [{ label: " ", value: 1 }] },
    ],
    [
      "numeric row label",
      { chartType: "bar", columns: ["A", "B"], rows: [{ label: 7, value: 1 }] },
    ],
    [
      "string row value",
      { chartType: "bar", columns: ["A", "B"], rows: [{ label: "Plan", value: "4" }] },
    ],
    [
      "null row value",
      { chartType: "bar", columns: ["A", "B"], rows: [{ label: "Plan", value: null }] },
    ],
    ["missing row value", { chartType: "bar", columns: ["A", "B"], rows: [{ label: "Plan" }] }],
    [
      "extra row field",
      {
        chartType: "bar",
        columns: ["A", "B"],
        rows: [{ label: "Plan", value: 1, unit: "ms" }],
      },
    ],
    ["extra body field", { chartType: "bar", columns: ["A", "B"], rows: validRow, title: "Nope" }],
    [
      "negative pie value",
      {
        chartType: "pie",
        columns: ["A", "B"],
        rows: [
          { label: "Plan", value: -1 },
          { label: "Build", value: 5 },
        ],
      },
    ],
    [
      "all-zero pie",
      {
        chartType: "pie",
        columns: ["A", "B"],
        rows: [
          { label: "Plan", value: 0 },
          { label: "Build", value: 0 },
        ],
      },
    ],
    ["text body", { text: "Not a chart" }],
  ];

  for (const [label, body] of invalidBodies) {
    const invalid = await ws.api<ApiErrorBody>(open, `/api/boards/${boardId}/cards`, {
      method: "POST",
      body: { cards: [{ kind: "chart", body }] },
    });
    expect(invalid.status, `${label}: status`).toBe(400);
    expect(invalid.body.error.code, `${label}: code`).toBe("invalid");
    expect(invalid.body.error.message.length, `${label}: message`).toBeGreaterThan(0);
  }
  const missingBody = await ws.api<ApiErrorBody>(open, `/api/boards/${boardId}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "chart" }] },
  });
  expect(missingBody.status).toBe(400);
  expect(missingBody.body.error.code).toBe("invalid");

  const afterInvalidCreates = await ws.api<{ cards: CardDto[] }>(
    open,
    `/api/boards/${boardId}/cards`,
  );
  expect(afterInvalidCreates.body.cards).toEqual([]);

  const originalBody: ChartBody = {
    chartType: "bar",
    columns: ["Stage", "Count"],
    rows: [
      { label: "Plan", value: 4 },
      { label: "Build", value: 7 },
    ],
  };
  const created = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "chart", body: originalBody }] },
  });
  expect(created.status).toBe(201);
  const card = created.body.cards[0];
  if (!card) throw new Error("Expected created chart card");

  const invalidUpdates: Array<[string, unknown]> = [
    ["unknown chart type", { chartType: "donut", columns: ["A", "B"], rows: validRow }],
    ["empty rows", { chartType: "bar", columns: ["A", "B"], rows: [] }],
    [
      "pie negative",
      {
        chartType: "pie",
        columns: ["A", "B"],
        rows: [{ label: "Plan", value: -2 }],
      },
    ],
    ["text body", { text: "Replace with text" }],
    ["partial chart body", { chartType: "line" }],
  ];
  for (const [label, body] of invalidUpdates) {
    const invalid = await ws.api<ApiErrorBody>(open, `/api/cards/${card.id}`, {
      method: "PATCH",
      body: { patch: { body }, expected_rev: 1 },
    });
    expect(invalid.status, `${label}: status`).toBe(400);
    expect(invalid.body.error.code, `${label}: code`).toBe("invalid");
    expect(invalid.body.error.message.length, `${label}: message`).toBeGreaterThan(0);
  }
  const unchanged = await ws.api<{ card: CardDto }>(open, `/api/cards/${card.id}`);
  expect(unchanged.status).toBe(200);
  expect(unchanged.body.card).toMatchObject({ body: originalBody, rev: 1 });
});
