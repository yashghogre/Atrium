import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type ChangesResult,
  callCreateBoard,
  callCreateEdges,
  callGetBoardOutline,
  callGetContext,
  callGetSubgraph,
  callListBoards,
  callListGardens,
  callReadSkill,
  callTool,
  callValidateBoard,
  connectMcp,
  type McpSession,
  type SkillIndexView,
  type SkillTopicView,
} from "../helpers/mcp";
import {
  type GardenFixture,
  type OpenResult,
  REPO_ROOT,
  TestWorkspace,
} from "../helpers/workspace";

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";
const GIF_B64 = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const PNG_BYTES = Buffer.from(PNG_B64, "base64");
const GIF_BYTES = Buffer.from(GIF_B64, "base64");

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

function listFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full));
    else files.push(full);
  }
  return files.sort();
}

interface SeededDiagram {
  nodeId: string;
  diagramId: string;
  boardId: string;
}

/** Seed a diagram Card and its diagrams row directly; no diagram write tool exists yet. */
function seedDiagram(
  garden: GardenFixture,
  options: {
    title: string;
    diagramType?: string;
    sourceText?: string;
    graph?: { nodes: unknown[]; edges: unknown[] };
    theme?: Record<string, unknown>;
  },
): SeededDiagram {
  const db = new Database(garden.dbPath);
  try {
    const board = db
      .query<{ id: string }, []>("SELECT id FROM boards WHERE space = 'map' LIMIT 1")
      .get();
    if (!board) throw new Error("Expected Map board");
    const nodeId = randomUUID();
    const diagramId = randomUUID();
    const now = new Date().toISOString();
    db.query(
      `INSERT INTO nodes (
         id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json,
         rev, source_paths_json, verified_commit, status, tags_json, updated_by, updated_at
       ) VALUES (?, ?, 'diagram', 40, 40, 320, 240, 0, 1, NULL, ?, '{}', 1, '[]', NULL, NULL, '[]', NULL, ?)`,
    ).run(nodeId, board.id, JSON.stringify({ text: options.title }), now);
    db.query(
      `INSERT INTO diagrams (
         id, node_id, diagram_type, source_lang, source_text, source_hash, graph_json, theme_json, rev
       ) VALUES (?, ?, ?, 'mermaid', ?, '', ?, ?, 1)`,
    ).run(
      diagramId,
      nodeId,
      options.diagramType ?? "flowchart",
      options.sourceText ?? "",
      JSON.stringify(options.graph ?? { nodes: [], edges: [] }),
      JSON.stringify(options.theme ?? {}),
    );
    return { nodeId, diagramId, boardId: board.id };
  } finally {
    db.close();
  }
}

async function boardsViaHttp(ws: TestWorkspace, open: OpenResult) {
  const response = await ws.api<{
    boards: Array<{ id: string; space: string; title: string; rev: number }>;
  }>(open, `/api/gardens/${open.gardenId}/boards`);
  if (response.status !== 200) throw new Error(`boards failed: ${response.status}`);
  return response.body.boards;
}

async function createCardViaHttp(
  ws: TestWorkspace,
  open: OpenResult,
  boardId: string,
  card: Record<string, unknown>,
) {
  const response = await ws.api<{
    cards: Array<{ id: string; rev: number; body: { text?: string; asset_id?: string } }>;
  }>(open, `/api/boards/${boardId}/cards`, { method: "POST", body: { cards: [card] } });
  if (response.status !== 201) {
    throw new Error(`create card failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  const created = response.body.cards[0];
  if (!created) throw new Error("Expected created card");
  return created;
}

async function uploadAssetViaHttp(
  open: OpenResult,
  bytes: Uint8Array,
  mime: string,
  filename: string,
) {
  const response = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${open.gardenId}/assets?filename=${encodeURIComponent(filename)}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${open.token}`, "content-type": mime },
      body: new Blob([bytes as BlobPart]),
    },
  );
  const payload = (await response.json()) as { asset: { id: string } };
  if (!response.ok) throw new Error(`upload failed: ${response.status}`);
  return payload.asset;
}

test("list_gardens lists registered Gardens without a Garden and never creates one", async () => {
  const alpha = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  const folder = path.join(ws.root, "plain-folder");
  mkdirSync(folder, { recursive: true });
  const registryBefore = ws.registry();
  session = await connectMcp(ws, { cwd: folder });

  const listed = await callListGardens(session);
  expect(listed.isError).toBe(false);
  const gardens = listed.result?.gardens ?? [];
  expect(gardens).toHaveLength(2);
  const byId = new Map(gardens.map((garden) => [garden.id, garden]));
  for (const garden of [alpha, beta]) {
    const view = byId.get(garden.id);
    expect(view).toMatchObject({
      id: garden.id,
      name: garden.name,
      path: garden.dir,
      db_path: garden.dbPath,
      last_opened_at: null,
    });
    expect(typeof view?.created_at).toBe("string");
    expect(Object.keys(view ?? {}).sort()).toEqual([
      "created_at",
      "db_path",
      "id",
      "last_opened_at",
      "name",
      "path",
    ]);
  }
  expect(existsSync(path.join(folder, ".atrium"))).toBe(false);
  expect(existsSync(path.join(folder, "AGENTS.md"))).toBe(false);
  expect(ws.registry()).toEqual(registryBefore);
});

test("list_gardens works when no Garden is registered and creates nothing", async () => {
  const folder = path.join(ws.root, "empty-folder");
  mkdirSync(folder, { recursive: true });
  session = await connectMcp(ws, { cwd: folder });

  const listed = await callListGardens(session);
  expect(listed.isError).toBe(false);
  expect(listed.result?.gardens).toEqual([]);
  expect(existsSync(path.join(folder, ".atrium"))).toBe(false);
  expect(existsSync(path.join(folder, "AGENTS.md"))).toBe(false);
  expect(existsSync(path.join(ws.home, ".atrium", "registry.json"))).toBe(false);
});

