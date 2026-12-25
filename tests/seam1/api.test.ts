import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isAlive, type RegistryGarden, TestWorkspace } from "../helpers/workspace";

interface BoardDto {
  id: string;
  garden_id: string;
  space: string;
  type: string;
  title: string;
  status: string;
  sort_order: number;
  rev: number;
  card_count: number;
}

interface BoardsResponse {
  garden: RegistryGarden;
  boards: BoardDto[];
}

interface BoardResponse {
  board: BoardDto;
  cards: unknown[];
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

function connectSocket(
  port: number,
  token: string,
): Promise<{ ws: WebSocket; hello: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
    const timer = setTimeout(() => reject(new Error("WebSocket did not send hello")), 3000);
    socket.addEventListener("message", (event) => {
      clearTimeout(timer);
      resolve({ ws: socket, hello: JSON.parse(String(event.data)) });
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("WebSocket connection failed"));
    });
  });
}

test("init creates .atrium files, registers the Garden, and is safe to rerun without touching AGENTS.md or root .gitignore", () => {
  const project = path.join(ws.root, "project");
  mkdirSync(project, { recursive: true });
  const agents = "# Project rules\nKeep this file untouched.\n";
  const rootIgnore = "node_modules\n";
  writeFileSync(path.join(project, "AGENTS.md"), agents);
  writeFileSync(path.join(project, ".gitignore"), rootIgnore);

  const first = ws.runCli(["init", project]);
  expect(first.code).toBe(0);
  expect(first.stdout).toContain("Created");
  expect(existsSync(path.join(project, ".atrium", "atrium.sqlite"))).toBe(true);
  expect(readFileSync(path.join(project, ".atrium", ".gitignore"), "utf8")).toBe("*\n");
  expect(readFileSync(path.join(project, "AGENTS.md"), "utf8")).toBe(agents);
  expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe(rootIgnore);

  const second = ws.runCli(["init", project]);
  expect(second.code).toBe(0);
  expect(second.stdout).toContain("already initialized");
  const gardens = ws.registry().gardens;
  expect(gardens).toHaveLength(1);
  const registered = gardens[0];
  if (!registered) throw new Error("Expected one registered Garden");
  expect(registered.name).toBe("project");
  expect(registered.path).toBe(project);
  expect(readFileSync(path.join(project, "AGENTS.md"), "utf8")).toBe(agents);
  expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe(rootIgnore);

  const listed = ws.runCli(["list"]);
  expect(listed.code).toBe(0);
  expect(listed.stdout).toContain(registered.id);
  expect(listed.stdout).toContain("project");
  expect(listed.stdout).toContain(project);
});

test("init --personal creates a Garden under ~/Atrium/<name> and help documents it", () => {
  const result = ws.runCli(["init", "--personal", "reading"]);
  expect(result.code).toBe(0);
  const expectedDir = path.join(ws.home, "Atrium", "reading");
  expect(existsSync(path.join(expectedDir, ".atrium", "atrium.sqlite"))).toBe(true);
  expect(readFileSync(path.join(expectedDir, ".atrium", ".gitignore"), "utf8")).toBe("*\n");
  expect(ws.registry().gardens.find((garden) => garden.name === "reading")?.path).toBe(expectedDir);

  const listed = ws.runCli(["list"]);
  expect(listed.stdout).toContain("reading");
  expect(listed.stdout).toContain(expectedDir);

  const help = ws.runCli(["--help"]);
  expect(help.code).toBe(0);
  expect(help.stdout).toContain("--personal");
  expect(help.stdout).toContain("~/Atrium/<name>");
});

test("daemon requires the token on HTTP and WebSocket endpoints and keeps its runtime file owner-only", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  expect(open.url.hostname).toBe("127.0.0.1");
  expect(Number(open.url.port)).toBeGreaterThan(0);
  expect(open.token.length).toBeGreaterThan(20);

  const health = await ws.api<{ ok: boolean; pid: number }>(open, "/api/health");
  expect(health.status).toBe(200);
  expect(health.body.ok).toBe(true);
  expect(health.body.pid).toBe(open.pid);

  for (const apiPath of ["/api/health", "/api/gardens", `/api/gardens/${garden.id}/boards`]) {
    expect((await ws.api(open, apiPath, { token: null })).status).toBe(401);
    expect((await ws.api(open, apiPath, { token: "wrong-token" })).status).toBe(401);
  }
  expect((await fetch(`http://127.0.0.1:${open.port}/ws`)).status).toBe(401);
  expect((await fetch(`http://127.0.0.1:${open.port}/ws?token=nope`)).status).toBe(401);

  const socket = await connectSocket(open.port, open.token);
  expect(socket.hello).toMatchObject({ type: "hello", client: "web" });
  socket.ws.close();

  const runtimeDir = path.join(ws.home, ".atrium");
  expect(statSync(runtimeDir).mode & 0o777).toBe(0o700);
  expect(statSync(ws.runtimeFile()).mode & 0o777).toBe(0o600);
});

