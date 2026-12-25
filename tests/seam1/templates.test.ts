import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";

interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  title: string;
  type: string | null;
  space: string | null;
  temporary: boolean;
  creatable: boolean;
  card_count: number;
  source: "builtin" | "user";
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
  body: { text: string; asset_id?: string; filename?: string; target_board_id?: string | null };
  style: Record<string, unknown>;
  rev: number;
  source_paths: string[];
  verified_commit: string | null;
  status: string | null;
  tags: string[];
}

interface EdgeDto {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  style: { line: string; arrow: string };
  meta: Record<string, unknown>;
  rev: number;
}

interface BoardDto {
  id: string;
  garden_id: string;
  space: string;
  type: string;
  title: string;
  status: string;
  temporary: boolean;
  temp_until: string | null;
  sort_order: number;
  rev: number;
  card_count: number;
}

interface BoardDetail {
  board: BoardDto;
  cards: CardDto[];
  edges: EdgeDto[];
  camera: { x: number; y: number; z: number };
}

interface ErrorBody {
  error: { code: string; message: string };
}

const BUILTIN_IDS = ["map", "brain", "plan", "research", "decision", "tracker", "temporary"];
const CHART_BODY = JSON.stringify({
  chartType: "bar",
  columns: ["Stage", "Count"],
  rows: [
    ["Todo", 2],
    ["Done", 1],
  ],
});
const DIAGRAM_SOURCE = "flowchart TD\n  api[API]\n  db[(DB)]\n  api --> db";
const DIAGRAM_GRAPH = JSON.stringify({
  nodes: [
    { id: "api", kind: "box", label: "API", x: 40, y: 40, w: 120, h: 60 },
    { id: "db", kind: "box", label: "DB", x: 40, y: 160, w: 120, h: 60 },
  ],
  edges: [{ id: "e1", from: "api", to: "db" }],
});
const DIAGRAM_THEME = JSON.stringify({ preset: "bold", typeface: "clean" });

setDefaultTimeout(30_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

async function withDb<T>(dbPath: string, fn: (db: Database) => T): Promise<T> {
  const db = new Database(dbPath);
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function createBoard(open: OpenResult, gardenId: string, body: Record<string, unknown>) {
  return ws.api<{ board: BoardDto; cards: CardDto[]; change_rev?: number } & ErrorBody>(
    open,
    `/api/gardens/${gardenId}/boards`,
    { method: "POST", body },
  );
}

async function createCards(
  open: OpenResult,
  boardId: string,
  cards: Array<Record<string, unknown>>,
): Promise<CardDto[]> {
  const response = await ws.api<{ cards: CardDto[] } & ErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    { method: "POST", body: { cards } },
  );
  expect(response.status).toBe(201);
  return response.body.cards;
}

async function saveTemplate(open: OpenResult, boardId: string, body: unknown) {
  return ws.api<{ template: TemplateSummary } & ErrorBody>(
    open,
    `/api/boards/${boardId}/templates`,
    { method: "POST", body },
  );
}

async function uploadPng(open: OpenResult, gardenId: string, bytes: Uint8Array) {
  const response = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${gardenId}/assets?filename=shot.png`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${open.token}`,
        "content-type": "image/png",
      },
      body: new Blob([bytes as BlobPart]),
    },
  );
  expect(response.status).toBe(201);
  const payload = (await response.json()) as { asset: { id: string } };
  return payload.asset;
}