test("get_board_outline returns a compact Board map with Frames, counts, diagram summaries and truncated snippets", async () => {
  const garden = ws.initGarden("alpha");
  const seeded = seedDiagram(garden, {
    title: "Architecture overview",
    diagramType: "flowchart",
    graph: {
      nodes: [
        { id: "n1", kind: "box", label: "API" },
        { id: "n2", kind: "box", label: "DB" },
        { id: "n3", kind: "box", label: "Worker" },
      ],
      edges: [
        { id: "e1", from: "n1", to: "n2" },
        { id: "e2", from: "n1", to: "n3" },
      ],
    },
  });
  const beta = ws.initGarden("beta");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  expect(seeded.boardId).toBe(map.id);
  const plan = await callCreateBoard(session, { type: "plan", space: "work", title: "Plan" });
  const planBoard = plan.result?.board;
  if (!planBoard) throw new Error("Expected plan board");

  const longText = `Intro line\n${"A".repeat(400)}UNIQUE_TAIL_MARKER`;
  const created = await callTool<{ cards: Array<{ id: string }> }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      { kind: "frame", body: { text: "Group frame" }, x: 10, y: 20 },
      {
        kind: "note",
        body: { text: longText },
        status: "in progress",
        tags: ["architecture", "review"],
        x: 30,
        y: 40,
        w: 280,
        h: 180,
        rot: 2,
      },
      {
        kind: "chart",
        body: {
          chartType: "bar",
          columns: ["Month", "Users"],
          rows: [
            { label: "Jan", value: 10 },
            { label: "Feb", value: 20 },
          ],
        },
        x: 300,
        y: 40,
      },
      {
        kind: "portal",
        body: { text: "Plan portal", target_board_id: planBoard.id },
        x: 600,
        y: 40,
      },
    ],
  });
  expect(created.isError).toBe(false);
  const [frame, note, chart, portal] = created.result?.cards ?? [];
  if (!frame || !note || !chart || !portal) throw new Error("Expected created cards");
  const member = await callTool<{ cards: Array<{ id: string }> }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "sticky", body: { text: "Member card" }, parent_id: frame.id, x: 40, y: 120 }],
  });
  const sticky = member.result?.cards[0];
  if (!sticky) throw new Error("Expected member card");
  const edges = await callCreateEdges(session, {
    board_id: map.id,
    edges: [
      { from_id: note.id, to_id: sticky.id, label: "explains" },
      { from_id: sticky.id, to_id: chart.id, label: "shows" },
    ],
  });
  expect(edges.isError).toBe(false);

  const outline = await callGetBoardOutline(session, { board_id: map.id });
  expect(outline.isError).toBe(false);
  const result = outline.result;
  if (!result) throw new Error("Expected outline");
  expect(result.garden).toEqual({ id: garden.id, name: garden.name, path: garden.dir });
  expect(Object.keys(result.board).sort()).toEqual([
    "card_count",
    "id",
    "rev",
    "sort_order",
    "space",
    "status",
    "temp_until",
    "temporary",
    "title",
    "type",
    "updated_at",
  ]);
  expect(result.board).toMatchObject({
    id: map.id,
    space: "map",
    type: "map",
    title: "Map",
    card_count: 6,
  });
  expect(result.counts).toEqual({ cards: 6, frames: 1, edges: 2, diagrams: 1 });
  expect(result.edge_count).toBe(2);
  expect(result.frames).toHaveLength(1);
  expect(result.frames[0]).toMatchObject({
    id: frame.id,
    title: "Group frame",
    card_ids: [sticky.id],
  });
  expect(result.diagrams).toEqual([
    {
      id: seeded.diagramId,
      node_id: seeded.nodeId,
      diagram_type: "flowchart",
      source_lang: "mermaid",
      node_count: 3,
      edge_count: 2,
      rev: 1,
    },
  ]);

  const cards = new Map(result.cards.map((card) => [card.id, card]));
  for (const card of result.cards) {
    expect(Object.keys(card).sort()).toEqual([
      "board_id",
      "diagram_id",
      "edge_count",
      "h",
      "id",
      "kind",
      "parent_id",
      "rev",
      "rot",
      "snippet",
      "status",
      "tags",
      "title",
      "w",
      "x",
      "y",
    ]);
    expect("body" in card).toBe(false);
    expect(card.snippet.length).toBeLessThanOrEqual(160);
  }
  const noteCard = cards.get(note.id);
  expect(noteCard).toMatchObject({
    kind: "note",
    title: "Intro line",
    status: "in progress",
    tags: ["architecture", "review"],
    x: 30,
    y: 40,
    w: 280,
    h: 180,
    rot: 2,
    parent_id: null,
    rev: 1,
    diagram_id: null,
    edge_count: { outgoing: 1, incoming: 0, total: 1 },
  });
  expect(noteCard?.snippet.endsWith("…")).toBe(true);
  expect(noteCard?.snippet).not.toContain("UNIQUE_TAIL_MARKER");
  expect(JSON.stringify(result)).not.toContain("UNIQUE_TAIL_MARKER");
  expect(JSON.stringify(result)).not.toContain("A".repeat(200));
  expect(cards.get(sticky.id)).toMatchObject({
    kind: "sticky",
    title: "Member card",
    parent_id: frame.id,
    edge_count: { outgoing: 1, incoming: 1, total: 2 },
  });
  expect(cards.get(frame.id)).toMatchObject({
    kind: "frame",
    title: "Group frame",
    parent_id: null,
    edge_count: { outgoing: 0, incoming: 0, total: 0 },
  });
  expect(cards.get(chart.id)).toMatchObject({
    kind: "chart",
    title: "Month / Users",
    snippet: "2 rows · Jan: 10, Feb: 20",
    edge_count: { outgoing: 0, incoming: 1, total: 1 },
  });
  expect(cards.get(portal.id)).toMatchObject({ kind: "portal", title: "Plan portal" });
  expect(cards.get(seeded.nodeId)).toMatchObject({
    kind: "diagram",
    title: "Architecture overview",
    diagram_id: seeded.diagramId,
  });

  const full = await callTool<{ body: { text: string } }>(session, "get_node", { id: note.id });
  expect(full.result?.body.text).toBe(longText);

  const missing = await callGetBoardOutline(session, { board_id: "missing-board" });
  expect(missing.isError).toBe(true);
  expect(missing.error?.code).toBe("not_found");

  const betaMap = (await callListBoards(session, { garden_id: beta.id })).result?.boards.find(
    (board) => board.space === "map",
  );
  if (!betaMap) throw new Error("Expected beta Map board");
  const cross = await callGetBoardOutline(session, { board_id: betaMap.id });
  expect(cross.isError).toBe(true);
  expect(cross.error?.code).toBe("not_found");
  const explicit = await callGetBoardOutline(session, {
    board_id: betaMap.id,
    garden_id: beta.id,
  });
  expect(explicit.isError).toBe(false);
  expect(explicit.result?.garden.id).toBe(beta.id);
  expect(explicit.result?.board.id).toBe(betaMap.id);
});

