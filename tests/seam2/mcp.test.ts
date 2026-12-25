import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  callCreateBoard,
  callCreateEdges,
  callDeleteEdges,
  callListBoards,
  callTool,
  callUpdateBoard,
  connectMcp,
  type McpSession,
} from "../helpers/mcp";
import { type GardenFixture, TestWorkspace } from "../helpers/workspace";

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

function expectMapAndInbox(
  result: Awaited<ReturnType<typeof callListBoards>>,
  garden: GardenFixture,
) {
  expect(result.isError).toBe(false);
  expect(result.result?.garden).toEqual({ id: garden.id, name: garden.name, path: garden.dir });
  const boards = result.result?.boards ?? [];
  expect(boards).toHaveLength(2);
  const map = boards.find((board) => board.space === "map");
  const inbox = boards.find((board) => board.space === "inbox");
  expect(map).toMatchObject({
    space: "map",
    type: "map",
    title: "Map",
    status: "active",
    temporary: false,
    temp_until: null,
    sort_order: 0,
    rev: 1,
    card_count: 0,
  });
  expect(inbox).toMatchObject({
    space: "inbox",
    type: "inbox",
    title: "Inbox",
    status: "active",
    temporary: false,
    temp_until: null,
    sort_order: 0,
    rev: 1,
    card_count: 0,
  });
  expect(typeof map?.id).toBe("string");
  expect(typeof inbox?.id).toBe("string");
  expect(map?.id).not.toBe(inbox?.id);
  for (const board of boards) {
    expect(Object.keys(board).sort()).toEqual([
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
    expect(typeof board.updated_at).toBe("string");
  }
}

test("atrium mcp exposes board, card, media, edge, gif, search, understanding and diagram tools with read/write annotations", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  expect(session.client.getServerVersion()).toMatchObject({ name: "atrium", version: "0.1.0" });
  const tools = await session.client.listTools();
  expect(tools.tools.map((tool) => tool.name)).toEqual([
    "list_boards",
    "create_board",
    "update_board",
    "get_node",
    "create_nodes",
    "update_nodes",
    "get_media",
    "create_edges",
    "delete_edges",
    "search_gifs",
    "cache_gif",
    "search",
    "changes_since",
    "revert_change",
    "list_gardens",
    "get_board_outline",
    "get_context",
    "get_subgraph",
    "read_skill",
    "create_diagram",
    "add_diagram_nodes",
    "update_diagram_nodes",
    "connect_diagram_nodes",
    "delete_diagram_elements",
    "layout_diagram",
    "get_diagram",
    "apply_mermaid",
    "import_mermaid",
    "set_diagram_theme",
    "create_garden",
    "patch_board",
    "delete_nodes",
    "render_png",
    "search_icons",
    "validate_board",
  ]);
  const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));

  const list = byName.get("list_boards");
  expect(list?.annotations?.readOnlyHint).toBe(true);
  expect(Object.keys((list?.inputSchema.properties ?? {}) as Record<string, unknown>)).toEqual([
    "garden_id",
  ]);
  expect(list?.inputSchema.required ?? []).not.toContain("garden_id");

  for (const writeName of ["create_board", "update_board"]) {
    const tool = byName.get(writeName);
    expect(tool?.annotations?.readOnlyHint, `${writeName} readOnlyHint`).toBe(false);
    expect(tool?.annotations?.destructiveHint, `${writeName} destructiveHint`).toBe(false);
  }
  const createProps = Object.keys(
    (byName.get("create_board")?.inputSchema.properties ?? {}) as Record<string, unknown>,
  );
  for (const field of ["type", "template", "space", "order", "temporary", "garden_id"]) {
    expect(createProps, `create_board exposes ${field}`).toContain(field);
  }
  const update = byName.get("update_board");
  expect(update?.inputSchema.required ?? []).toContain("board_id");
  expect(update?.inputSchema.required ?? []).toContain("patch");
  const patchProps = Object.keys(
    ((update?.inputSchema.properties as Record<string, { properties?: Record<string, unknown> }>)
      ?.patch?.properties ?? {}) as Record<string, unknown>,
  );
  for (const field of ["title", "space", "order", "archive", "temporary", "keep"]) {
    expect(patchProps).toContain(field);
  }

  expect(byName.get("get_node")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("create_nodes")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("update_nodes")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("get_node")?.inputSchema.required ?? []).toContain("id");
  expect(byName.get("create_nodes")?.inputSchema.required ?? []).toContain("board_id");
  expect(byName.get("create_nodes")?.inputSchema.required ?? []).toContain("nodes");
  expect(byName.get("update_nodes")?.inputSchema.required ?? []).toContain("nodes");
  expect(byName.get("render_png")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("render_png")?.inputSchema.required ?? []).toContain("target");
  expect(byName.get("get_media")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("get_media")?.inputSchema.required ?? []).toContain("asset_id");
  expect(
    Object.keys((byName.get("get_media")?.inputSchema.properties ?? {}) as Record<string, unknown>),
  ).toEqual(["garden_id", "asset_id"]);
  const search = byName.get("search");
  expect(search?.annotations?.readOnlyHint).toBe(true);
  expect(search?.inputSchema.required ?? []).toContain("query");
  expect(Object.keys((search?.inputSchema.properties ?? {}) as Record<string, unknown>)).toEqual([
    "query",
    "garden_id",
    "board_id",
    "kinds",
    "tags",
    "limit",
  ]);
  expect(byName.get("search_gifs")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("search_gifs")?.inputSchema.required ?? []).toContain("query");
  expect(
    Object.keys(
      (byName.get("search_gifs")?.inputSchema.properties ?? {}) as Record<string, unknown>,
    ),
  ).toEqual(["garden_id", "query", "limit"]);
  expect(byName.get("cache_gif")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("cache_gif")?.annotations?.destructiveHint).toBe(false);
  expect(byName.get("cache_gif")?.inputSchema.required ?? []).toContain("source");
  expect(
    Object.keys((byName.get("cache_gif")?.inputSchema.properties ?? {}) as Record<string, unknown>),
  ).toEqual(["garden_id", "source"]);
  expect(byName.get("changes_since")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("revert_change")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("revert_change")?.annotations?.destructiveHint).toBe(true);

  for (const readName of [
    "list_gardens",
    "get_board_outline",
    "get_context",
    "get_subgraph",
    "read_skill",
  ]) {
    const tool = byName.get(readName);
    expect(tool?.annotations?.readOnlyHint, `${readName} readOnlyHint`).toBe(true);
  }
  expect(byName.get("list_gardens")?.inputSchema.required ?? []).toEqual([]);
  expect(byName.get("get_board_outline")?.inputSchema.required ?? []).toContain("board_id");
  expect(byName.get("get_subgraph")?.inputSchema.required ?? []).toContain("id");
  expect(byName.get("get_context")?.inputSchema.required ?? []).not.toContain("board_id");
  expect(byName.get("read_skill")?.inputSchema.required ?? []).not.toContain("topic");
  expect(byName.get("create_garden")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("create_garden")?.annotations?.destructiveHint).toBe(false);
  expect(byName.get("create_garden")?.inputSchema.required ?? []).toContain("path");
  expect(byName.get("patch_board")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("patch_board")?.annotations?.destructiveHint).toBe(false);
  expect(byName.get("patch_board")?.inputSchema.required ?? []).toContain("board_id");
  expect(byName.get("patch_board")?.inputSchema.required ?? []).toContain("ops");
  expect(byName.get("delete_nodes")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("delete_nodes")?.annotations?.destructiveHint).toBe(true);
  const deleteNodesProps = Object.keys(
    (byName.get("delete_nodes")?.inputSchema.properties ?? {}) as Record<string, unknown>,
  );
  expect(deleteNodesProps).toContain("nodes");
  expect(deleteNodesProps).toContain("dry_run");
  expect(deleteNodesProps).toContain("confirmation_token");
  const deleteEdgesProps = Object.keys(
    (byName.get("delete_edges")?.inputSchema.properties ?? {}) as Record<string, unknown>,
  );
  expect(deleteEdgesProps).toContain("dry_run");
  expect(deleteEdgesProps).toContain("confirmation_token");
  const revertProps = Object.keys(
    (byName.get("revert_change")?.inputSchema.properties ?? {}) as Record<string, unknown>,
  );
  expect(revertProps).toContain("dry_run");
  expect(revertProps).toContain("confirmation_token");
  const deleteDiagramProps = Object.keys(
    (byName.get("delete_diagram_elements")?.inputSchema.properties ?? {}) as Record<
      string,
      unknown
    >,
  );
  expect(deleteDiagramProps).toContain("dry_run");
  expect(deleteDiagramProps).toContain("confirmation_token");

  const validateBoard = byName.get("validate_board");
  expect(validateBoard?.annotations?.readOnlyHint).toBe(true);
  expect(validateBoard?.inputSchema.required ?? []).toContain("board_id");
  const validateProps = Object.keys(
    (validateBoard?.inputSchema.properties ?? {}) as Record<string, unknown>,
  );
  expect(validateProps).toContain("board_id");
  expect(validateProps).toContain("garden_id");
});

