import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import {
  callCreateBoard,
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

test("atrium mcp exposes list_boards, create_board and update_board with read/write annotations", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const tools = await session.client.listTools();
  expect(tools.tools.map((tool) => tool.name)).toEqual([
    "list_boards",
    "create_board",
    "update_board",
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
  });
  expect(temp.isError).toBe(false);
  expect(temp.result?.board.temporary).toBe(true);
  expect(temp.result?.board.temp_until).not.toBeNull();
  expect(temp.result?.board.rev).toBe(3);

  const kept = await callUpdateBoard(session, {
    board_id: board.id,
    patch: { keep: true },
  });
  expect(kept.isError).toBe(false);
  expect(kept.result?.board).toMatchObject({ temporary: false, temp_until: null, rev: 4 });

  const archived = await callUpdateBoard(session, {
    board_id: board.id,
    patch: { archive: true },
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
  });
  expect(contradictory.isError).toBe(true);
  expect(contradictory.error?.code).toBe("invalid");

  const direct = await callTool(session, "update_board", {
    board_id: board.id,
    patch: { space: "archive" },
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