test("get_node returns full Card content, metadata, media, diagram graph, links and Garden scope", async () => {
  const garden = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  writeFileSync(path.join(garden.dir, "shot.png"), PNG_BYTES);
  const seeded = seedDiagram(garden, {
    title: "Flow",
    diagramType: "architecture",
    sourceText: "flowchart LR\n  n1 --> n2",
    graph: {
      nodes: [
        { id: "n1", kind: "box", label: "API" },
        { id: "n2", kind: "box", label: "DB" },
      ],
      edges: [{ id: "e1", from: "n1", to: "n2", label: "reads" }],
    },
    theme: { preset: "pastel" },
  });
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const plan = await callCreateBoard(session, { type: "plan", space: "work", title: "Plan" });
  const planBoard = plan.result?.board;
  if (!planBoard) throw new Error("Expected plan board");

  const created = await callTool<{ cards: Array<{ id: string }> }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      {
        kind: "image",
        file_path: "shot.png",
        caption: "Shot caption",
        status: "todo",
        tags: ["media"],
        source_paths: ["src/shot.ts"],
        verified_commit: "abc1234",
        x: 10,
        y: 20,
        rot: 3,
        style: { source: "agent" },
      },
      {
        kind: "chart",
        body: {
          chartType: "pie",
          columns: ["Slice", "Share"],
          rows: [
            { label: "A", value: 60 },
            { label: "B", value: 40 },
          ],
        },
        status: "in progress",
        tags: ["chart"],
      },
      { kind: "frame", body: { text: "Frame" } },
      { kind: "portal", body: { text: "Open plan", target_board_id: planBoard.id } },
    ],
  });
  expect(created.isError).toBe(false);
  const [image, chart, frame, portal] = created.result?.cards ?? [];
  if (!image || !chart || !frame || !portal) throw new Error("Expected cards");
  const memberCreated = await callTool<{ cards: Array<{ id: string }> }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "sticky", body: { text: "Member" }, parent_id: frame.id }],
  });
  const member = memberCreated.result?.cards[0];
  if (!member) throw new Error("Expected member");
  const edgeCreated = await callCreateEdges(session, {
    board_id: map.id,
    edges: [
      {
        from_id: member.id,
        to_id: chart.id,
        label: "feeds",
        style: { line: "dashed", arrow: "back" },
      },
    ],
  });
  const edge = edgeCreated.result?.edges[0];
  if (!edge) throw new Error("Expected edge");

  const imageHash = createHash("sha256").update(PNG_BYTES).digest("hex");
  const imageNode = await callTool<
    Record<string, unknown> & {
      body: { text: string; asset_id: string; filename: string };
      media: Record<string, unknown> | null;
      edges: unknown[];
      backlinks: unknown[];
      neighbours: unknown[];
      diagram: unknown;
    }
  >(session, "get_node", { id: image.id });
  expect(imageNode.isError).toBe(false);
  const imageResult = imageNode.result;
  if (!imageResult) throw new Error("Expected image node");
  expect(Object.keys(imageResult).sort()).toEqual([
    "backlinks",
    "board_id",
    "body",
    "diagram",
    "edges",
    "h",
    "id",
    "kind",
    "media",
    "neighbours",
    "parent_id",
    "rev",
    "rot",
    "source_paths",
    "status",
    "style",
    "tags",
    "updated_at",
    "updated_by",
    "verified_commit",
    "w",
    "x",
    "y",
    "z",
  ]);
  expect(imageResult).toMatchObject({
    id: image.id,
    board_id: map.id,
    kind: "image",
    x: 10,
    y: 20,
    rot: 3,
    style: { source: "agent" },
    status: "todo",
    tags: ["media"],
    source_paths: ["src/shot.ts"],
    verified_commit: "abc1234",
    parent_id: null,
    rev: 1,
    updated_by: "atrium-seam-test",
    body: { text: "Shot caption", asset_id: imageHash, filename: "shot.png" },
    edges: [],
    backlinks: [],
    neighbours: [],
    diagram: null,
  });
  expect(typeof imageResult.updated_at).toBe("string");
  expect(imageResult.media).toMatchObject({
    id: imageHash,
    mime: "image/png",
    size: PNG_BYTES.length,
    width: 2,
    height: 2,
    filename: "shot.png",
  });

  const chartNode = await callTool<{ body: unknown; status: string; tags: string[] }>(
    session,
    "get_node",
    { id: chart.id },
  );
  expect(chartNode.result?.body).toEqual({
    chartType: "pie",
    columns: ["Slice", "Share"],
    rows: [
      { label: "A", value: 60 },
      { label: "B", value: 40 },
    ],
  });
  expect(chartNode.result).toMatchObject({ status: "in progress", tags: ["chart"] });

  const memberNode = await callTool<{
    parent_id: string | null;
    edges: Array<{ id: string; label: string; style: { line: string; arrow: string } }>;
    backlinks: unknown[];
    neighbours: Array<{ id: string }>;
  }>(session, "get_node", { id: member.id });
  expect(memberNode.result?.parent_id).toBe(frame.id);
  expect(memberNode.result?.edges).toHaveLength(1);
  expect(memberNode.result?.edges[0]).toMatchObject({
    id: edge.id,
    label: "feeds",
    style: { line: "dashed", arrow: "back" },
  });
  expect(memberNode.result?.backlinks).toEqual([]);
  expect(memberNode.result?.neighbours.map((item) => item.id)).toEqual([chart.id]);

  const chartLinks = await callTool<{
    backlinks: Array<{ id: string }>;
    neighbours: Array<{ id: string }>;
  }>(session, "get_node", { id: chart.id });
  expect(chartLinks.result?.backlinks.map((item) => item.id)).toEqual([edge.id]);
  expect(chartLinks.result?.neighbours.map((item) => item.id)).toEqual([member.id]);

  const portalNode = await callTool<{ body: { text: string; target_board_id: string | null } }>(
    session,
    "get_node",
    { id: portal.id },
  );
  expect(portalNode.result?.body).toEqual({ text: "Open plan", target_board_id: planBoard.id });

  const diagramNode = await callTool<{ kind: string; diagram: Record<string, unknown> | null }>(
    session,
    "get_node",
    { id: seeded.nodeId },
  );
  expect(diagramNode.result?.kind).toBe("diagram");
  expect(diagramNode.result?.diagram).toEqual({
    id: seeded.diagramId,
    diagram_type: "architecture",
    source_lang: "mermaid",
    source_text: "flowchart LR\n  n1 --> n2",
    graph: {
      nodes: [
        { id: "n1", kind: "box", label: "API" },
        { id: "n2", kind: "box", label: "DB" },
      ],
      edges: [{ id: "e1", from: "n1", to: "n2", label: "reads" }],
    },
    theme: { preset: "pastel" },
    rev: 1,
  });

  // Garden scope: another Garden's Card and Asset are hidden unless garden_id names it.
  const betaOpen = await ws.open("beta");
  const betaMap = (await boardsViaHttp(ws, betaOpen)).find((board) => board.space === "map");
  if (!betaMap) throw new Error("Expected beta Map board");
  const betaAsset = await uploadAssetViaHttp(betaOpen, GIF_BYTES, "image/gif", "beta.gif");
  const betaCard = await createCardViaHttp(ws, betaOpen, betaMap.id, {
    kind: "gif",
    body: { text: "Beta gif", asset_id: betaAsset.id, filename: "beta.gif" },
  });
  const hiddenCard = await callTool(session, "get_node", { id: betaCard.id });
  expect(hiddenCard.isError).toBe(true);
  expect(hiddenCard.error?.code).toBe("not_found");
  const explicitCard = await callTool<{ id: string; media: { id: string } | null }>(
    session,
    "get_node",
    { id: betaCard.id, garden_id: beta.id },
  );
  expect(explicitCard.isError).toBe(false);
  expect(explicitCard.result?.id).toBe(betaCard.id);
  expect(explicitCard.result?.media?.id).toBe(betaAsset.id);
  const hiddenMedia = await callTool(session, "get_media", { asset_id: betaAsset.id });
  expect(hiddenMedia.isError).toBe(true);
  expect(hiddenMedia.error?.code).toBe("not_found");
  const explicitMedia = await callTool<{ id: string }>(session, "get_media", {
    asset_id: betaAsset.id,
    garden_id: beta.id,
  });
  expect(explicitMedia.isError).toBe(false);
  expect(explicitMedia.result?.id).toBe(betaAsset.id);
});