test("list_boards resolves the Garden from a project subfolder and returns Map and Inbox boards", async () => {
  const garden = ws.initGarden("alpha");
  const nested = path.join(garden.dir, "src", "deep");
  mkdirSync(nested, { recursive: true });
  session = await connectMcp(ws, { cwd: nested });

  const result = await callListBoards(session);
  expectMapAndInbox(result, garden);
  expect(ws.hasRuntimeFile()).toBe(true);
});

test("list_boards uses garden_id to read another registered Garden and reports unknown Gardens", async () => {
  const alpha = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  session = await connectMcp(ws, { cwd: beta.dir });

  const own = await callListBoards(session);
  expectMapAndInbox(own, beta);

  const cross = await callListBoards(session, { garden_id: alpha.id });
  expectMapAndInbox(cross, alpha);
  expect(cross.result?.boards.map((board) => board.id)).not.toEqual(
    own.result?.boards.map((board) => board.id),
  );

  const missing = await callListBoards(session, { garden_id: "not-a-garden" });
  expect(missing.isError).toBe(true);
  expect(missing.error?.code).toBe("not_found");
});

test("list_boards returns a structured not_found error outside a Garden and never creates one", async () => {
  const folder = path.join(ws.root, "plain-folder");
  mkdirSync(folder, { recursive: true });
  session = await connectMcp(ws, { cwd: folder });

  const result = await callListBoards(session);
  expect(result.isError).toBe(true);
  expect(result.error?.code).toBe("not_found");
  expect(result.error?.message).toContain(folder);
  expect(existsSync(path.join(folder, ".atrium"))).toBe(false);
});

