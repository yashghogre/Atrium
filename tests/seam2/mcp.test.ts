import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { callListBoards, connectMcp, type McpSession } from "../helpers/mcp";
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
  expect(map).toMatchObject({ space: "map", type: "map", title: "Map", card_count: 0 });
  expect(inbox).toMatchObject({ space: "inbox", type: "inbox", title: "Inbox", card_count: 0 });
  expect(typeof map?.id).toBe("string");
  expect(typeof inbox?.id).toBe("string");
  expect(map?.id).not.toBe(inbox?.id);
  for (const board of boards) {
    expect(Object.keys(board).sort()).toEqual(["card_count", "id", "space", "title", "type"]);
  }
}

test("atrium mcp exposes only list_boards, annotated read-only, with an optional garden_id", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const tools = await session.client.listTools();
  expect(tools.tools.map((tool) => tool.name)).toEqual(["list_boards"]);
  const tool = tools.tools[0];
  expect(tool?.annotations?.readOnlyHint).toBe(true);
  const properties = (tool?.inputSchema.properties ?? {}) as Record<string, unknown>;
  expect(Object.keys(properties)).toEqual(["garden_id"]);
  expect(tool?.inputSchema.required ?? []).not.toContain("garden_id");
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