test("get_subgraph follows connected Cards up to depth 2, includes diagram graphs and validates input and scope", async () => {
  const garden = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  const seeded = seedDiagram(garden, {
    title: "Diagram card",
    diagramType: "flowchart",
    graph: {
      nodes: [
        { id: "n1", kind: "box", label: "API" },
        { id: "n2", kind: "box", label: "DB" },
      ],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
    },
  });
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const longText = `Start ${"B".repeat(300)}HIDDEN_SUBGRAPH_TAIL`;
  const created = await callTool<{ cards: Array<{ id: string }> }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      {
        kind: "sticky",
        body: { text: longText },
        status: "todo",
        tags: ["chain"],
        x: 10,
        y: 10,
      },
      { kind: "note", body: { text: "Card B" } },
      { kind: "note", body: { text: "Card C" } },
      { kind: "note", body: { text: "Card D" } },
    ],
  });
  const [a, b, c, d] = created.result?.cards ?? [];
  if (!a || !b || !c || !d) throw new Error("Expected four cards");
  const edges = await callCreateEdges(session, {
    board_id: map.id,
    edges: [
      { from_id: a.id, to_id: b.id, label: "a-b" },
      { from_id: b.id, to_id: c.id, label: "b-c" },
      { from_id: c.id, to_id: d.id, label: "c-d" },
      { from_id: seeded.nodeId, to_id: a.id, label: "diagram-a" },
    ],
  });
  expect(edges.isError).toBe(false);

  const one = await callGetSubgraph(session, { id: a.id });
  expect(one.isError).toBe(false);
  const oneResult = one.result;
  if (!oneResult) throw new Error("Expected subgraph");
  expect(oneResult.garden).toEqual({ id: garden.id, name: garden.name, path: garden.dir });
  expect(oneResult.start_id).toBe(a.id);
  expect(oneResult.depth).toBe(1);
  expect(oneResult.nodes.map((node) => node.id).sort()).toEqual([a.id, b.id, seeded.nodeId].sort());
  expect(oneResult.edges.map((edge) => edge.label).sort()).toEqual(["a-b", "diagram-a"]);
  expect(oneResult.diagrams).toEqual([
    {
      id: seeded.diagramId,
      node_id: seeded.nodeId,
      diagram_type: "flowchart",
      source_lang: "mermaid",
      nodes: [
        { id: "n1", kind: "box", label: "API" },
        { id: "n2", kind: "box", label: "DB" },
      ],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
      rev: 1,
    },
  ]);
  expect(oneResult.counts).toEqual({ nodes: 3, edges: 2, diagrams: 1 });
  for (const node of oneResult.nodes) {
    expect(Object.keys(node).sort()).toEqual([
      "board_id",
      "h",
      "id",
      "kind",
      "parent_id",
      "rev",
      "rot",
      "snippet",
      "status",
      "tags",
      "title",
      "w",
      "x",
      "y",
    ]);
    expect("body" in node).toBe(false);
  }
  const nodeA = oneResult.nodes.find((node) => node.id === a.id);
  expect(nodeA).toMatchObject({ status: "todo", tags: ["chain"], x: 10, y: 10 });
  expect(nodeA?.title.startsWith("Start BBB")).toBe(true);
  expect(nodeA?.title.length).toBe(80);
  expect(nodeA?.title.endsWith("…")).toBe(true);
  expect(nodeA?.snippet.endsWith("…")).toBe(true);
  expect(JSON.stringify(oneResult)).not.toContain("HIDDEN_SUBGRAPH_TAIL");
  expect(JSON.stringify(oneResult)).not.toContain("B".repeat(200));

  const two = await callGetSubgraph(session, { id: a.id, depth: 2 });
  expect(two.isError).toBe(false);
  expect(two.result?.depth).toBe(2);
  expect(two.result?.nodes.map((node) => node.id).sort()).toEqual(
    [a.id, b.id, c.id, seeded.nodeId].sort(),
  );
  expect(two.result?.edges.map((edge) => edge.label).sort()).toEqual(["a-b", "b-c", "diagram-a"]);
  expect(two.result?.counts).toEqual({ nodes: 4, edges: 3, diagrams: 1 });

  const fromB = await callGetSubgraph(session, { id: b.id, depth: 2 });
  expect(fromB.result?.nodes.map((node) => node.id).sort()).toEqual(
    [a.id, b.id, c.id, d.id, seeded.nodeId].sort(),
  );
  expect(fromB.result?.edges.map((edge) => edge.label).sort()).toEqual([
    "a-b",
    "b-c",
    "c-d",
    "diagram-a",
  ]);

  for (const depth of [0, 3, 1.5, "2", null]) {
    const bad = await callTool(session, "get_subgraph", { id: a.id, depth });
    expect(bad.isError, `depth ${String(depth)}`).toBe(true);
    expect(bad.error?.code, `depth ${String(depth)} code`).toBe("invalid");
    expect(bad.error?.message).toContain("depth");
  }
  const missing = await callGetSubgraph(session, { id: "missing-card" });
  expect(missing.isError).toBe(true);
  expect(missing.error?.code).toBe("not_found");

  const betaOpen = await ws.open("beta");
  const betaMap = (await boardsViaHttp(ws, betaOpen)).find((board) => board.space === "map");
  if (!betaMap) throw new Error("Expected beta Map board");
  const betaCard = await createCardViaHttp(ws, betaOpen, betaMap.id, {
    kind: "sticky",
    body: { text: "Beta card" },
  });
  const hidden = await callGetSubgraph(session, { id: betaCard.id });
  expect(hidden.isError).toBe(true);
  expect(hidden.error?.code).toBe("not_found");
  const explicit = await callGetSubgraph(session, {
    id: betaCard.id,
    garden_id: beta.id,
  });
  expect(explicit.isError).toBe(false);
  expect(explicit.result?.nodes.map((node) => node.id)).toEqual([betaCard.id]);

  const open = await ws.open("alpha");
  const badHttp = await ws.api<{ error?: { code?: string } }>(
    open,
    `/api/gardens/${garden.id}/cards/${a.id}/subgraph?depth=3`,
  );
  expect(badHttp.status).toBe(400);
  expect(badHttp.body.error?.code).toBe("invalid");
});