test("create_board and update_board create from templates, move, reorder, set temporary, Keep and archive", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });

  const created = await callCreateBoard(session, {
    template: "plan",
    space: "work",
    title: "Launch plan",
    order: 0,
  });
  expect(created.isError).toBe(false);
  const board = created.result?.board;
  if (!board) throw new Error("Expected created board");
  expect(created.result).toMatchObject({ ok: true, ids: [board.id], rev: 1 });
  expect(created.result?.summary).toContain("Created");
  expect(board).toMatchObject({
    space: "work",
    type: "plan",
    title: "Launch plan",
    status: "active",
    temporary: false,
    temp_until: null,
    sort_order: 0,
    rev: 1,
    card_count: 5,
  });

  const scratch = await callCreateBoard(session, {
    type: "research",
    space: "work",
    title: "Scratch",
    temporary: true,
  });
  expect(scratch.isError).toBe(false);
  expect(scratch.result?.board).toMatchObject({
    space: "work",
    type: "research",
    temporary: true,
    sort_order: 1,
    card_count: 0,
  });
  expect(scratch.result?.board.temp_until).not.toBeNull();

  const listed = await callListBoards(session);
  const listedBoards = listed.result?.boards ?? [];
  expect(
    listedBoards.filter((item) => item.space === "map" || item.space === "inbox"),
  ).toHaveLength(2);
  const work = listed.result?.boards.filter((item) => item.space === "work") ?? [];
  expect(work.map((item) => [item.title, item.sort_order, item.temporary])).toEqual([
    ["Launch plan", 0, false],
    ["Scratch", 1, true],
  ]);

  const moved = await callUpdateBoard(session, {
    board_id: board.id,
    patch: { space: "brain", title: "Launch brain", order: 0 },
    expected_rev: 1,
  });
  expect(moved.isError).toBe(false);
  expect(moved.result).toMatchObject({
    ok: true,
    ids: [board.id],
    rev: 2,
    board: { space: "brain", title: "Launch brain", sort_order: 0, rev: 2 },
  });
  expect(moved.result?.summary.length).toBeGreaterThan(0);

  const temp = await callUpdateBoard(session, {
    board_id: board.id,
    patch: { temporary: true },
    expected_rev: 2,
  });
  expect(temp.isError).toBe(false);
  expect(temp.result?.board.temporary).toBe(true);
  expect(temp.result?.board.temp_until).not.toBeNull();
  expect(temp.result?.board.rev).toBe(3);

  const kept = await callUpdateBoard(session, {
    board_id: board.id,
    patch: { keep: true },
    expected_rev: 3,
  });
  expect(kept.isError).toBe(false);
  expect(kept.result?.board).toMatchObject({ temporary: false, temp_until: null, rev: 4 });

  const archived = await callUpdateBoard(session, {
    board_id: board.id,
    patch: { archive: true },
    expected_rev: 4,
  });
  expect(archived.isError).toBe(false);
  expect(archived.result?.board).toMatchObject({
    space: "archive",
    status: "archived",
    temporary: false,
    rev: 5,
  });

  const finalList = await callListBoards(session);
  const archivedFromList = finalList.result?.boards.find((item) => item.id === board.id);
  expect(archivedFromList).toMatchObject({
    space: "archive",
    status: "archived",
    temporary: false,
    sort_order: 0,
  });
});

test("create_board and update_board return structured errors for invalid templates, moves and revisions", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });

  const badTemplate = await callCreateBoard(session, { template: "map", space: "brain" });
  expect(badTemplate.isError).toBe(true);
  expect(badTemplate.error?.code).toBe("invalid");
  expect(badTemplate.error?.message).toContain("Map");

  const badSpace = await callCreateBoard(session, { type: "plan", space: "archive" });
  expect(badSpace.isError).toBe(true);
  expect(badSpace.error?.code).toBe("invalid");

  const unknown = await callUpdateBoard(session, {
    board_id: "not-a-board",
    patch: { title: "Nope" },
    expected_rev: 1,
  });
  expect(unknown.isError).toBe(true);
  expect(unknown.error?.code).toBe("not_found");

  const created = await callCreateBoard(session, { template: "plan", space: "work" });
  const board = created.result?.board;
  if (!board) throw new Error("Expected created board");

  const mapBoard = (await callListBoards(session)).result?.boards.find(
    (item) => item.space === "map",
  );
  if (!mapBoard) throw new Error("Expected Map board");
  const archiveMap = await callUpdateBoard(session, {
    board_id: mapBoard.id,
    patch: { archive: true },
    expected_rev: mapBoard.rev,
  });
  expect(archiveMap.isError).toBe(true);
  expect(archiveMap.error?.code).toBe("invalid");
  expect(archiveMap.error?.message.toLowerCase()).toContain("map");

  const stale = await callUpdateBoard(session, {
    board_id: board.id,
    patch: { title: "Renamed" },
    expected_rev: board.rev + 5,
  });
  expect(stale.isError).toBe(true);
  expect(stale.error?.code).toBe("stale_rev");

  const contradictory = await callUpdateBoard(session, {
    board_id: board.id,
    patch: { temporary: true, keep: true },
    expected_rev: board.rev,
  });
  expect(contradictory.isError).toBe(true);
  expect(contradictory.error?.code).toBe("invalid");

  const direct = await callTool(session, "update_board", {
    board_id: board.id,
    patch: { space: "archive" },
    expected_rev: board.rev,
  });
  expect(direct.isError).toBe(true);
  expect(direct.error?.code).toBe("invalid");
});

test("an MCP session keeps the daemon alive past the idle timeout", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, extraEnv: { ATRIUM_IDLE_TIMEOUT_MS: "300" } });

  const first = await callListBoards(session);
  expectMapAndInbox(first, garden);
  const pid = ws.readRuntime()?.pid;
  expect(pid).toBeNumber();

  await Bun.sleep(800);
  const second = await callListBoards(session);
  expectMapAndInbox(second, garden);
  expect(ws.readRuntime()?.pid).toBe(pid as number);
});