function seedDiagramAndChart(dbPath: string, boardId: string) {
  return withDb(dbPath, (db) => {
    const diagramCardId = "seed-diagram-card";
    const chartCardId = "seed-chart-card";
    const diagramRowId = "seed-diagram-row";
    const stamp = new Date().toISOString();
    const insertNode = db.query(
      `INSERT INTO nodes (
         id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json, rev,
         source_paths_json, verified_commit, status, tags_json, updated_by, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, '{}', 1, '[]', NULL, NULL, '[]', NULL, ?)`,
    );
    insertNode.run(
      diagramCardId,
      boardId,
      "diagram",
      820,
      120,
      320,
      220,
      0,
      11,
      JSON.stringify({ text: "System diagram", diagram_type: "flowchart" }),
      stamp,
    );
    insertNode.run(chartCardId, boardId, "chart", 820, 380, 300, 200, 2, 12, CHART_BODY, stamp);
    db.query(
      `INSERT INTO diagrams (
         id, node_id, diagram_type, source_lang, source_text, source_hash,
         graph_json, theme_json, rev
       ) VALUES (?, ?, 'flowchart', 'mermaid', ?, 'hash-1', ?, ?, 1)`,
    ).run(diagramRowId, diagramCardId, DIAGRAM_SOURCE, DIAGRAM_GRAPH, DIAGRAM_THEME);
    return { diagramCardId, chartCardId, diagramRowId };
  });
}

async function readBoardDetail(open: OpenResult, boardId: string): Promise<BoardDetail> {
  const response = await ws.api<BoardDetail & ErrorBody>(open, `/api/boards/${boardId}`);
  expect(response.status).toBe(200);
  return response.body;
}