test("get_context reflects live UI context updates without writing Garden data and falls back when absent", async () => {
  const garden = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  const open = await ws.open("alpha");
  const map = (await boardsViaHttp(ws, open)).find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  session = await connectMcp(ws, { cwd: garden.dir });

  const fallback = await callGetContext(session);
  expect(fallback.isError).toBe(false);
  expect(fallback.result).toMatchObject({
    garden: { id: garden.id, name: garden.name, path: garden.dir },
    source: "fallback",
    active_board: { id: map.id, space: "map", title: "Map" },
    selected_cards: [],
    selected_diagram_id: null,
    selected_diagram_node_ids: [],
    camera: { x: 0, y: 0, z: 1 },
    recent_changes: [],
    latest_rev: 0,
    updated_at: null,
  });

  const plan = await callCreateBoard(session, { type: "plan", space: "work", title: "Plan" });
  const planBoard = plan.result?.board;
  if (!planBoard) throw new Error("Expected plan board");
  const planCard = await callTool<{ cards: Array<{ id: string }> }>(session, "create_nodes", {
    board_id: planBoard.id,
    nodes: [{ kind: "note", body: { text: "Plan note" } }],
  });
  const mapCard = await callTool<{ cards: Array<{ id: string; rev: number }> }>(
    session,
    "create_nodes",
    {
      board_id: map.id,
      nodes: [{ kind: "sticky", body: { text: "Map sticky" }, status: "todo", tags: ["focus"] }],
    },
  );
  const mapCardId = mapCard.result?.cards[0]?.id;
  if (!mapCardId) throw new Error("Expected map card");
  const planCardId = planCard.result?.cards[0]?.id;
  if (!planCardId) throw new Error("Expected plan card");

  const withChanges = await callGetContext(session);
  expect(withChanges.result?.source).toBe("fallback");
  expect(withChanges.result?.active_board?.id).toBe(map.id);
  expect(withChanges.result?.recent_changes.map((change) => change.op)).toEqual([
    "board.create",
    "cards.create",
    "cards.create",
  ]);
  for (const change of withChanges.result?.recent_changes ?? []) {
    expect(Object.keys(change).sort()).toEqual([
      "actor",
      "actor_kind",
      "board_id",
      "created_at",
      "node_id",
      "op",
      "rev",
      "summary",
    ]);
    expect(change.actor).toBe("atrium-seam-test");
    expect(change.actor_kind).toBe("agent");
    expect(typeof change.summary).toBe("string");
  }
  expect(withChanges.result?.latest_rev).toBe(withChanges.result?.recent_changes.at(-1)?.rev ?? -1);

  const requested = await callGetContext(session, { board_id: planBoard.id });
  expect(requested.result).toMatchObject({
    source: "fallback",
    active_board: { id: planBoard.id },
    selected_cards: [],
    camera: { x: 0, y: 0, z: 1 },
  });
  const missingBoard = await callGetContext(session, { board_id: "missing-board" });
  expect(missingBoard.isError).toBe(true);
  expect(missingBoard.error?.code).toBe("not_found");

  const betaOpen = await ws.open("beta");
  const betaMap = (await boardsViaHttp(ws, betaOpen)).find((board) => board.space === "map");
  if (!betaMap) throw new Error("Expected beta Map board");
  const crossBoard = await callGetContext(session, { board_id: betaMap.id });
  expect(crossBoard.isError).toBe(true);
  expect(crossBoard.error?.code).toBe("not_found");

  const registryBefore = ws.registry();
  const beforeBoards = await callListBoards(session);
  const beforeChanges = await callTool<ChangesResult>(session, "changes_since", {});
  const beforeFiles = listFiles(garden.dir);
  const put = await ws.api<{
    ok: boolean;
    context: {
      board_id: string;
      selected_card_ids: string[];
      selected_diagram_node_ids: string[];
      selected_diagram_id: string | null;
      camera: { x: number; y: number; z: number };
      updated_at: string;
    };
  }>(open, `/api/gardens/${garden.id}/context`, {
    method: "PUT",
    body: {
      board_id: map.id,
      selected_card_ids: [mapCardId, "missing-card"],
      selected_diagram_node_ids: ["n1", "n2"],
      selected_diagram_id: "diagram-1",
      camera: { x: 12.5, y: -8, z: 1.5 },
    },
  });
  expect(put.status).toBe(200);
  expect(put.body.ok).toBe(true);
  expect(put.body.context).toMatchObject({
    board_id: map.id,
    selected_card_ids: [mapCardId, "missing-card"],
    selected_diagram_node_ids: ["n1", "n2"],
    selected_diagram_id: "diagram-1",
    camera: { x: 12.5, y: -8, z: 1.5 },
  });
  expect(typeof put.body.context.updated_at).toBe("string");

  const live = await callGetContext(session);
  expect(live.result).toMatchObject({
    source: "ui",
    active_board: { id: map.id },
    selected_cards: [
      {
        id: mapCardId,
        board_id: map.id,
        kind: "sticky",
        title: "Map sticky",
        snippet: "Map sticky",
        status: "todo",
        tags: ["focus"],
        rev: 1,
      },
    ],
    selected_diagram_id: "diagram-1",
    selected_diagram_node_ids: ["n1", "n2"],
    camera: { x: 12.5, y: -8, z: 1.5 },
    updated_at: put.body.context.updated_at,
  });
  expect(live.result?.selected_cards).toHaveLength(1);

  const otherBoard = await callGetContext(session, { board_id: planBoard.id });
  expect(otherBoard.result).toMatchObject({
    source: "fallback",
    active_board: { id: planBoard.id },
    selected_cards: [],
    selected_diagram_id: null,
    selected_diagram_node_ids: [],
    camera: { x: 0, y: 0, z: 1 },
  });
  const sameBoard = await callGetContext(session, { board_id: map.id });
  expect(sameBoard.result?.source).toBe("ui");
  expect(sameBoard.result?.selected_cards.map((card) => card.id)).toEqual([mapCardId]);

  const betaContext = await callGetContext(session, { garden_id: beta.id });
  expect(betaContext.result?.source).toBe("fallback");
  expect(betaContext.result?.garden.id).toBe(beta.id);
  expect(betaContext.result?.selected_cards).toEqual([]);

  // Context updates are daemon memory only: no revisions, change rows, files or registry changes.
  const afterBoards = await callListBoards(session);
  expect(afterBoards.result?.boards.map((board) => [board.id, board.rev])).toEqual(
    beforeBoards.result?.boards.map((board) => [board.id, board.rev]),
  );
  const afterChanges = await callTool<ChangesResult>(session, "changes_since", {});
  expect(afterChanges.result?.latest_rev).toBe(beforeChanges.result?.latest_rev);
  expect(afterChanges.result?.changes.length).toBe(beforeChanges.result?.changes.length);
  const afterCard = await callTool<{ rev: number }>(session, "get_node", { id: mapCardId });
  expect(afterCard.result?.rev).toBe(1);
  expect(listFiles(garden.dir)).toEqual(beforeFiles);
  expect(ws.registry()).toEqual(registryBefore);

  const invalidCamera = await ws.api<{ error?: { code?: string } }>(
    open,
    `/api/gardens/${garden.id}/context`,
    { method: "PUT", body: { camera: { x: 0, y: 0, z: 0 } } },
  );
  expect(invalidCamera.status).toBe(400);
  expect(invalidCamera.body.error?.code).toBe("invalid");
  const invalidSelection = await ws.api<{ error?: { code?: string } }>(
    open,
    `/api/gardens/${garden.id}/context`,
    { method: "PUT", body: { selected_card_ids: "nope" } },
  );
  expect(invalidSelection.status).toBe(400);
  expect(invalidSelection.body.error?.code).toBe("invalid");
  const unknownGarden = await ws.api<{ error?: { code?: string } }>(
    open,
    "/api/gardens/not-a-garden/context",
    { method: "PUT", body: {} },
  );
  expect(unknownGarden.status).toBe(404);
  expect(unknownGarden.body.error?.code).toBe("not_found");
  const unauthorized = await ws.api<{ error?: { code?: string } }>(
    open,
    `/api/gardens/${garden.id}/context`,
    { method: "PUT", token: null, body: {} },
  );
  expect(unauthorized.status).toBe(401);
  const unauthorizedRead = await ws.api<{ error?: { code?: string } }>(
    open,
    `/api/gardens/${garden.id}/context`,
    { token: null },
  );
  expect(unauthorizedRead.status).toBe(401);
});