interface CardResult {
  id: string;
  board_id: string;
  kind: string;
  body: { text: string };
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  style: Record<string, unknown>;
  rev: number;
  updated_at: string;
  parent_id: string | null;
  status: string | null;
  tags: string[];
  source_paths: string[];
  verified_commit: string | null;
}

test("create_nodes, update_nodes and get_node share text card content, geometry and structured errors", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const kinds = [
    "sticky",
    "note",
    "question",
    "decision",
    "source",
    "link",
    "heading",
    "code",
    "table",
  ];
  const created = await callTool<{ ok: boolean; ids: string[]; cards: CardResult[] }>(
    session,
    "create_nodes",
    {
      board_id: map.id,
      nodes: kinds.map((kind, index) => ({
        kind,
        body: { text: `Agent ${kind}` },
        x: index * 40,
        y: index * 20,
        w: 280,
        h: 180,
        rot: index === 0 ? 0 : 5,
        style: { source: "agent" },
      })),
    },
  );
  expect(created.isError).toBe(false);
  expect(created.result?.ok).toBe(true);
  expect(created.result?.ids).toHaveLength(9);
  expect(created.result?.cards.map((card) => card.kind)).toEqual(kinds);
  const sticky = created.result?.cards[0];
  if (!sticky) throw new Error("Expected created sticky card");
  expect(sticky).toMatchObject({
    board_id: map.id,
    kind: "sticky",
    body: { text: "Agent sticky" },
    x: 0,
    y: 0,
    w: 280,
    h: 180,
    rot: 0,
    style: { source: "agent" },
    rev: 1,
  });
  expect(sticky.id).toBe(created.result?.ids[0] as string);

  const read = await callTool<CardResult>(session, "get_node", { id: sticky.id });
  expect(read.isError).toBe(false);
  expect(read.result).toMatchObject({
    id: sticky.id,
    kind: "sticky",
    body: { text: "Agent sticky" },
    x: 0,
    y: 0,
    w: 280,
    h: 180,
    rot: 0,
    style: { source: "agent" },
    rev: 1,
  });

  const updated = await callTool<{ ok: boolean; ids: string[]; cards: CardResult[] }>(
    session,
    "update_nodes",
    {
      nodes: [
        {
          id: sticky.id,
          patch: {
            body: { text: "Agent edited" },
            x: 120,
            y: 80,
            w: 300,
            h: 200,
            rot: -12,
            style: { reviewed: true },
          },
          expected_rev: 1,
        },
      ],
    },
  );
  expect(updated.isError).toBe(false);
  expect(updated.result?.ids).toEqual([sticky.id]);
  expect(updated.result?.cards[0]).toMatchObject({
    id: sticky.id,
    body: { text: "Agent edited" },
    x: 120,
    y: 80,
    w: 300,
    h: 200,
    rot: -12,
    style: { source: "agent", reviewed: true },
    rev: 2,
  });

  const reread = await callTool<CardResult>(session, "get_node", { id: sticky.id });
  expect(reread.result).toMatchObject({
    body: { text: "Agent edited" },
    x: 120,
    y: 80,
    w: 300,
    h: 200,
    rot: -12,
    rev: 2,
  });

  const invalidKind = await callTool(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "diagram", body: { text: "nope" } }],
  });
  expect(invalidKind.isError).toBe(true);
  expect(invalidKind.error?.code).toBe("invalid");
  const invalidUpdate = await callTool(session, "update_nodes", {
    nodes: [{ id: sticky.id, patch: { body: { text: 42 } }, expected_rev: 2 }],
  });
  expect(invalidUpdate.isError).toBe(true);
  expect(invalidUpdate.error?.code).toBe("invalid");
  const stale = await callTool(session, "update_nodes", {
    nodes: [{ id: sticky.id, patch: { x: 1 }, expected_rev: 1 }],
  });
  expect(stale.isError).toBe(true);
  expect(stale.error?.code).toBe("stale_rev");
  const missingNode = await callTool(session, "get_node", { id: "missing-card" });
  expect(missingNode.isError).toBe(true);
  expect(missingNode.error?.code).toBe("not_found");
  const missingBoard = await callTool(session, "create_nodes", {
    board_id: "missing-board",
    nodes: [{ kind: "sticky" }],
  });
  expect(missingBoard.isError).toBe(true);
  expect(missingBoard.error?.code).toBe("not_found");
  const missingUpdate = await callTool(session, "update_nodes", {
    nodes: [{ id: "missing-card", patch: { x: 1 }, expected_rev: 1 }],
  });
  expect(missingUpdate.isError).toBe(true);
  expect(missingUpdate.error?.code).toBe("not_found");
});