test("saves a Board snapshot as a user template with remapped IDs, shared Assets and copied diagram rows", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const target = await createBoard(open, garden.id, {
    template: "plan",
    space: "work",
    title: "Portal target",
  });
  expect(target.status).toBe(201);
  const source = await createBoard(open, garden.id, {
    template: "plan",
    space: "work",
    title: "Sprint board",
  });
  expect(source.status).toBe(201);
  const sourceId = source.body.board.id;

  const [frame] = await createCards(open, sourceId, [
    {
      kind: "frame",
      body: { text: "Column" },
      x: 40,
      y: 80,
      w: 420,
      h: 300,
      rot: 1,
      style: { tone: "warm" },
    },
  ]);
  if (!frame) throw new Error("Expected frame");
  const [sticky, noteCard, portal] = await createCards(open, sourceId, [
    {
      kind: "sticky",
      body: { text: "Tracked task" },
      x: 100,
      y: 150,
      w: 220,
      h: 140,
      rot: -4,
      parent_id: frame.id,
      status: "in progress",
      tags: ["ui", "polish"],
      source_paths: ["src/app.ts"],
      verified_commit: "abc1234",
      style: { accent: "blue" },
    },
    {
      kind: "note",
      body: { text: "Edge target" },
      x: 520,
      y: 150,
      w: 220,
      h: 140,
      rot: 2,
      style: { tone: "cool" },
    },
    {
      kind: "portal",
      body: { text: "Open target", target_board_id: target.body.board.id },
      x: 520,
      y: 340,
      w: 240,
      h: 120,
    },
  ]);
  if (!sticky || !noteCard || !portal) throw new Error("Expected cards");

  const pngBytes = new Uint8Array(Buffer.from(PNG_B64, "base64"));
  const asset = await uploadPng(open, garden.id, pngBytes);
  const [image] = await createCards(open, sourceId, [
    {
      kind: "image",
      body: { asset_id: asset.id, filename: "shot.png", text: "Screenshot caption" },
      x: 820,
      y: 640,
      w: 280,
      h: 180,
      rot: 5,
      style: { tone: "cool" },
    },
  ]);
  if (!image) throw new Error("Expected image card");

  const edgeResponse = await ws.api<{ edges: EdgeDto[] } & ErrorBody>(
    open,
    `/api/boards/${sourceId}/edges`,
    {
      method: "POST",
      body: {
        edges: [
          {
            from_id: sticky.id,
            to_id: noteCard.id,
            label: "blocks",
            style: { line: "dashed", arrow: "both" },
          },
        ],
      },
    },
  );
  expect(edgeResponse.status).toBe(201);
  const sourceEdge = edgeResponse.body.edges[0];
  if (!sourceEdge) throw new Error("Expected edge");

  await seedDiagramAndChart(garden.dbPath, sourceId);
  const sourceDetail = await readBoardDetail(open, sourceId);
  expect(sourceDetail.cards).toHaveLength(12);
  const sourceCardIds = new Set(sourceDetail.cards.map((card) => card.id));

  const saved = await saveTemplate(open, sourceId, { name: "Sprint layout" });
  expect(saved.status).toBe(201);
  const template = saved.body.template;
  expect(template).toMatchObject({
    name: "Sprint layout",
    description: "Saved template · 12 cards",
    title: "Sprint layout",
    type: "plan",
    space: "work",
    temporary: false,
    creatable: true,
    card_count: 12,
    source: "user",
  });

  const listed = await ws.api<{ templates: TemplateSummary[] }>(
    open,
    `/api/gardens/${garden.id}/templates`,
  );
  expect(listed.status).toBe(200);
  expect(
    listed.body.templates.filter((item) => item.source === "builtin").map((item) => item.id),
  ).toEqual(BUILTIN_IDS);
  expect(listed.body.templates.filter((item) => item.source === "user")).toContainEqual(template);
  const globalList = await ws.api<{ templates: TemplateSummary[] }>(open, "/api/templates");
  expect(globalList.body.templates.map((item) => item.id)).toEqual(BUILTIN_IDS);

  const copy = await createBoard(open, garden.id, { template: template.id });
  expect(copy.status).toBe(201);
  const copiedBoard = copy.body.board;
  expect(copiedBoard).toMatchObject({
    space: "work",
    type: "plan",
    title: "Sprint layout",
    status: "active",
    temporary: false,
    card_count: 12,
  });
  expect(copiedBoard.id).not.toBe(sourceId);

  const detail = await readBoardDetail(open, copiedBoard.id);
  expect(detail.cards).toHaveLength(12);
  for (const card of detail.cards) {
    expect(sourceCardIds.has(card.id)).toBe(false);
    expect(card.board_id).toBe(copiedBoard.id);
    expect(card.rev).toBe(1);
  }
  const copyFrame = detail.cards.find(
    (card) => card.kind === "frame" && card.body.text === "Column",
  );
  const copySticky = detail.cards.find((card) => card.kind === "sticky");
  const copyNote = detail.cards.find(
    (card) => card.kind === "note" && card.body.text === "Edge target",
  );
  const copyPortal = detail.cards.find((card) => card.kind === "portal");
  const copyImage = detail.cards.find((card) => card.kind === "image");
  const copyDiagram = detail.cards.find((card) => card.kind === "diagram");
  const copyChart = detail.cards.find((card) => card.kind === "chart");
  if (
    !copyFrame ||
    !copySticky ||
    !copyNote ||
    !copyPortal ||
    !copyImage ||
    !copyDiagram ||
    !copyChart
  ) {
    throw new Error("Expected copied cards of each kind");
  }
  expect(copyFrame).toMatchObject({
    x: 40,
    y: 80,
    w: 420,
    h: 300,
    rot: 1,
    style: { tone: "warm" },
  });
  expect(copySticky).toMatchObject({
    body: { text: "Tracked task" },
    x: 100,
    y: 150,
    w: 220,
    h: 140,
    rot: -4,
    status: "in progress",
    tags: ["ui", "polish"],
    source_paths: ["src/app.ts"],
    verified_commit: "abc1234",
    style: { accent: "blue" },
    parent_id: copyFrame.id,
  });
  expect(copyNote).toMatchObject({
    body: { text: "Edge target" },
    rot: 2,
    style: { tone: "cool" },
  });
  expect(copyPortal).toMatchObject({
    body: { text: "Open target", target_board_id: target.body.board.id },
  });
  expect(copyImage).toMatchObject({
    body: { text: "Screenshot caption", asset_id: asset.id, filename: "shot.png" },
    rot: 5,
    style: { tone: "cool" },
  });
  expect(copyDiagram.id).toBeDefined();
  expect(copyChart.id).toBeDefined();

  expect(detail.edges).toHaveLength(1);
  const copiedEdge = detail.edges[0];
  if (!copiedEdge) throw new Error("Expected copied edge");
  expect(copiedEdge).toMatchObject({
    board_id: copiedBoard.id,
    from_id: copySticky.id,
    to_id: copyNote.id,
    label: "blocks",
    style: { line: "dashed", arrow: "both" },
    meta: {},
    rev: 1,
  });
  expect(copiedEdge.id).not.toBe(sourceEdge.id);

  const dbState = await withDb(garden.dbPath, (db) => ({
    diagrams: db
      .query<
        {
          id: string;
          node_id: string;
          diagram_type: string;
          source_lang: string;
          source_text: string;
          source_hash: string;
          graph_json: string;
          theme_json: string;
          rev: number;
        },
        [string]
      >(
        `SELECT id, node_id, diagram_type, source_lang, source_text, source_hash,
                graph_json, theme_json, rev
           FROM diagrams WHERE node_id IN (SELECT id FROM nodes WHERE board_id = ?)`,
      )
      .all(copiedBoard.id),
    chart: db
      .query<{ body_json: string; style_json: string }, [string]>(
        "SELECT body_json, style_json FROM nodes WHERE board_id = ? AND kind = 'chart'",
      )
      .get(copiedBoard.id),
    assets: db
      .query<{ count: number; total: number }, []>(
        "SELECT COUNT(*) AS count, COALESCE(SUM(length(bytes)), 0) AS total FROM assets",
      )
      .get(),
  }));
  expect(dbState.diagrams).toHaveLength(1);
  const copiedDiagram = dbState.diagrams[0];
  if (!copiedDiagram) throw new Error("Expected copied diagram row");
  expect(copiedDiagram.id).not.toBe("seed-diagram-row");
  expect(copiedDiagram.node_id).toBe(copyDiagram.id);
  expect(copiedDiagram).toMatchObject({
    diagram_type: "flowchart",
    source_lang: "mermaid",
    source_text: DIAGRAM_SOURCE,
    source_hash: "hash-1",
    graph_json: DIAGRAM_GRAPH,
    theme_json: DIAGRAM_THEME,
    rev: 1,
  });
  expect(dbState.chart).toEqual({ body_json: CHART_BODY, style_json: "{}" });
  expect(dbState.assets).toEqual({ count: 1, total: pngBytes.length });

  const assetResponse = await fetch(`http://127.0.0.1:${open.port}/api/assets/${asset.id}`, {
    headers: { authorization: `Bearer ${open.token}` },
  });
  expect(assetResponse.status).toBe(200);
  expect(Array.from(new Uint8Array(await assetResponse.arrayBuffer()))).toEqual(
    Array.from(pngBytes),
  );
});