test("changes_since filters by revision and Board inside one Garden and returns structured errors", async () => {
  const garden = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const plan = await callCreateBoard(session, { type: "plan", space: "work", title: "Plan" });
  const planBoard = plan.result?.board;
  if (!planBoard) throw new Error("Expected plan board");
  const mapCard = await callTool<{ cards: Array<{ id: string; rev: number }> }>(
    session,
    "create_nodes",
    { board_id: map.id, nodes: [{ kind: "sticky", body: { text: "Map card" } }] },
  );
  const planCard = await callTool<{ cards: Array<{ id: string; rev: number }> }>(
    session,
    "create_nodes",
    { board_id: planBoard.id, nodes: [{ kind: "note", body: { text: "Plan card" } }] },
  );
  const mapCardId = mapCard.result?.cards[0]?.id;
  const planCardId = planCard.result?.cards[0]?.id;
  if (!mapCardId || !planCardId) throw new Error("Expected cards");
  const updated = await callTool(session, "update_nodes", {
    nodes: [{ id: mapCardId, patch: { body: { text: "Map card edited" } }, expected_rev: 1 }],
  });
  expect(updated.isError).toBe(false);

  const all = await callTool<ChangesResult>(session, "changes_since", {});
  expect(all.isError).toBe(false);
  const changes = all.result?.changes ?? [];
  expect(changes.map((change) => change.op)).toEqual([
    "board.create",
    "cards.create",
    "cards.create",
    "cards.update",
  ]);
  for (const change of changes) {
    expect(Object.keys(change).sort()).toEqual([
      "actor",
      "actor_kind",
      "board_id",
      "created_at",
      "node_id",
      "op",
      "patch",
      "rev",
      "reverted_by_rev",
    ]);
    expect(change.actor).toBe("atrium-seam-test");
    expect(change.actor_kind).toBe("agent");
    expect(typeof change.created_at).toBe("string");
    expect(typeof change.patch.summary).toBe("string");
    expect(Array.isArray(change.patch.items)).toBe(true);
    expect(Array.isArray(change.patch.orders)).toBe(true);
  }
  expect(all.result?.latest_rev).toBe(changes.at(-1)?.rev ?? -1);
  const firstRev = changes[0]?.rev ?? 0;
  const since = await callTool<ChangesResult>(session, "changes_since", { rev: firstRev });
  expect(since.result?.changes.map((change) => change.rev)).toEqual(
    changes.slice(1).map((change) => change.rev),
  );

  const planOnly = await callTool<ChangesResult>(session, "changes_since", {
    rev: 0,
    board_id: planBoard.id,
  });
  expect(planOnly.result?.changes.map((change) => change.op)).toEqual([
    "board.create",
    "cards.create",
  ]);
  expect(planOnly.result?.changes.every((change) => change.board_id === planBoard.id)).toBe(true);
  const mapOnly = await callTool<ChangesResult>(session, "changes_since", {
    rev: 0,
    board_id: map.id,
  });
  expect(mapOnly.result?.changes.map((change) => change.op)).toEqual([
    "cards.create",
    "cards.update",
  ]);
  expect(mapOnly.result?.changes.every((change) => change.board_id === map.id)).toBe(true);

  // Another Garden's changes never appear unless garden_id names it.
  const betaOpen = await ws.open("beta");
  const betaMap = (await boardsViaHttp(ws, betaOpen)).find((board) => board.space === "map");
  if (!betaMap) throw new Error("Expected beta Map board");
  const betaCard = await createCardViaHttp(ws, betaOpen, betaMap.id, {
    kind: "sticky",
    body: { text: "Beta card" },
  });
  const alphaAll = await callTool<ChangesResult>(session, "changes_since", {});
  expect(alphaAll.result?.latest_rev).toBe(all.result?.latest_rev);
  expect(alphaAll.result?.changes.some((change) => change.board_id === betaMap.id)).toBe(false);
  const alphaBetaBoard = await callTool<ChangesResult>(session, "changes_since", {
    rev: 0,
    board_id: betaMap.id,
  });
  expect(alphaBetaBoard.result?.changes).toEqual([]);
  expect(alphaBetaBoard.result?.latest_rev).toBe(all.result?.latest_rev);
  const betaChanges = await callTool<ChangesResult>(session, "changes_since", {
    rev: 0,
    garden_id: beta.id,
  });
  expect(betaChanges.result?.changes.map((change) => change.op)).toEqual(["cards.create"]);
  expect(betaChanges.result?.changes[0]).toMatchObject({
    board_id: betaMap.id,
    node_id: betaCard.id,
    actor: "person",
    actor_kind: "person",
  });

  for (const rev of [-1, 1.5, "1", null]) {
    const bad = await callTool(session, "changes_since", { rev });
    expect(bad.isError, `rev ${String(rev)}`).toBe(true);
    expect(bad.error?.code, `rev ${String(rev)} code`).toBe("invalid");
  }
  const missingGarden = await callTool(session, "changes_since", { garden_id: "not-a-garden" });
  expect(missingGarden.isError).toBe(true);
  expect(missingGarden.error?.code).toBe("not_found");
});