test("create_nodes, update_nodes and get_node read and write status, tags and source links with structured errors", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callTool<{ ok: boolean; ids: string[]; cards: CardResult[] }>(
    session,
    "create_nodes",
    {
      board_id: map.id,
      nodes: [
        {
          kind: "note",
          body: { text: "Tracked finding" },
          status: "in progress",
          tags: [" ui ", "ui", "polish"],
          source_paths: [" src/app.ts "],
          verified_commit: " abc1234 ",
        },
      ],
    },
  );
  expect(created.isError).toBe(false);
  const card = created.result?.cards[0];
  if (!card) throw new Error("Expected created card");
  expect(card).toMatchObject({
    status: "in progress",
    tags: ["ui", "polish"],
    source_paths: ["src/app.ts"],
    verified_commit: "abc1234",
    parent_id: null,
    rev: 1,
  });

  const read = await callTool<CardResult>(session, "get_node", { id: card.id });
  expect(read.isError).toBe(false);
  expect(read.result).toMatchObject({
    status: "in progress",
    tags: ["ui", "polish"],
    source_paths: ["src/app.ts"],
    verified_commit: "abc1234",
    rev: 1,
  });

  const updated = await callTool<{ ok: boolean; ids: string[]; cards: CardResult[] }>(
    session,
    "update_nodes",
    {
      nodes: [
        {
          id: card.id,
          patch: {
            status: "done",
            tags: ["api"],
            source_paths: ["docs/spec.md"],
            verified_commit: "def5678",
          },
          expected_rev: 1,
        },
      ],
    },
  );
  expect(updated.isError).toBe(false);
  expect(updated.result?.cards[0]).toMatchObject({
    id: card.id,
    status: "done",
    tags: ["api"],
    source_paths: ["docs/spec.md"],
    verified_commit: "def5678",
    rev: 2,
  });
  const reread = await callTool<CardResult>(session, "get_node", { id: card.id });
  expect(reread.result).toMatchObject({
    status: "done",
    tags: ["api"],
    source_paths: ["docs/spec.md"],
    verified_commit: "def5678",
    rev: 2,
  });

  const cleared = await callTool<{ ok: boolean; cards: CardResult[] }>(session, "update_nodes", {
    nodes: [
      {
        id: card.id,
        patch: { status: null, tags: [], source_paths: [], verified_commit: null },
        expected_rev: 2,
      },
    ],
  });
  expect(cleared.isError).toBe(false);
  expect(cleared.result?.cards[0]).toMatchObject({
    status: null,
    tags: [],
    source_paths: [],
    verified_commit: null,
    rev: 3,
  });

  const invalidCreates: Array<[string, Record<string, unknown>]> = [
    ["unknown status", { kind: "note", status: "later" }],
    ["empty tag", { kind: "note", tags: ["  "] }],
    ["commit without a path", { kind: "note", verified_commit: "abc1234" }],
    ["empty commit", { kind: "note", source_paths: ["a.ts"], verified_commit: " " }],
  ];
  for (const [label, node] of invalidCreates) {
    const response = await callTool(session, "create_nodes", {
      board_id: map.id,
      nodes: [node],
    });
    expect(response.isError, `${label}: isError`).toBe(true);
    expect(response.error?.code, `${label}: code`).toBe("invalid");
    expect(response.error?.message.length, `${label}: message`).toBeGreaterThan(0);
  }

  const invalidUpdates: Array<[string, Record<string, unknown>]> = [
    ["unknown status", { status: "doing" }],
    ["non-array tags", { tags: "ui" }],
    ["empty source path", { source_paths: [""] }],
    ["commit without a path", { verified_commit: "abc1234" }],
  ];
  for (const [label, patch] of invalidUpdates) {
    const response = await callTool(session, "update_nodes", {
      nodes: [{ id: card.id, patch, expected_rev: 3 }],
    });
    expect(response.isError, `${label}: isError`).toBe(true);
    expect(response.error?.code, `${label}: code`).toBe("invalid");
  }
  const stale = await callTool(session, "update_nodes", {
    nodes: [{ id: card.id, patch: { status: "todo" }, expected_rev: 2 }],
  });
  expect(stale.isError).toBe(true);
  expect(stale.error?.code).toBe("stale_rev");
  const afterInvalid = await callTool<CardResult>(session, "get_node", { id: card.id });
  expect(afterInvalid.result).toMatchObject({ status: null, rev: 3 });
});

