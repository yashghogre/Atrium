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
  cards: CardDto[];
  camera: Camera;
}

interface Camera {
  x: number;
  y: number;
  z: number;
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
  body: { text: string };
  style: Record<string, unknown>;
  rev: number;
  source_paths: string[];
  verified_commit: string | null;
  status: string | null;
  tags: string[];
  updated_by: string | null;
  updated_at: string;
}

interface CardsResponse {
  cards: CardDto[];
}

interface CardResponse {
  card: CardDto;
}

interface CameraResponse {
  camera: Camera;
  rev: number;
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

  const health = await ws.api<{ ok: boolean; pid: number; version: string }>(open, "/api/health");
  expect(health.status).toBe(200);
  expect(health.body.ok).toBe(true);
  expect(health.body.pid).toBe(open.pid);
  expect(health.body.version).toBe("0.1.0");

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

test("malformed percent-encoded path parts return a structured 400 instead of a 500", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  for (const apiPath of [
    "/api/gardens/%E0%A4%A/boards",
    `/api/boards/%E0%A4%A`,
    `/api/cards/%E0%A4%A`,
    `/api/gardens/${garden.id}/settings`.replace(garden.id, "%E0%A4%A"),
  ]) {
    const response = await ws.api<ApiErrorBody>(open, apiPath);
    expect(response.status, apiPath).toBe(400);
    expect(response.body.error.code, apiPath).toBe("invalid");
    expect(response.body.error.message.length, apiPath).toBeGreaterThan(0);
  }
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

test("creates, updates, rejects stale and invalid writes, and deletes text cards through the API", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await ws.api<BoardsResponse>(open, `/api/gardens/${garden.id}/boards`);
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await ws.api<CardsResponse>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: {
      cards: [
        {
          kind: "sticky",
          body: { text: "Remember the milk" },
          x: 40,
          y: 60,
          w: 260,
          h: 180,
          rot: 8,
          style: { tone: "warm", pinned: true },
        },
        { kind: "heading", body: { text: "Sprint 1" } },
      ],
    },
  });
  expect(created.status).toBe(201);
  expect(created.body.cards).toHaveLength(2);
  const sticky = created.body.cards[0];
  const heading = created.body.cards[1];
  if (!sticky || !heading) throw new Error("Expected two created cards");
  expect(sticky).toMatchObject({
    board_id: map.id,
    kind: "sticky",
    body: { text: "Remember the milk" },
    x: 40,
    y: 60,
    w: 260,
    h: 180,
    rot: 8,
    style: { tone: "warm", pinned: true },
    rev: 1,
    parent_id: null,
    tags: [],
    status: null,
    updated_by: "you",
  });
  expect(typeof sticky.id).toBe("string");
  expect(typeof sticky.updated_at).toBe("string");
  expect(heading).toMatchObject({
    board_id: map.id,
    kind: "heading",
    body: { text: "Sprint 1" },
    x: 0,
    y: 0,
    w: 340,
    h: 90,
    rot: 0,
    style: {},
    rev: 1,
  });

  const detail = await ws.api<BoardResponse>(open, `/api/boards/${map.id}`);
  expect(detail.status).toBe(200);
  expect(detail.body.cards).toHaveLength(2);
  expect(detail.body.camera).toEqual({ x: 0, y: 0, z: 1 });
  const listed = await ws.api<CardsResponse>(open, `/api/boards/${map.id}/cards`);
  expect(listed.status).toBe(200);
  expect(listed.body.cards.map((card) => card.id)).toEqual([sticky.id, heading.id]);

  const updated = await ws.api<CardResponse>(open, `/api/cards/${sticky.id}`, {
    method: "PATCH",
    body: {
      patch: {
        body: { text: "Buy oat milk" },
        x: 120,
        y: 140,
        w: 300,
        h: 200,
        rot: -15,
        style: { tone: "cool" },
      },
      expected_rev: 1,
    },
  });
  expect(updated.status).toBe(200);
  expect(updated.body.card).toMatchObject({
    id: sticky.id,
    body: { text: "Buy oat milk" },
    x: 120,
    y: 140,
    w: 300,
    h: 200,
    rot: -15,
    style: { tone: "cool", pinned: true },
    rev: 2,
  });
  expect(updated.body.card.updated_at).toBeString();