test("read_skill returns an index and topics matching MCP resources and bundled skill files", async () => {
  const folder = path.join(ws.root, "plain-folder");
  mkdirSync(folder, { recursive: true });
  session = await connectMcp(ws, { cwd: folder });

  const indexOutcome = await callReadSkill(session);
  expect(indexOutcome.isError).toBe(false);
  const index = indexOutcome.result as SkillIndexView;
  expect(index.name).toBe("atrium");
  expect(index.description.length).toBeGreaterThan(0);
  expect(index.uri).toBe("atrium://skill/SKILL.md");
  expect(index.topics.map((topic) => topic.id)).toEqual([
    "overview",
    "board-rules",
    "templates",
    "recipes",
    "review",
    "schema",
  ]);
  const files: Record<string, string> = {
    overview: "SKILL.md",
    "board-rules": "board-rules.md",
    templates: "templates.md",
    recipes: "recipes.md",
    review: "review.md",
    schema: "schema.md",
  };
  const contents = new Map<string, string>();
  for (const topic of index.topics) {
    const file = files[topic.id];
    if (!file) throw new Error(`Unexpected topic ${topic.id}`);
    const expected = readFileSync(path.join(REPO_ROOT, "packages/skill", file), "utf8");
    contents.set(topic.id, expected);
    expect(topic.uri).toBe(`atrium://skill/${file}`);
    const outcome = await callReadSkill(session, { topic: topic.id });
    expect(outcome.isError).toBe(false);
    const view = outcome.result as SkillTopicView;
    expect(view).toMatchObject({
      topic: topic.id,
      title: topic.title,
      description: topic.description,
      uri: topic.uri,
      content: expected,
    });
  }
  const rules = contents.get("board-rules") ?? "";
  for (const phrase of ["Frames", "Portals", "Temporary", "status", "source link", "AGENTS.md"]) {
    expect(rules).toContain(phrase);
  }
  const templates = contents.get("templates") ?? "";
  for (const phrase of [
    "Brain",
    "Plan",
    "Research",
    "Decision",
    "Tracker",
    "Temporary",
    "User-saved Templates",
  ]) {
    expect(templates).toContain(phrase);
  }
  const recipes = contents.get("recipes") ?? "";
  for (const phrase of [
    "list_boards",
    "get_board_outline",
    "get_context",
    "get_node",
    "changes_since",
    "expected_rev",
    "stale_rev",
    "source link",
    "Review recipe",
    'read_skill("review")',
    "AGENTS.md",
  ]) {
    expect(recipes).toContain(phrase);
  }
  const review = contents.get("review") ?? "";
  for (const phrase of [
    "validate_board",
    "docs/adr/",
    "source_paths",
    "verified_commit",
    "status",
    "tags",
    "create_nodes",
    "never auto-fixes",
    "broken_edge",
    "broken_diagram_edge",
    "missing_icon",
    "missing_shape",
    "dangling_source_path",
    "stale_verified_commit",
    "layout_overlap",
    "AGENTS.md",
  ]) {
    expect(review).toContain(phrase);
  }
  const schema = contents.get("schema") ?? "";
  for (const phrase of [
    "get_board_outline",
    "get_context",
    "get_subgraph",
    "read_skill",
    "validate_board",
    "atrium://skill/review.md",
    "atrium://skill/",
  ]) {
    expect(schema).toContain(phrase);
  }

  const resources = await session.client.listResources();
  const byUri = new Map(resources.resources.map((resource) => [resource.uri, resource]));
  for (const topic of index.topics) {
    const resource = byUri.get(topic.uri);
    expect(resource, `resource ${topic.uri}`).toBeDefined();
    expect(resource?.mimeType).toBe("text/markdown");
    const read = await session.client.readResource({ uri: topic.uri });
    const textBlock = read.contents[0] as
      | { uri?: string; mimeType?: string; text?: string }
      | undefined;
    expect(textBlock?.text).toBe(contents.get(topic.id));
    expect(textBlock?.mimeType).toBe("text/markdown");
  }

  const unknown = await callReadSkill(session, { topic: "not-a-topic" });
  expect(unknown.isError).toBe(true);
  expect(unknown.error?.code).toBe("not_found");
  expect(unknown.error?.message).toContain("board-rules");
  expect(existsSync(path.join(folder, ".atrium"))).toBe(false);
  expect(existsSync(path.join(folder, "AGENTS.md"))).toBe(false);
});