test("create_edges and delete_edges persist labelled edges and return structured errors", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const tools = await session.client.listTools();
  const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
  expect(byName.get("create_edges")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("delete_edges")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("delete_edges")?.annotations?.destructiveHint).toBe(true);
  expect(byName.get("create_edges")?.inputSchema.required ?? []).toContain("board_id");
  expect(byName.get("create_edges")?.inputSchema.required ?? []).toContain("edges");
  expect(byName.get("delete_edges")?.inputSchema.required ?? []).toContain("edges");

  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const createdCards = await callTool<{ ok: boolean; cards: CardResult[] }>(
    session,
    "create_nodes",
    {
      board_id: map.id,
      nodes: [
        { kind: "sticky", body: { text: "Alpha" } },
        { kind: "note", body: { text: "Beta" } },
      ],
    },
  );
  const a = createdCards.result?.cards[0];
  const b = createdCards.result?.cards[1];
  if (!a || !b) throw new Error("Expected two cards");

  const created = await callCreateEdges(session, {
    board_id: map.id,
    edges: [
      {
        from_id: a.id,
        to_id: b.id,
        label: "supports",
        style: { line: "dashed", arrow: "forward" },
      },
    ],
  });
  expect(created.isError).toBe(false);
  expect(created.result?.ok).toBe(true);
  expect(created.result?.ids).toHaveLength(1);
  const edge = created.result?.edges[0];
  if (!edge) throw new Error("Expected created edge");
  expect(edge).toMatchObject({
    id: created.result?.ids[0],
    board_id: map.id,
    from_id: a.id,
    to_id: b.id,
    label: "supports",
    style: { line: "dashed", arrow: "forward" },
    rev: 1,
  });

  const readA = await callTool<{
    id: string;
    edges: Array<{ id: string }>;
    backlinks: unknown[];
    neighbours: Array<{ id: string }>;
  }>(session, "get_node", { id: a.id });
  expect(readA.isError).toBe(false);
  expect(readA.result?.edges.map((item) => item.id)).toEqual([edge.id]);
  expect(readA.result?.backlinks).toEqual([]);
  expect(readA.result?.neighbours.map((card) => card.id)).toEqual([b.id]);
  const readB = await callTool<{
    edges: unknown[];
    backlinks: Array<{ id: string }>;
    neighbours: Array<{ id: string }>;
  }>(session, "get_node", { id: b.id });
  expect(readB.result?.edges).toEqual([]);
  expect(readB.result?.backlinks.map((item) => item.id)).toEqual([edge.id]);
  expect(readB.result?.neighbours.map((card) => card.id)).toEqual([a.id]);

  const plan = await callCreateBoard(session, { type: "plan", space: "work", title: "Other" });
  const planBoard = plan.result?.board;
  if (!planBoard) throw new Error("Expected plan board");
  const planCard = await callTool<{ cards: CardResult[] }>(session, "create_nodes", {
    board_id: planBoard.id,
    nodes: [{ kind: "sticky", body: { text: "Elsewhere" } }],
  });
  const crossCard = planCard.result?.cards[0];
  if (!crossCard) throw new Error("Expected cross-board card");

  const selfEdge = await callCreateEdges(session, {
    board_id: map.id,
    edges: [{ from_id: a.id, to_id: a.id }],
  });
  expect(selfEdge.isError).toBe(true);
  expect(selfEdge.error?.code).toBe("invalid");
  const missingEndpoint = await callCreateEdges(session, {
    board_id: map.id,
    edges: [{ from_id: a.id, to_id: "missing-card" }],
  });
  expect(missingEndpoint.isError).toBe(true);
  expect(missingEndpoint.error?.code).toBe("not_found");
  const crossBoard = await callCreateEdges(session, {
    board_id: map.id,
    edges: [{ from_id: a.id, to_id: crossCard.id }],
  });
  expect(crossBoard.isError).toBe(true);
  expect(crossBoard.error?.code).toBe("invalid");
  const missingBoard = await callCreateEdges(session, {
    board_id: "missing-board",
    edges: [{ from_id: a.id, to_id: b.id }],
  });
  expect(missingBoard.isError).toBe(true);
  expect(missingBoard.error?.code).toBe("not_found");

  const missingDelete = await callDeleteEdges(session, {
    edges: [{ id: "missing-edge", expected_rev: 1 }],
    dry_run: true,
  });
  expect(missingDelete.isError).toBe(true);
  expect(missingDelete.error?.code).toBe("not_found");

  const noToken = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev }],
  });
  expect(noToken.isError).toBe(true);
  expect(noToken.error?.code).toBe("invalid");
  const edgePlan = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev }],
    dry_run: true,
  });
  expect(edgePlan.isError).toBe(false);
  expect(edgePlan.result).toMatchObject({ ok: true, dry_run: true, operation: "delete_edges" });
  expect(typeof edgePlan.result?.confirmation_token).toBe("string");
  expect(
    (
      await callTool<{ edges: Array<{ id: string }> }>(session, "get_node", { id: a.id })
    ).result?.edges.map((item) => item.id),
  ).toEqual([edge.id]);

  const deleted = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev }],
    confirmation_token: edgePlan.result?.confirmation_token,
  });
  expect(deleted.isError).toBe(false);
  expect(deleted.result).toMatchObject({ ok: true, ids: [edge.id] });
  const afterDelete = await callTool<{ edges: unknown[] }>(session, "get_node", { id: a.id });
  expect(afterDelete.result?.edges).toEqual([]);
  const reused = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev }],
    confirmation_token: edgePlan.result?.confirmation_token,
  });
  expect(reused.isError).toBe(true);
  expect(reused.error?.code).toBe("invalid");
});

test("create_nodes and update_nodes carry Frame membership and Portal targets through MCP", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const plan = await callCreateBoard(session, { type: "plan", space: "work", title: "Target" });
  const target = plan.result?.board;
  if (!target) throw new Error("Expected target board");

  const created = await callTool<{ cards: CardResult[] }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      { kind: "frame", body: { text: "Group" } },
      { kind: "portal", body: { text: "Open target", target_board_id: target.id } },
      { kind: "sticky", body: { text: "Member" } },
    ],
  });
  expect(created.isError).toBe(false);
  const frame = created.result?.cards[0];
  const portal = created.result?.cards[1];
  const sticky = created.result?.cards[2];
  if (!frame || !portal || !sticky) throw new Error("Expected created cards");
  expect(frame.kind).toBe("frame");
  expect(portal).toMatchObject({
    kind: "portal",
    body: { text: "Open target", target_board_id: target.id },
  });

  const joined = await callTool<{ cards: CardResult[] }>(session, "update_nodes", {
    nodes: [{ id: sticky.id, patch: { parent_id: frame.id }, expected_rev: 1 }],
  });
  expect(joined.isError).toBe(false);
  const read = await callTool<CardResult & { parent_id: string | null }>(session, "get_node", {
    id: sticky.id,
  });
  expect(read.result?.parent_id).toBe(frame.id);

  const left = await callTool<{ cards: CardResult[] }>(session, "update_nodes", {
    nodes: [{ id: sticky.id, patch: { parent_id: null }, expected_rev: 2 }],
  });
  expect(left.isError).toBe(false);
  const reread = await callTool<CardResult & { parent_id: string | null }>(session, "get_node", {
    id: sticky.id,
  });
  expect(reread.result?.parent_id).toBeNull();

  const badNest = await callTool(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "frame", body: { text: "Nested" }, parent_id: frame.id }],
  });
  expect(badNest.isError).toBe(true);
  expect(badNest.error?.code).toBe("invalid");
});

