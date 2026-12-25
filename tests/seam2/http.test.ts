import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  callListBoards,
  callTool,
  connectMcp,
  connectMcpHttp,
  type ChangesResult,
  type HttpMcpSession,
  type WriteBoardResult,
} from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

setDefaultTimeout(30_000);

let ws: TestWorkspace;
let closers: Array<() => Promise<void>> = [];

beforeEach(() => {
  ws = new TestWorkspace();
  closers = [];
});

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
  await ws.dispose();
});

test("loopback HTTP MCP requires the daemon token, matches stdio tools and supports reads and writes", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", { cwd: garden.dir });

  const initialize = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "Anon", version: "1.0.0" },
    },
  });
  for (const headers of [{}, { authorization: "Bearer wrong-token" }] as Array<
    Record<string, string>
  >) {
    const response = await fetch(`http://127.0.0.1:${open.port}/mcp`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: initialize,
    });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("unauthorized");
  }

  const stdio = await connectMcp(ws, { cwd: garden.dir, clientName: "Stdio Compare" });
  closers.push(stdio.close);
  const stdioTools = await stdio.client.listTools();
  await stdio.close();

  const http: HttpMcpSession = await connectMcpHttp(open, { clientName: "HTTP MCP Client" });
  closers.push(http.close);
  const httpTools = await http.client.listTools();
  expect(httpTools.tools.map((tool) => tool.name)).toEqual(
    stdioTools.tools.map((tool) => tool.name),
  );
  expect(httpTools.tools).toEqual(stdioTools.tools);

  const boards = await callListBoards(http);
  expect(boards.isError).toBe(false);
  expect(boards.result?.garden.id).toBe(garden.id);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callTool<WriteBoardResult>(http, "create_board", {
    type: "plan",
    space: "work",
    title: "HTTP board",
  });
  expect(created.isError).toBe(false);
  const board = created.result?.board;
  if (!board) throw new Error("Expected created Board");

  const updated = await callTool<WriteBoardResult>(http, "update_board", {
    board_id: board.id,
    patch: { title: "HTTP renamed" },
    expected_rev: board.rev,
  });
  expect(updated.isError).toBe(false);
  expect(updated.result?.board).toMatchObject({ title: "HTTP renamed", rev: board.rev + 1 });
  expect(typeof updated.result?.change_rev).toBe("number");

  const stale = await callTool(http, "update_board", {
    board_id: board.id,
    patch: { title: "Stale write" },
    expected_rev: board.rev,
  });
  expect(stale.isError).toBe(true);
  expect(stale.error?.code).toBe("stale_rev");

  const log = await callTool<ChangesResult>(http, "changes_since", {});
  expect(log.isError).toBe(false);
  const last = log.result?.changes[log.result.changes.length - 1];
  expect(last).toMatchObject({
    rev: updated.result?.change_rev,
    actor: "HTTP MCP Client",
    actor_kind: "agent",
    op: "board.update",
  });
});

test("loopback HTTP MCP tools touch daemon activity so the idle timeout does not kill the session", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", {
    cwd: garden.dir,
    extraEnv: { ATRIUM_IDLE_TIMEOUT_MS: "1500" },
  });
  const http: HttpMcpSession = await connectMcpHttp(open, { clientName: "Idle HTTP Client" });
  closers.push(http.close);

  const first = await callListBoards(http);
  expect(first.isError).toBe(false);

  // Total elapsed time exceeds the idle timeout, but each MCP request refreshes it.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await Bun.sleep(600);
    const listed = await callListBoards(http);
    expect(listed.isError, `list_boards after ${attempt + 1} idle gaps`).toBe(false);
  }
  expect(ws.readRuntime()?.pid).toBe(open.pid);

  const created = await callTool<WriteBoardResult>(http, "create_board", {
    type: "plan",
    space: "work",
    title: "Still alive",
  });
  expect(created.isError).toBe(false);
  const board = created.result?.board;
  if (!board) throw new Error("Expected created Board");
  const updated = await callTool<WriteBoardResult>(http, "update_board", {
    board_id: board.id,
    patch: { title: "Still alive renamed" },
    expected_rev: board.rev,
  });
  expect(updated.isError).toBe(false);
  expect(updated.result?.board).toMatchObject({
    title: "Still alive renamed",
    rev: board.rev + 1,
  });
});