test("keeps saved templates isolated from later Board edits and persists them across restart", async () => {
  const garden = ws.initGarden("alpha");
  let open = await ws.open("alpha");
  const source = await createBoard(open, garden.id, {
    type: "plan",
    space: "work",
    title: "Source board",
  });
  expect(source.status).toBe(201);
  const sourceId = source.body.board.id;
  const [sticky, noteCard] = await createCards(open, sourceId, [
    {
      kind: "sticky",
      body: { text: "Original task" },
      x: 100,
      y: 120,
      status: "todo",
      tags: ["keep"],
    },
    { kind: "note", body: { text: "Original note" }, x: 420, y: 120 },
  ]);
  if (!sticky || !noteCard) throw new Error("Expected source cards");
  const edgeResponse = await ws.api<{ edges: EdgeDto[] }>(open, `/api/boards/${sourceId}/edges`, {
    method: "POST",
    body: { edges: [{ from_id: sticky.id, to_id: noteCard.id, label: "needs" }] },
  });
  expect(edgeResponse.status).toBe(201);

  const saved = await saveTemplate(open, sourceId, { name: "Stable layout" });
  expect(saved.status).toBe(201);
  const templateId = saved.body.template.id;

  // Later edits to the source Board must not change the snapshot.
  const editedSource = await ws.api<{ card: CardDto }>(open, `/api/cards/${sticky.id}`, {
    method: "PATCH",
    body: { patch: { body: { text: "Changed source" } }, expected_rev: sticky.rev },
  });
  expect(editedSource.status).toBe(200);
  const deletedNote = await ws.api<{ ok: boolean }>(
    open,
    `/api/cards/${noteCard.id}?expected_rev=${noteCard.rev}`,
    {
      method: "DELETE",
    },
  );
  expect(deletedNote.status).toBe(200);
  const added = await createCards(open, sourceId, [
    { kind: "sticky", body: { text: "Added later" } },
  ]);
  expect(added).toHaveLength(1);

  const byName = await createBoard(open, garden.id, { template: "Stable layout" });
  expect(byName.status).toBe(201);
  expect(byName.body.board).toMatchObject({
    space: "work",
    type: "plan",
    title: "Stable layout",
    temporary: false,
    card_count: 2,
  });
  expect(typeof byName.body.change_rev).toBe("number");
  const logged = await ws.api<{
    changes: Array<{
      op: string;
      board_id: string | null;
      patch: { items: Array<{ type: string; id: string }> };
    }>;
  }>(open, `/api/gardens/${garden.id}/changes`);
  const createChange = logged.body.changes.find(
    (change) => change.op === "board.create" && change.board_id === byName.body.board.id,
  );
  expect(createChange?.patch.items.filter((item) => item.type === "card")).toHaveLength(2);
  expect(createChange?.patch.items.filter((item) => item.type === "edge")).toHaveLength(1);
  const firstCopy = await readBoardDetail(open, byName.body.board.id);
  expect(firstCopy.cards.map((card) => card.body.text).sort()).toEqual([
    "Original note",
    "Original task",
  ]);
  const firstSticky = firstCopy.cards.find((card) => card.kind === "sticky");
  const firstNote = firstCopy.cards.find((card) => card.kind === "note");
  if (!firstSticky || !firstNote) throw new Error("Expected copied cards");
  expect(firstSticky).toMatchObject({
    body: { text: "Original task" },
    x: 100,
    y: 120,
    status: "todo",
    tags: ["keep"],
    parent_id: null,
  });
  expect(firstSticky.id).not.toBe(sticky.id);
  expect(firstCopy.edges).toHaveLength(1);
  expect(firstCopy.edges[0]).toMatchObject({
    from_id: firstSticky.id,
    to_id: firstNote.id,
    label: "needs",
    style: { line: "solid", arrow: "forward" },
  });

  // Later edits to a created Board must not change the Template either.
  const copiedEdit = await ws.api<{ card: CardDto }>(open, `/api/cards/${firstSticky.id}`, {
    method: "PATCH",
    body: { patch: { body: { text: "Copy edited" } }, expected_rev: firstSticky.rev },
  });
  expect(copiedEdit.status).toBe(200);

  const secondCopy = await createBoard(open, garden.id, {
    template: templateId,
    space: "brain",
    title: "Brain copy",
  });
  expect(secondCopy.status).toBe(201);
  expect(secondCopy.body.board).toMatchObject({
    space: "brain",
    title: "Brain copy",
    card_count: 2,
  });
  const secondDetail = await readBoardDetail(open, secondCopy.body.board.id);
  expect(secondDetail.cards.find((card) => card.kind === "sticky")?.body.text).toBe(
    "Original task",
  );

  await ws.stopDaemon();
  open = await ws.open("alpha");
  const listed = await ws.api<{ templates: TemplateSummary[] }>(
    open,
    `/api/gardens/${garden.id}/templates`,
  );
  expect(listed.body.templates.find((item) => item.id === templateId)).toMatchObject({
    name: "Stable layout",
    source: "user",
    card_count: 2,
  });

  const afterRestart = await createBoard(open, garden.id, { template: "stable layout" });
  expect(afterRestart.status).toBe(201);
  expect(afterRestart.body.board).toMatchObject({
    title: "Stable layout",
    space: "work",
    type: "plan",
    card_count: 2,
  });
  const persistedCopy = await readBoardDetail(open, afterRestart.body.board.id);
  expect(persistedCopy.cards.map((card) => card.body.text).sort()).toEqual([
    "Original note",
    "Original task",
  ]);
  expect(persistedCopy.edges).toHaveLength(1);
  const keptCopy = await readBoardDetail(open, byName.body.board.id);
  expect(keptCopy.cards.find((card) => card.kind === "sticky")?.body.text).toBe("Copy edited");
});