test("MCP create_nodes and update_nodes support sticker and device-frame cards", async () => {
  const garden = ws.initGarden("alpha");
  const gifBytes = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
  writeFileSync(path.join(garden.dir, "sticker.gif"), gifBytes);
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Card Kinds Agent" });
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callTool<{
    cards: Array<{
      id: string;
      kind: string;
      body: { text?: string; asset_id?: string; filename?: string; frame?: string };
      rev: number;
    }>;
  }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      { kind: "sticker", file_path: "sticker.gif", caption: "Pack sticker" },
      { kind: "device", body: { text: "Tablet screen", frame: "tablet" } },
    ],
  });
  expect(created.isError).toBe(false);
  const [sticker, device] = created.result?.cards ?? [];
  if (!sticker || !device) throw new Error("Expected sticker and device cards");
  expect(sticker).toMatchObject({
    kind: "sticker",
    body: { text: "Pack sticker", filename: "sticker.gif" },
    rev: 1,
  });
  expect(typeof sticker.body.asset_id).toBe("string");
  expect(device).toMatchObject({
    kind: "device",
    body: { text: "Tablet screen", frame: "tablet" },
    rev: 1,
  });

  const deviceUpdate = await callTool<{
    cards: Array<{ body: { text?: string; frame?: string }; rev: number }>;
  }>(session, "update_nodes", {
    nodes: [{ id: device.id, patch: { body: { frame: "desktop" } }, expected_rev: 1 }],
  });
  expect(deviceUpdate.isError).toBe(false);
  expect(deviceUpdate.result?.cards[0]).toMatchObject({
    body: { text: "Tablet screen", frame: "desktop" },
    rev: 2,
  });
  const badFrame = await callTool(session, "update_nodes", {
    nodes: [{ id: device.id, patch: { body: { frame: "watch" } }, expected_rev: 2 }],
  });
  expect(badFrame.isError).toBe(true);
  expect(badFrame.error?.code).toBe("invalid");

  const stickerUpdate = await callTool<{
    cards: Array<{ body: { text?: string; asset_id?: string; filename?: string } }>;
  }>(session, "update_nodes", {
    nodes: [{ id: sticker.id, patch: { body: { text: "Edited sticker" } }, expected_rev: 1 }],
  });
  expect(stickerUpdate.isError).toBe(false);
  expect(stickerUpdate.result?.cards[0]?.body).toMatchObject({
    text: "Edited sticker",
    asset_id: sticker.body.asset_id,
    filename: "sticker.gif",
  });

  const fetched = await callTool<{
    kind: string;
    body: { text?: string; frame?: string };
  }>(session, "get_node", { id: device.id });
  expect(fetched.isError).toBe(false);
  expect(fetched.result).toMatchObject({
    kind: "device",
    body: { text: "Tablet screen", frame: "desktop" },
  });
  const fetchedSticker = await callTool<{ media?: { mime: string } | null }>(session, "get_node", {
    id: sticker.id,
  });
  expect(fetchedSticker.result?.media?.mime).toBe("image/gif");
});