test("open starts one loopback daemon that lists Gardens, Map and Inbox boards, and board details", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");

  const gardens = await ws.api<{ gardens: RegistryGarden[] }>(open, "/api/gardens");
  expect(gardens.status).toBe(200);
  expect(gardens.body.gardens.map((item) => item.id)).toEqual([garden.id]);

  const boardsRes = await ws.api<BoardsResponse>(open, `/api/gardens/${garden.id}/boards`);
  expect(boardsRes.status).toBe(200);
  expect(boardsRes.body.garden.id).toBe(garden.id);
  const boards = boardsRes.body.boards;
  expect(boards).toHaveLength(2);
  const map = boards.find((board) => board.space === "map");
  const inbox = boards.find((board) => board.space === "inbox");
  if (!map || !inbox) throw new Error("Expected Map and Inbox boards");
  expect(map).toMatchObject({ space: "map", type: "map", title: "Map", card_count: 0 });
  expect(inbox).toMatchObject({ space: "inbox", type: "inbox", title: "Inbox", card_count: 0 });
  expect(map.id).not.toBe(inbox.id);

  const boardRes = await ws.api<BoardResponse>(open, `/api/boards/${map.id}`);
  expect(boardRes.status).toBe(200);
  expect(boardRes.body.board.id).toBe(map.id);
  expect(boardRes.body.cards).toEqual([]);

  expect((await ws.api(open, "/api/gardens/not-a-garden/boards")).status).toBe(404);
  expect((await ws.api(open, "/api/boards/not-a-board")).status).toBe(404);

  const again = await ws.open("alpha");
  expect(again.port).toBe(open.port);
  expect(again.pid).toBe(open.pid);

  const nested = path.join(garden.dir, "src", "nested");
  mkdirSync(nested, { recursive: true });
  const fromInside = await ws.open(undefined, { cwd: nested });
  expect(fromInside.port).toBe(open.port);
  expect(fromInside.gardenId).toBe(garden.id);

  const unknown = ws.runCli(["open", "does-not-exist", "--no-browser"]);
  expect(unknown.code).not.toBe(0);
});

test("concurrent opens share one daemon and replace stale runtime files", async () => {
  const garden = ws.initGarden("alpha");
  const atriumDir = path.join(ws.home, ".atrium");
  mkdirSync(atriumDir, { recursive: true, mode: 0o700 });
  writeFileSync(
    ws.runtimeFile(),
    JSON.stringify({ pid: 999999, port: 1, token: "stale", startedAt: 1 }),
    { mode: 0o600 },
  );
  writeFileSync(
    path.join(atriumDir, "daemon.lock"),
    JSON.stringify({ pid: 999999, startedAt: 1 }),
    {
      mode: 0o600,
    },
  );

  const results = await Promise.all(
    Array.from({ length: 4 }, () => ws.runCliAsync(["open", "alpha", "--no-browser"])),
  );
  for (const result of results) expect(result.code).toBe(0);
  const urls = results.map((result) => new URL(result.stdout.trim().split("\n").pop() ?? ""));
  expect(new Set(urls.map((url) => url.port)).size).toBe(1);

  const runtime = ws.readRuntime();
  expect(runtime).not.toBeNull();
  expect(runtime?.token).not.toBe("stale");
  expect(isAlive(runtime?.pid ?? 0)).toBe(true);

  const open = await ws.open("alpha");
  expect(open.port).toBe(Number(urls[0]?.port));
  const boards = await ws.api<BoardsResponse>(open, `/api/gardens/${garden.id}/boards`);
  expect(boards.status).toBe(200);
  expect(boards.body.boards).toHaveLength(2);
});

test("daemon exits after the idle timeout and preserves Garden data across restarts", async () => {
  const garden = ws.initGarden("alpha");
  const first = await ws.open("alpha", { extraEnv: { ATRIUM_IDLE_TIMEOUT_MS: "400" } });
  const before = await ws.api<BoardsResponse>(first, `/api/gardens/${garden.id}/boards`);
  expect(before.status).toBe(200);
  const firstBoards = before.body.boards;
  expect(firstBoards).toHaveLength(2);

  await ws.waitFor(() => !ws.hasRuntimeFile() && !isAlive(first.pid), "daemon idle exit");

  const second = await ws.open("alpha", { extraEnv: { ATRIUM_IDLE_TIMEOUT_MS: "60000" } });
  expect(second.pid).not.toBe(first.pid);
  const after = await ws.api<BoardsResponse>(second, `/api/gardens/${garden.id}/boards`);
  expect(after.status).toBe(200);
  expect(
    after.body.boards.map((board) => [board.id, board.space, board.type, board.title]),
  ).toEqual(firstBoards.map((board) => [board.id, board.space, board.type, board.title]));

  await ws.stopDaemon();
  expect(ws.hasRuntimeFile()).toBe(false);
  const third = await ws.open("alpha");
  const thirdBoards = await ws.api<BoardsResponse>(third, `/api/gardens/${garden.id}/boards`);
  expect(thirdBoards.status).toBe(200);
  expect(thirdBoards.body.boards.map((board) => board.id)).toEqual(
    firstBoards.map((board) => board.id),
  );
});

test("daemon stays alive while a WebSocket UI client is connected", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", { extraEnv: { ATRIUM_IDLE_TIMEOUT_MS: "300" } });
  const socket = await connectSocket(open.port, open.token);

  await Bun.sleep(700);
  expect(ws.hasRuntimeFile()).toBe(true);
  expect(isAlive(open.pid)).toBe(true);
  expect((await ws.api(open, `/api/gardens/${garden.id}/boards`)).status).toBe(200);

  socket.ws.close();
  await ws.waitFor(
    () => !ws.hasRuntimeFile() && !isAlive(open.pid),
    "daemon exit after UI disconnected",
  );
});