  const stale = await ws.api<ApiErrorBody>(open, `/api/cards/${sticky.id}`, {
    method: "PATCH",
    body: { patch: { x: 999 }, expected_rev: 1 },
  });
  expect(stale.status).toBe(409);
  expect(stale.body.error.code).toBe("stale_rev");
  expect(stale.body.error.message.length).toBeGreaterThan(0);
  const unchanged = await ws.api<CardResponse>(open, `/api/cards/${sticky.id}`);
  expect(unchanged.body.card.x).toBe(120);

  for (const body of [
    { cards: [{ kind: "diagram", body: { text: "nope" } }] },
    { cards: [{ kind: "sticky", body: { text: "nope" }, w: -10 }] },
    { cards: [{ kind: "sticky", body: { text: 42 } }] },
    { cards: [] },
  ]) {
    const invalid = await ws.api<ApiErrorBody>(open, `/api/boards/${map.id}/cards`, {
      method: "POST",
      body,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("invalid");
  }
  for (const patch of [{}, { body: { text: 42 } }, { rot: "sideways" }]) {
    const invalid = await ws.api<ApiErrorBody>(open, `/api/cards/${sticky.id}`, {
      method: "PATCH",
      body: { patch, expected_rev: 2 },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("invalid");
  }

  expect(
    (
      await ws.api<ApiErrorBody>(open, "/api/boards/not-a-board/cards", {
        method: "POST",
        body: { cards: [{ kind: "sticky" }] },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await ws.api<ApiErrorBody>(open, "/api/cards/not-a-card", {
        method: "PATCH",
        body: { patch: { x: 1 }, expected_rev: 1 },
      })
    ).status,
  ).toBe(404);
  expect((await ws.api<ApiErrorBody>(open, "/api/cards/not-a-card")).status).toBe(404);

  const staleDelete = await ws.api<ApiErrorBody>(open, `/api/cards/${sticky.id}?expected_rev=1`, {
    method: "DELETE",
  });
  expect(staleDelete.status).toBe(409);
  expect(staleDelete.body.error.code).toBe("stale_rev");
  const deleted = await ws.api<{ ok: boolean; id: string }>(
    open,
    `/api/cards/${sticky.id}?expected_rev=2`,
    { method: "DELETE" },
  );
  expect(deleted.status).toBe(200);
  expect(deleted.body).toMatchObject({ ok: true, id: sticky.id });
  expect(typeof (deleted.body as { change_rev?: number }).change_rev).toBe("number");
  expect((await ws.api<ApiErrorBody>(open, `/api/cards/${sticky.id}`)).status).toBe(404);
  const remaining = await ws.api<CardsResponse>(open, `/api/boards/${map.id}/cards`);
  expect(remaining.body.cards.map((card) => card.id)).toEqual([heading.id]);
});

test("supports all nine text card kinds and persists each board camera across restarts", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await ws.api<BoardsResponse>(open, `/api/gardens/${garden.id}/boards`);
  const map = boards.body.boards.find((board) => board.space === "map");
  const inbox = boards.body.boards.find((board) => board.space === "inbox");
  if (!map || !inbox) throw new Error("Expected Map and Inbox boards");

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
  const created = await ws.api<CardsResponse>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: { cards: kinds.map((kind) => ({ kind, body: { text: `Text for ${kind}` } })) },
  });
  expect(created.status).toBe(201);
  expect(created.body.cards.map((card) => card.kind)).toEqual(kinds);
  for (const card of created.body.cards) {
    expect(card.body.text).toBe(`Text for ${card.kind}`);
    expect(card.w).toBeGreaterThan(0);
    expect(card.h).toBeGreaterThan(0);
  }

  const cameraUpdate = await ws.api<CameraResponse>(open, `/api/boards/${map.id}/camera`, {
    method: "PATCH",
    body: { camera: { x: 120, y: -45, z: 1.5 }, expected_rev: 1 },
  });
  expect(cameraUpdate.status).toBe(200);
  expect(cameraUpdate.body.camera).toEqual({ x: 120, y: -45, z: 1.5 });
  expect(cameraUpdate.body.rev).toBe(2);
  const detail = await ws.api<BoardResponse>(open, `/api/boards/${map.id}`);
  expect(detail.body.camera).toEqual({ x: 120, y: -45, z: 1.5 });

  const staleCamera = await ws.api<ApiErrorBody>(open, `/api/boards/${map.id}/camera`, {
    method: "PATCH",
    body: { camera: { x: 0, y: 0, z: 1 }, expected_rev: 1 },
  });
  expect(staleCamera.status).toBe(409);
  expect(staleCamera.body.error.code).toBe("stale_rev");
  const nextCamera = await ws.api<CameraResponse>(open, `/api/boards/${map.id}/camera`, {
    method: "PATCH",
    body: { camera: { x: 30, y: 40, z: 0.8 }, expected_rev: 2 },
  });
  expect(nextCamera.status).toBe(200);
  expect(nextCamera.body.camera).toEqual({ x: 30, y: 40, z: 0.8 });

  for (const camera of [
    { x: 0, y: 0, z: 0 },
    { x: "0", y: 0, z: 1 },
    { x: 0, y: 0 },
  ]) {
    const invalid = await ws.api<ApiErrorBody>(open, `/api/boards/${map.id}/camera`, {
      method: "PATCH",
      body: { camera, expected_rev: 3 },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("invalid");
  }
  expect(
    (
      await ws.api<ApiErrorBody>(open, "/api/boards/not-a-board/camera", {
        method: "PATCH",
        body: { camera: { x: 0, y: 0, z: 1 }, expected_rev: 1 },
      })
    ).status,
  ).toBe(404);

  const inboxCamera = await ws.api<CameraResponse>(open, `/api/boards/${inbox.id}/camera`, {
    method: "PATCH",
    body: { camera: { x: 5, y: 6, z: 1.2 }, expected_rev: 1 },
  });
  expect(inboxCamera.status).toBe(200);

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const mapAfter = await ws.api<BoardResponse>(reopened, `/api/boards/${map.id}`);
  expect(mapAfter.body.camera).toEqual({ x: 30, y: 40, z: 0.8 });
  expect(mapAfter.body.cards).toHaveLength(9);
  const inboxAfter = await ws.api<BoardResponse>(reopened, `/api/boards/${inbox.id}`);
  expect(inboxAfter.body.camera).toEqual({ x: 5, y: 6, z: 1.2 });
});

test("device-frame Cards store inline text, default and update their frame variant, and reject invalid frames", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await ws.api<BoardsResponse>(open, `/api/gardens/${open.gardenId}/boards`);
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await ws.api<{
    cards: Array<{
      id: string;
      kind: string;
      body: { text: string; frame?: string };
      rev: number;
    }>;
  }>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: {
      cards: [
        {
          kind: "device",
          body: { text: "Desktop screen", frame: "desktop" },
          x: 40,
          y: 60,
        },
        { kind: "device", body: { text: "Default phone" } },
      ],
    },
  });
  expect(created.status).toBe(201);
  const [desktop, phone] = created.body.cards;
  if (!desktop || !phone) throw new Error("Expected two device cards");
  expect(desktop).toMatchObject({
    kind: "device",
    body: { text: "Desktop screen", frame: "desktop" },
    rev: 1,
  });
  expect(phone).toMatchObject({
    kind: "device",
    body: { text: "Default phone", frame: "phone" },
  });

  const updated = await ws.api<{
    card: { kind: string; body: { text: string; frame?: string }; rev: number };
  }>(open, `/api/cards/${desktop.id}`, {
    method: "PATCH",
    body: { patch: { body: { frame: "tablet" } }, expected_rev: 1 },
  });
  expect(updated.status).toBe(200);
  expect(updated.body.card).toMatchObject({
    kind: "device",
    body: { text: "Desktop screen", frame: "tablet" },
    rev: 2,
  });

  const badFrame = await ws.api<ApiErrorBody>(open, `/api/cards/${phone.id}`, {
    method: "PATCH",
    body: { patch: { body: { frame: "watch" } }, expected_rev: 1 },
  });
  expect(badFrame.status).toBe(400);
  expect(badFrame.body.error.code).toBe("invalid");
  const badCreate = await ws.api<ApiErrorBody>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "device", body: { text: "Bad", frame: "watch" } }] },
  });
  expect(badCreate.status).toBe(400);
  expect(badCreate.body.error.code).toBe("invalid");
  const fetched = await ws.api<{ card: { body: { text: string; frame?: string } } }>(
    open,
    `/api/cards/${desktop.id}`,
  );
  expect(fetched.status).toBe(200);
  expect(fetched.body.card.body).toEqual({ text: "Desktop screen", frame: "tablet" });
});