test("MCP tools enforce the resolved Garden on flat routes while explicit garden_id crosses Gardens", async () => {
  const alpha = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  const PNG_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";
  writeFileSync(path.join(beta.dir, "pic.png"), Buffer.from(PNG_B64, "base64"));
  session = await connectMcp(ws, { cwd: alpha.dir, clientName: "Scoped Agent" });

  const betaBoards = await callListBoards(session, { garden_id: beta.id });
  const betaMap = betaBoards.result?.boards.find((board) => board.space === "map");
  if (!betaMap) throw new Error("Expected beta Map board");
  const createdBoard = await callCreateBoard(session, {
    garden_id: beta.id,
    type: "plan",
    space: "work",
    title: "Beta board",
  });
  const betaBoard = createdBoard.result?.board;
  if (!betaBoard) throw new Error("Expected beta board");

  const createdNodes = await callTool<{
    cards: Array<{ id: string; body: { asset_id?: string; text?: string }; rev: number }>;
  }>(session, "create_nodes", {
    garden_id: beta.id,
    board_id: betaBoard.id,
    nodes: [
      { kind: "image", file_path: "pic.png", caption: "Beta image" },
      { kind: "sticky", body: { text: "Beta sticky" } },
    ],
  });
  expect(createdNodes.isError).toBe(false);
  const betaImage = createdNodes.result?.cards[0];
  const betaSticky = createdNodes.result?.cards[1];
  if (!betaImage || !betaSticky) throw new Error("Expected beta cards");
  const betaAssetId = betaImage.body.asset_id;
  if (!betaAssetId) throw new Error("Expected beta asset id");

  const createdDiagram = await callTool<{ diagram_id: string; card_id: string }>(
    session,
    "create_diagram",
    {
      garden_id: beta.id,
      board_id: betaBoard.id,
      diagram_type: "flowchart",
      title: "Beta diagram",
    },
  );
  expect(createdDiagram.isError).toBe(false);
  const betaDiagramId = createdDiagram.result?.diagram_id;
  if (!betaDiagramId) throw new Error("Expected beta diagram");

  // Session is scoped to alpha: beta ids via flat routes must fail with not_found.
  const scopedFailures: Array<[string, string, Record<string, unknown>]> = [
    [
      "update_board",
      "update_board",
      { board_id: betaBoard.id, patch: { title: "Hijack" }, expected_rev: betaBoard.rev },
    ],
    [
      "patch_board",
      "patch_board",
      {
        board_id: betaBoard.id,
        ops: [{ op: "board.update", patch: { title: "Hijack" }, expected_rev: betaBoard.rev }],
      },
    ],
    [
      "create_nodes",
      "create_nodes",
      { board_id: betaBoard.id, nodes: [{ kind: "sticky", body: { text: "Hijack" } }] },
    ],
    [
      "create_edges",
      "create_edges",
      { board_id: betaBoard.id, edges: [{ from_id: betaImage.id, to_id: betaSticky.id }] },
    ],
    ["get_node", "get_node", { id: betaSticky.id }],
    [
      "update_nodes",
      "update_nodes",
      {
        nodes: [{ id: betaSticky.id, patch: { body: { text: "Hijack" } }, expected_rev: 1 }],
      },
    ],
    [
      "delete_nodes",
      "delete_nodes",
      { nodes: [{ id: betaSticky.id, expected_rev: 1 }], dry_run: true },
    ],
    ["get_board_outline", "get_board_outline", { board_id: betaBoard.id }],
    ["get_diagram", "get_diagram", { diagram_id: betaDiagramId }],
    [
      "add_diagram_nodes",
      "add_diagram_nodes",
      { diagram_id: betaDiagramId, nodes: [{ id: "nx", label: "Hijack" }] },
    ],
    [
      "update_diagram_nodes",
      "update_diagram_nodes",
      { diagram_id: betaDiagramId, nodes: [{ id: "n1", patch: { label: "Hijack" } }] },
    ],
    [
      "connect_diagram_nodes",
      "connect_diagram_nodes",
      { diagram_id: betaDiagramId, edges: [{ from: "n1", to: "n2" }] },
    ],
    [
      "delete_diagram_elements",
      "delete_diagram_elements",
      { diagram_id: betaDiagramId, ids: ["n1"], dry_run: true },
    ],
    ["set_diagram_theme", "set_diagram_theme", { diagram_id: betaDiagramId, preset: "bold" }],
    ["render_board", "render_png", { target: { type: "board", id: betaBoard.id } }],
    ["render_card", "render_png", { target: { type: "card", id: betaSticky.id } }],
    ["render_diagram", "render_png", { target: { type: "diagram", id: betaDiagramId } }],
    ["get_media", "get_media", { asset_id: betaAssetId }],
  ];
  for (const [label, tool, args] of scopedFailures) {
    const result = await callTool(session, tool, args);
    expect(result.isError, label).toBe(true);
    expect(result.error?.code, label).toBe("not_found");
  }

  // Beta data was not changed by any scoped failure.
  const betaAfter = await callListBoards(session, { garden_id: beta.id });
  expect(betaAfter.result?.boards.find((board) => board.id === betaBoard.id)?.title).toBe(
    "Beta board",
  );
  const betaStickyAfter = await callTool<{ body: { text?: string }; rev: number }>(
    session,
    "get_node",
    { garden_id: beta.id, id: betaSticky.id },
  );
  expect(betaStickyAfter.result).toMatchObject({ body: { text: "Beta sticky" }, rev: 1 });
  const betaDiagramAfter = await callTool<{ rev: number }>(session, "get_diagram", {
    garden_id: beta.id,
    diagram_id: betaDiagramId,
  });
  expect(betaDiagramAfter.result?.rev).toBe(1);

  // Explicit garden_id still authorizes reads and writes in that Garden.
  const updated = await callTool<{ cards: Array<{ body: { text?: string }; rev: number }> }>(
    session,
    "update_nodes",
    {
      garden_id: beta.id,
      nodes: [
        { id: betaSticky.id, patch: { body: { text: "Explicit beta edit" } }, expected_rev: 1 },
      ],
    },
  );
  expect(updated.isError).toBe(false);
  expect(updated.result?.cards[0]).toMatchObject({
    body: { text: "Explicit beta edit" },
    rev: 2,
  });
  const readBack = await callTool(session, "get_diagram", {
    garden_id: beta.id,
    diagram_id: betaDiagramId,
  });
  expect(readBack.isError).toBe(false);
  const rendered = await callTool(session, "render_png", {
    garden_id: beta.id,
    target: { type: "board", id: betaBoard.id },
  });
  expect(rendered.isError).toBe(false);
  const media = await callTool(session, "get_media", {
    garden_id: beta.id,
    asset_id: betaAssetId,
  });
  expect(media.isError).toBe(false);
});

test("render_png reads Temporary Boards without touching them or logging changes", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const created = await ws.api<{
    board: { id: string; rev: number; temp_until: string | null; temporary: boolean };
  }>(open, `/api/gardens/${garden.id}/boards`, {
    method: "POST",
    body: { type: "plan", space: "work", title: "Temp scratch", temporary: true },
  });
  expect(created.status).toBe(201);
  const board = created.body.board;
  expect(board.temporary).toBe(true);
  expect(board.temp_until).not.toBeNull();

  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Render Agent" });
  const before = await callTool<{ latest_rev: number }>(session, "changes_since", {});
  const rendered = await callTool(session, "render_png", {
    target: { type: "board", id: board.id },
  });
  expect(rendered.isError).toBe(false);
  const after = await callTool<{ latest_rev: number }>(session, "changes_since", {});
  expect(after.result?.latest_rev).toBe(before.result?.latest_rev);

  const reread = await ws.api<{
    board: { rev: number; temp_until: string | null; updated_at: string };
  }>(open, `/api/boards/${board.id}?touch=false`);
  expect(reread.status).toBe(200);
  expect(reread.body.board).toMatchObject({
    rev: board.rev,
    temp_until: board.temp_until,
  });

  // A normal open still touches a Temporary Board, so the read path was truly non-touching.
  const touched = await ws.api<{ board: { rev: number; temp_until: string | null } }>(
    open,
    `/api/boards/${board.id}`,
  );
  expect(touched.status).toBe(200);
  expect(touched.body.board.rev).toBe(board.rev + 1);
  expect(touched.body.board.temp_until).not.toBe(board.temp_until);
});