test("read tools never create or modify Garden data, files or AGENTS.md", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const created = await callTool<{ cards: Array<{ id: string }> }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "note", body: { text: "Read-only target" }, status: "todo", tags: ["read"] }],
  });
  const card = created.result?.cards[0];
  if (!card) throw new Error("Expected card");
  // Warm up every read once so SQLite WAL files exist before snapshotting.
  await callGetBoardOutline(session, { board_id: map.id });
  await callGetContext(session);
  await callGetSubgraph(session, { id: card.id });
  await callTool(session, "get_node", { id: card.id });
  await callTool(session, "search", { query: "Read-only" });
  await callReadSkill(session);

  const registryBefore = ws.registry();
  const filesBefore = listFiles(garden.dir);
  const boardsBefore = await callListBoards(session);
  const changesBefore = await callTool<ChangesResult>(session, "changes_since", {});
  const nodeBefore = await callTool<{ rev: number; updated_at: string }>(session, "get_node", {
    id: card.id,
  });

  const reads = [
    await callListGardens(session),
    await callListBoards(session),
    await callGetBoardOutline(session, { board_id: map.id }),
    await callGetContext(session),
    await callGetSubgraph(session, { id: card.id, depth: 2 }),
    await callTool(session, "get_node", { id: card.id }),
    await callTool(session, "changes_since", {}),
    await callTool(session, "search", { query: "Read-only" }),
    await callReadSkill(session),
    await callReadSkill(session, { topic: "recipes" }),
    await callReadSkill(session, { topic: "review" }),
    await callValidateBoard(session, { board_id: map.id }),
  ];
  for (const read of reads) expect(read.isError).toBe(false);

  expect(ws.registry()).toEqual(registryBefore);
  expect(listFiles(garden.dir)).toEqual(filesBefore);
  expect(listFiles(garden.dir).some((file) => path.basename(file) === "AGENTS.md")).toBe(false);
  const boardsAfter = await callListBoards(session);
  expect(
    boardsAfter.result?.boards.map((board) => [board.id, board.rev, board.card_count]),
  ).toEqual(boardsBefore.result?.boards.map((board) => [board.id, board.rev, board.card_count]));
  const changesAfter = await callTool<ChangesResult>(session, "changes_since", {});
  expect(changesAfter.result?.latest_rev).toBe(changesBefore.result?.latest_rev);
  expect(changesAfter.result?.changes.length).toBe(changesBefore.result?.changes.length);
  const nodeAfter = await callTool<{ rev: number; updated_at: string }>(session, "get_node", {
    id: card.id,
  });
  expect(nodeAfter.result).toMatchObject({
    rev: nodeBefore.result?.rev,
    updated_at: nodeBefore.result?.updated_at,
  });

  // Outside a Garden, reads return not_found and never create .atrium or AGENTS.md.
  const folder = path.join(ws.root, "outside");
  mkdirSync(folder, { recursive: true });
  const outside = await connectMcp(ws, { cwd: folder });
  try {
    const boards = await callListBoards(outside);
    expect(boards.isError).toBe(true);
    expect(boards.error?.code).toBe("not_found");
    const outline = await callGetBoardOutline(outside, { board_id: map.id });
    expect(outline.isError).toBe(true);
    expect(outline.error?.code).toBe("not_found");
    const context = await callGetContext(outside);
    expect(context.isError).toBe(true);
    expect(context.error?.code).toBe("not_found");
    const subgraph = await callGetSubgraph(outside, { id: card.id });
    expect(subgraph.isError).toBe(true);
    expect(subgraph.error?.code).toBe("not_found");
    const node = await callTool(outside, "get_node", { id: card.id });
    expect(node.isError).toBe(true);
    expect(node.error?.code).toBe("not_found");
    const skill = await callReadSkill(outside);
    expect(skill.isError).toBe(false);
    expect(existsSync(path.join(folder, ".atrium"))).toBe(false);
    expect(existsSync(path.join(folder, "AGENTS.md"))).toBe(false);
  } finally {
    await outside.close();
  }
});
