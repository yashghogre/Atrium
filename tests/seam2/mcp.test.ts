import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { callListBoards, callTool, connectMcp, type McpSession } from "../helpers/mcp";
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

test("atrium mcp exposes list_boards read-only with optional garden_id and the text card tools", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const tools = await session.client.listTools();
  const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
  const listBoards = byName.get("list_boards");
  expect(listBoards).toBeDefined();
  expect(listBoards?.annotations?.readOnlyHint).toBe(true);
  const properties = (listBoards?.inputSchema.properties ?? {}) as Record<string, unknown>;
  expect(Object.keys(properties)).toEqual(["garden_id"]);
  expect(listBoards?.inputSchema.required ?? []).not.toContain("garden_id");
  expect(byName.get("get_node")?.annotations?.readOnlyHint).toBe(true);
  expect(byName.get("create_nodes")?.annotations?.readOnlyHint).toBe(false);
  expect(byName.get("update_nodes")?.annotations?.readOnlyHint).toBe(false);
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
    nodes: [{ id: sticky.id, patch: { body: { text: 42 } } }],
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
    nodes: [{ id: "missing-card", patch: { x: 1 } }],
  });
  expect(missingUpdate.isError).toBe(true);
  expect(missingUpdate.error?.code).toBe("not_found");
});