test("rejects duplicate, reserved and malformed template names and unknown templates", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const board = await createBoard(open, garden.id, {
    type: "plan",
    space: "work",
    title: "Naming board",
  });
  expect(board.status).toBe(201);
  const boardId = board.body.board.id;

  const created = await saveTemplate(open, boardId, { name: "My Layout" });
  expect(created.status).toBe(201);

  for (const [label, body] of [
    ["exact duplicate", { name: "My Layout" }],
    ["case/space duplicate", { name: " my layout " }],
    ["upper duplicate", { name: "MY LAYOUT" }],
    ["built-in id", { name: "plan" }],
    ["built-in name", { name: "Plan" }],
    ["built-in temporary", { name: "temporary" }],
    ["built-in tracker", { name: "Tracker" }],
    ["built-in map", { name: "map" }],
    ["empty name", { name: "" }],
    ["blank name", { name: "   " }],
    ["long name", { name: "x".repeat(81) }],
    ["non-string name", { name: 42 }],
    ["missing name", {}],
    ["null name", { name: null }],
  ] as const) {
    const response = await saveTemplate(open, boardId, body);
    expect(response.status, `${label}: status`).toBe(400);
    expect(response.body.error?.code, `${label}: code`).toBe("invalid");
    expect(response.body.error?.message.length, `${label}: message`).toBeGreaterThan(0);
  }

  const missingBoard = await saveTemplate(open, "missing-board", { name: "Fresh name" });
  expect(missingBoard.status).toBe(404);
  expect(missingBoard.body.error?.code).toBe("not_found");

  const missingGarden = await ws.api<ErrorBody>(open, "/api/gardens/missing-garden/templates");
  expect(missingGarden.status).toBe(404);
  expect(missingGarden.body.error?.code).toBe("not_found");

  const listed = await ws.api<{ templates: TemplateSummary[] }>(
    open,
    `/api/gardens/${garden.id}/templates`,
  );
  expect(
    listed.body.templates.filter((item) => item.source === "user").map((item) => item.name),
  ).toEqual(["My Layout"]);
  expect(listed.body.templates.find((item) => item.id === "plan")?.description).toBe(
    "Goal, milestones, findings and open questions",
  );

  const unknown = await createBoard(open, garden.id, {
    template: "No such template",
    space: "work",
  });
  expect(unknown.status).toBe(400);
  expect(unknown.body.error?.code).toBe("invalid");

  const builtinStillWorks = await createBoard(open, garden.id, {
    template: "plan",
    space: "work",
  });
  expect(builtinStillWorks.status).toBe(201);
  expect(builtinStillWorks.body.cards).toHaveLength(5);

  const lowercase = await createBoard(open, garden.id, { template: "my layout" });
  expect(lowercase.status).toBe(201);
  expect(lowercase.body.board).toMatchObject({
    title: "My Layout",
    type: "plan",
    space: "work",
    card_count: 0,
  });
});
