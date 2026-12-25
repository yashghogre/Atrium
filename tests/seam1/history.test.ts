import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

interface BoardDto {
  id: string;
  title: string;
  space: string;
  status: string;
  rev: number;
  card_count: number;
}

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  body: { text: string };
  rev: number;
  parent_id: string | null;
}

interface EdgeDto {
  id: string;
  board_id: string;
  rev: number;
}

interface ChangeDto {
  rev: number;
  actor: string;
  actor_kind: string;
  op: string;
  board_id: string | null;
  node_id: string | null;
  patch: {
    summary?: string;
    items: Array<{
      type: string;
      id: string;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    }>;
    orders: Array<{ space: string; before: unknown[]; after: unknown[] }>;
  };
  created_at: string;
  reverted_by_rev: number | null;
}

interface ChangesResponse {
  garden_id: string;
  latest_rev: number;
  changes: ChangeDto[];
}

interface RevertResponse {
  ok: boolean;
  reverted_rev: number;
  rev: number;
  ids: string[];
  summary: string;
  change: ChangeDto;
}

interface WsEvent {
  type: string;
  garden_id: string;
  origin: string | null;
  change_rev: number | null;
  actor: string;
  actor_kind: string;
  op: string;
  board_id: string | null;
  node_id: string | null;
  changed: { boards: string[]; cards: string[]; edges: string[] };
  board_rev?: number;
  created_at: string;
}

interface ErrorBody {
  error?: { code?: string; message?: string };
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

function agentHeaders(label = "Claude Code"): Record<string, string> {
  return {
    "x-atrium-actor-kind": "agent",
    "x-atrium-actor": encodeURIComponent(label),
  };
}

async function boardForSpace(open: OpenResult, space: string): Promise<BoardDto> {
  const listed = await ws.api<{ boards: BoardDto[] }>(open, `/api/gardens/${open.gardenId}/boards`);
  const board = listed.body.boards.find((item) => item.space === space);
  if (!board) throw new Error(`Expected ${space} board`);
  return board;
}

async function createCard(
  open: OpenResult,
  boardId: string,
  text: string,
  headers?: Record<string, string>,
): Promise<{ card: CardDto; change_rev: number }> {
  const response = await ws.api<{ cards: CardDto[]; change_rev: number } & ErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    {
      method: "POST",
      body: { cards: [{ kind: "sticky", body: { text } }] },
      headers,
    },
  );
  expect(response.status).toBe(201);
  const card = response.body.cards[0];
  if (!card) throw new Error("Expected created card");
  return { card, change_rev: response.body.change_rev };
}

async function getCard(open: OpenResult, cardId: string): Promise<CardDto | null> {
  const response = await ws.api<{ card: CardDto } & ErrorBody>(open, `/api/cards/${cardId}`);
  return response.status === 200 ? (response.body.card ?? null) : null;
}

async function patchCard(
  open: OpenResult,
  cardId: string,
  patch: Record<string, unknown>,
  expectedRev?: number,
  headers?: Record<string, string>,
): Promise<{ status: number; body: { card?: CardDto; change_rev?: number } & ErrorBody }> {
  const body: Record<string, unknown> = { patch };
  if (expectedRev !== undefined) body.expected_rev = expectedRev;
  return ws.api<{ card?: CardDto; change_rev?: number } & ErrorBody>(open, `/api/cards/${cardId}`, {
    method: "PATCH",
    body,
    headers,
  });
}

async function getChanges(
  open: OpenResult,
  query = "",
): Promise<{ status: number; body: ChangesResponse & ErrorBody }> {
  return ws.api<ChangesResponse & ErrorBody>(open, `/api/gardens/${open.gardenId}/changes${query}`);
}

async function connectWs(
  port: number,
  token: string,
): Promise<{
  events: WsEvent[];
  waitFor: (predicate: (event: WsEvent) => boolean) => Promise<WsEvent>;
  close: () => void;
}> {
  const events: WsEvent[] = [];
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}&client=test&origin=tab-test`,
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WebSocket hello timed out")), 3000);
    socket.addEventListener("message", (event) => {
      const data = JSON.parse(String(event.data)) as { type?: string };
      if (data.type === "hello") {
        clearTimeout(timer);
        resolve();
        return;
      }
      if (data.type === "change") events.push(data as WsEvent);
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("WebSocket connection failed"));
    });
  });
  return {
    events,
    waitFor: async (predicate) => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const found = events.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("Timed out waiting for a WebSocket change event");
    },
    close: () => socket.close(),
  };
}

async function undo(
  open: OpenResult,
): Promise<{ status: number; body: RevertResponse & ErrorBody }> {
  return ws.api<RevertResponse & ErrorBody>(open, `/api/gardens/${open.gardenId}/undo`, {
    method: "POST",
  });
}

async function revert(
  open: OpenResult,
  rev: number,
  headers: Record<string, string> = agentHeaders(),
): Promise<{ status: number; body: RevertResponse & ErrorBody }> {
  const dryRun = await ws.api<
    RevertResponse & ErrorBody & { confirmation_token?: string; dry_run?: boolean }
  >(open, `/api/gardens/${open.gardenId}/changes/${rev}/revert`, {
    method: "POST",
    headers,
    body: { dry_run: true },
  });
  if (dryRun.status !== 200 || !dryRun.body.confirmation_token) {
    return dryRun as { status: number; body: RevertResponse & ErrorBody };
  }
  return ws.api<RevertResponse & ErrorBody>(
    open,
    `/api/gardens/${open.gardenId}/changes/${rev}/revert`,
    {
      method: "POST",
      headers,
      body: { confirmation_token: dryRun.body.confirmation_token },
    },
  );
}

test("writes require expected_rev, reject stale revisions and leave data unchanged", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");

  const missingBoardRev = await ws.api<ErrorBody>(open, `/api/boards/${map.id}`, {
    method: "PATCH",
    body: { title: "Nope" },
  });
  expect(missingBoardRev.status).toBe(400);
  expect(missingBoardRev.body.error?.code).toBe("invalid");

  const createdBoard = await ws.api<{ board: BoardDto }>(open, `/api/gardens/${garden.id}/boards`, {
    method: "POST",
    body: { template: "decision", space: "work", title: "Plan" },
  });
  expect(createdBoard.status).toBe(201);
  const board = createdBoard.body.board;
  expect(board.rev).toBe(1);

  const missingBoardRev2 = await ws.api<ErrorBody>(open, `/api/boards/${board.id}`, {
    method: "PATCH",
    body: { title: "Changed" },
  });
  expect(missingBoardRev2.status).toBe(400);
  expect(missingBoardRev2.body.error?.code).toBe("invalid");
  const staleBoard = await ws.api<ErrorBody>(open, `/api/boards/${board.id}`, {
    method: "PATCH",
    body: { title: "Changed", expected_rev: 99 },
  });
  expect(staleBoard.status).toBe(409);
  expect(staleBoard.body.error?.code).toBe("stale_rev");
  const unchangedBoard = await ws.api<{ board: BoardDto }>(open, `/api/boards/${board.id}`);
  expect(unchangedBoard.body.board).toMatchObject({ title: "Plan", rev: 1 });
  const renamed = await ws.api<{ board: BoardDto }>(open, `/api/boards/${board.id}`, {
    method: "PATCH",
    body: { title: "Renamed", expected_rev: 1 },
  });
  expect(renamed.status).toBe(200);
  expect(renamed.body.board).toMatchObject({ title: "Renamed", rev: 2 });

  const { card } = await createCard(open, map.id, "Original");
  expect(card.rev).toBe(1);
  const missingCardRev = await patchCard(open, card.id, { body: { text: "Nope" } });
  expect(missingCardRev.status).toBe(400);
  expect(missingCardRev.body.error?.code).toBe("invalid");
  const staleCard = await patchCard(open, card.id, { body: { text: "Nope" } }, 99);
  expect(staleCard.status).toBe(409);
  expect(staleCard.body.error?.code).toBe("stale_rev");
  expect((await getCard(open, card.id))?.body.text).toBe("Original");
  const freshCard = await patchCard(open, card.id, { body: { text: "Updated" } }, 1);
  expect(freshCard.status).toBe(200);
  expect(freshCard.body.card).toMatchObject({ body: { text: "Updated" }, rev: 2 });

  const missingDelete = await ws.api<ErrorBody>(open, `/api/cards/${card.id}`, {
    method: "DELETE",
  });
  expect(missingDelete.status).toBe(400);
  expect(missingDelete.body.error?.code).toBe("invalid");
  const staleDelete = await ws.api<ErrorBody>(open, `/api/cards/${card.id}?expected_rev=1`, {
    method: "DELETE",
  });
  expect(staleDelete.status).toBe(409);
  expect(staleDelete.body.error?.code).toBe("stale_rev");
  expect(await getCard(open, card.id)).not.toBeNull();
  const deleted = await ws.api<{ ok: boolean; id: string; change_rev: number }>(
    open,
    `/api/cards/${card.id}?expected_rev=2`,
    { method: "DELETE" },
  );
  expect(deleted.status).toBe(200);
  expect(deleted.body).toMatchObject({ ok: true, id: card.id });
  expect(typeof deleted.body.change_rev).toBe("number");
  expect(await getCard(open, card.id)).toBeNull();

  const { card: a } = await createCard(open, map.id, "A");
  const { card: b } = await createCard(open, map.id, "B");
  const edgeResponse = await ws.api<{ edges: EdgeDto[]; change_rev: number }>(
    open,
    `/api/boards/${map.id}/edges`,
    { method: "POST", body: { edges: [{ from_id: a.id, to_id: b.id, label: "links" }] } },
  );
  expect(edgeResponse.status).toBe(201);
  const edge = edgeResponse.body.edges[0];
  if (!edge) throw new Error("Expected created edge");

  const missingEdgeRev = await ws.api<ErrorBody>(open, `/api/edges/${edge.id}`, {
    method: "DELETE",
  });
  expect(missingEdgeRev.status).toBe(400);
  expect(missingEdgeRev.body.error?.code).toBe("invalid");
  const staleEdge = await ws.api<ErrorBody>(open, `/api/edges/${edge.id}?expected_rev=7`, {
    method: "DELETE",
  });
  expect(staleEdge.status).toBe(409);
  expect(staleEdge.body.error?.code).toBe("stale_rev");
  const missingBatchRev = await ws.api<ErrorBody>(open, "/api/edges", {
    method: "DELETE",
    body: { edges: [{ id: edge.id }] },
  });
  expect(missingBatchRev.status).toBe(400);
  expect(missingBatchRev.body.error?.code).toBe("invalid");
  const staleBatch = await ws.api<ErrorBody>(open, "/api/edges", {
    method: "DELETE",
    body: { edges: [{ id: edge.id, expected_rev: 7 }] },
  });
  expect(staleBatch.status).toBe(409);
  expect(staleBatch.body.error?.code).toBe("stale_rev");
  const boardDetail = await ws.api<{ edges: EdgeDto[] }>(open, `/api/boards/${map.id}`);
  expect(boardDetail.body.edges.map((item) => item.id)).toEqual([edge.id]);
  const deletedEdge = await ws.api<{ ok: boolean; change_rev: number }>(
    open,
    `/api/edges/${edge.id}?expected_rev=${edge.rev}`,
    { method: "DELETE" },
  );
  expect(deletedEdge.status).toBe(200);
  expect(typeof deletedEdge.body.change_rev).toBe("number");

  const currentMap = await boardForSpace(open, "map");
  const missingCameraRev = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/camera`, {
    method: "PATCH",
    body: { camera: { x: 1, y: 2, z: 1 } },
  });
  expect(missingCameraRev.status).toBe(400);
  expect(missingCameraRev.body.error?.code).toBe("invalid");
  const staleCamera = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/camera`, {
    method: "PATCH",
    body: { camera: { x: 9, y: 9, z: 2 }, expected_rev: currentMap.rev + 5 },
  });
  expect(staleCamera.status).toBe(409);
  expect(staleCamera.body.error?.code).toBe("stale_rev");
  const mapDetail = await ws.api<{ camera: { x: number; y: number; z: number } }>(
    open,
    `/api/boards/${map.id}`,
  );
  expect(mapDetail.body.camera).toEqual({ x: 0, y: 0, z: 1 });
  const cameraUpdate = await ws.api<{ camera: unknown; rev: number }>(
    open,
    `/api/boards/${map.id}/camera`,
    { method: "PATCH", body: { camera: { x: 5, y: 6, z: 1.2 }, expected_rev: currentMap.rev } },
  );
  expect(cameraUpdate.status).toBe(200);
  expect(cameraUpdate.body.rev).toBe(currentMap.rev + 1);
});

test("change log records actor, operation, revision and invertible snapshots", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");

  const { card, change_rev: createRev } = await createCard(open, map.id, "Before");
  const patched = await patchCard(open, card.id, { body: { text: "After" } }, 1);
  expect(patched.status).toBe(200);
  const updateRev = patched.body.change_rev;
  expect(typeof updateRev).toBe("number");

  const agentCard = await createCard(open, map.id, "Agent note", agentHeaders("Builder Bot"));
  expect(typeof agentCard.change_rev).toBe("number");

  const boardRes = await ws.api<{ board: BoardDto; change_rev: number }>(
    open,
    `/api/gardens/${garden.id}/boards`,
    { method: "POST", body: { template: "plan", space: "work", title: "Tracked plan" } },
  );
  expect(boardRes.status).toBe(201);
  const boardChangeRev = boardRes.body.change_rev;

  const failed = await patchCard(open, card.id, { body: { text: "Stale" } }, 1);
  expect(failed.status).toBe(409);
  const camera = await ws.api<{ rev: number }>(open, `/api/boards/${map.id}/camera`, {
    method: "PATCH",
    body: { camera: { x: 2, y: 3, z: 1 }, expected_rev: (await boardForSpace(open, "map")).rev },
  });
  expect(camera.status).toBe(200);

  const all = await getChanges(open);
  expect(all.status).toBe(200);
  expect(all.body.garden_id).toBe(garden.id);
  const changes = all.body.changes;
  expect(changes.map((change) => change.rev)).toEqual([
    1,
    2,
    3,
    4,
    ...(changes.length > 4 ? changes.slice(4).map((change) => change.rev) : []),
  ]);
  expect(all.body.latest_rev).toBe(changes[changes.length - 1]?.rev ?? 0);
  expect(changes).toHaveLength(4);
  expect(all.body.latest_rev).toBe(boardChangeRev);

  const created = changes.find((change) => change.rev === createRev);
  expect(created).toMatchObject({
    actor: "person",
    actor_kind: "person",
    op: "cards.create",
    board_id: map.id,
    node_id: card.id,
    reverted_by_rev: null,
  });
  expect(created?.patch.items[0]).toMatchObject({ type: "card", id: card.id, before: null });
  expect(created?.patch.items[0]?.after?.body_json).toContain("Before");

  const updated = changes.find((change) => change.rev === updateRev);
  expect(updated).toMatchObject({
    actor: "person",
    actor_kind: "person",
    op: "cards.update",
    board_id: map.id,
  });
  const updateItem = updated?.patch.items.find((item) => item.type === "card");
  expect(updateItem?.before?.body_json).toContain("Before");
  expect(updateItem?.after?.body_json).toContain("After");
  expect(updateItem?.before?.rev).toBe(1);
  expect(updateItem?.after?.rev).toBe(2);

  const agentChange = changes.find((change) => change.rev === agentCard.change_rev);
  expect(agentChange).toMatchObject({
    actor: "Builder Bot",
    actor_kind: "agent",
    op: "cards.create",
    node_id: agentCard.card.id,
  });

  const boardChange = changes.find((change) => change.rev === boardChangeRev);
  expect(boardChange).toMatchObject({
    actor: "person",
    actor_kind: "person",
    op: "board.create",
    board_id: boardRes.body.board.id,
  });
  expect(boardChange?.patch.items.filter((item) => item.type === "board")).toHaveLength(1);
  expect(boardChange?.patch.items.filter((item) => item.type === "card").length).toBeGreaterThan(0);
  expect(boardChange?.patch.orders.length).toBeGreaterThan(0);

  const since = await getChanges(open, "?since=2");
  expect(since.status).toBe(200);
  expect(since.body.changes.map((change) => change.rev)).toEqual([3, 4]);
  const filtered = await getChanges(open, `?since=0&board_id=${encodeURIComponent(map.id)}`);
  expect(filtered.body.changes.map((change) => change.rev)).toEqual([1, 2, 3]);

  const unauth = await ws.api<ErrorBody>(open, `/api/gardens/${garden.id}/changes`, {
    token: null,
  });
  expect(unauth.status).toBe(401);
  const unknown = await ws.api<ErrorBody>(open, "/api/gardens/nope/changes");
  expect(unknown.status).toBe(404);
  expect(unknown.body.error?.code).toBe("not_found");
  const badSince = await getChanges(open, "?since=abc");
  expect(badSince.status).toBe(400);
  expect(badSince.body.error?.code).toBe("invalid");
});

test("person undo reverts only the person's latest un-reverted edit and never agent edits", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");

  const { card: a, change_rev: createARev } = await createCard(open, map.id, "A");
  const { card: b } = await createCard(open, map.id, "B");
  const firstEdit = await patchCard(open, a.id, { body: { text: "Person A" } }, 1);
  expect(firstEdit.status).toBe(200);
  const firstEditRev = firstEdit.body.change_rev as number;
  const agentEdit = await patchCard(open, b.id, { body: { text: "Agent B" } }, 1, agentHeaders());
  expect(agentEdit.status).toBe(200);
  const secondEdit = await patchCard(open, a.id, { body: { text: "Person A2" } }, 2);
  expect(secondEdit.status).toBe(200);
  const secondEditRev = secondEdit.body.change_rev as number;

  const undone1 = await undo(open);
  expect(undone1.status).toBe(200);
  expect(undone1.body).toMatchObject({
    ok: true,
    reverted_rev: secondEditRev,
    change: { actor: "person", actor_kind: "person", op: "undo" },
  });
  expect((await getCard(open, a.id))?.body.text).toBe("Person A");
  expect((await getCard(open, a.id))?.rev).toBe(4);
  expect((await getCard(open, b.id))?.body.text).toBe("Agent B");
  expect((await getCard(open, b.id))?.rev).toBe(2);

  const logAfterUndo = await getChanges(open, "?since=0");
  const undoneRow = logAfterUndo.body.changes.find((change) => change.rev === secondEditRev);
  expect(undoneRow?.reverted_by_rev).toBe(undone1.body.rev);
  const undoRow = logAfterUndo.body.changes.find((change) => change.rev === undone1.body.rev);
  expect(undoRow).toMatchObject({ actor: "person", actor_kind: "person", op: "undo" });
  expect(undoRow?.patch.items.some((item) => item.id === b.id)).toBe(false);

  const undone2 = await undo(open);
  expect(undone2.status).toBe(200);
  expect(undone2.body.reverted_rev).toBe(firstEditRev);
  expect((await getCard(open, a.id))?.body.text).toBe("A");
  expect((await getCard(open, b.id))?.body.text).toBe("Agent B");

  // The next person change is creating B, but an agent edited B afterwards, so undo
  // refuses with stale_rev instead of erasing the agent's text.
  const blocked = await undo(open);
  expect(blocked.status).toBe(409);
  expect(blocked.body.error?.code).toBe("stale_rev");
  expect((await getCard(open, b.id))?.body.text).toBe("Agent B");
  expect((await getCard(open, a.id))?.body.text).toBe("A");
  expect(createARev).toBe(1);
});

test("undo with only agent changes fails structured without changing anything", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");
  const { card } = await createCard(open, map.id, "Agent only", agentHeaders());
  const before = await getChanges(open);
  const result = await undo(open);
  expect(result.status).toBe(404);
  expect(result.body.error?.code).toBe("not_found");
  const after = await getChanges(open);
  expect(after.body.latest_rev).toBe(before.body.latest_rev);
  expect((await getCard(open, card.id))?.body.text).toBe("Agent only");
});

test("revert_change restores prior state and rejects person, double and missing reverts", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");

  const { card, change_rev: personCreateRev } = await createCard(open, map.id, "Original");
  const agentUpdate = await patchCard(
    open,
    card.id,
    { body: { text: "Agent text" } },
    1,
    agentHeaders(),
  );
  expect(agentUpdate.status).toBe(200);
  const agentUpdateRev = agentUpdate.body.change_rev as number;
  expect((await getCard(open, card.id))?.rev).toBe(2);

  const reverted = await revert(open, agentUpdateRev);
  expect(reverted.status).toBe(200);
  expect(reverted.body).toMatchObject({
    ok: true,
    reverted_rev: agentUpdateRev,
    change: { actor: "Claude Code", actor_kind: "agent", op: "revert" },
  });
  expect(reverted.body.change.rev).toBeGreaterThan(agentUpdateRev);
  const restored = await getCard(open, card.id);
  expect(restored).toMatchObject({ body: { text: "Original" }, rev: 3 });
  const log = await getChanges(open);
  expect(log.body.changes.find((change) => change.rev === agentUpdateRev)?.reverted_by_rev).toBe(
    reverted.body.rev,
  );
  const revertRow = log.body.changes.find((change) => change.rev === reverted.body.rev);
  expect(revertRow?.op).toBe("revert");
  expect(revertRow?.patch.items[0]).toMatchObject({ type: "card", id: card.id });
  expect(revertRow?.patch.items[0]?.before?.body_json).toContain("Agent text");
  expect(revertRow?.patch.items[0]?.after?.body_json).toContain("Original");

  const doubleRevert = await revert(open, agentUpdateRev);
  expect(doubleRevert.status).toBe(400);
  expect(doubleRevert.body.error?.code).toBe("invalid");
  expect((await getCard(open, card.id))?.body.text).toBe("Original");

  const personRevert = await revert(open, personCreateRev);
  expect(personRevert.status).toBe(403);
  expect(personRevert.body.error?.code).toBe("forbidden");
  expect((await getCard(open, card.id))?.body.text).toBe("Original");

  const missing = await revert(open, 999);
  expect(missing.status).toBe(404);
  expect(missing.body.error?.code).toBe("not_found");
  const invalid = await ws.api<ErrorBody>(
    open,
    `/api/gardens/${open.gardenId}/changes/not-a-rev/revert`,
    { method: "POST", headers: agentHeaders() },
  );
  expect(invalid.status).toBe(400);
  expect(invalid.body.error?.code).toBe("invalid");

  const agentCreate = await createCard(open, map.id, "Temporary agent card", agentHeaders());
  const removeCreated = await revert(open, agentCreate.change_rev);
  expect(removeCreated.status).toBe(200);
  expect(await getCard(open, agentCreate.card.id)).toBeNull();

  // Agent deletes a card with an edge; reverting the delete restores the card and edge.
  const { card: x } = await createCard(open, map.id, "X");
  const { card: y } = await createCard(open, map.id, "Y");
  const edgeRes = await ws.api<{ edges: EdgeDto[] }>(open, `/api/boards/${map.id}/edges`, {
    method: "POST",
    body: { edges: [{ from_id: x.id, to_id: y.id, label: "between" }] },
  });
  const edge = edgeRes.body.edges[0];
  if (!edge) throw new Error("Expected edge");
  const agentDelete = await ws.api<{ ok: boolean; change_rev: number }>(
    open,
    `/api/cards/${x.id}?expected_rev=1`,
    { method: "DELETE", headers: agentHeaders() },
  );
  expect(agentDelete.status).toBe(200);
  expect(await getCard(open, x.id)).toBeNull();
  const restoredDelete = await revert(open, agentDelete.body.change_rev);
  expect(restoredDelete.status).toBe(200);
  const restoredX = await getCard(open, x.id);
  expect(restoredX).toMatchObject({ body: { text: "X" }, rev: 2 });
  const detailAfter = await ws.api<{ edges: EdgeDto[] }>(open, `/api/boards/${map.id}`);
  expect(detailAfter.body.edges.find((item) => item.id === edge.id)).toMatchObject({
    label: "between",
  });

  // A later edit to the same card blocks reverting an older agent change.
  const laterAgent = await patchCard(
    open,
    card.id,
    { body: { text: "Agent second" } },
    3,
    agentHeaders(),
  );
  expect(laterAgent.status).toBe(200);
  const laterAgentRev = laterAgent.body.change_rev as number;
  const personLater = await patchCard(open, card.id, { body: { text: "Person newer" } }, 4);
  expect(personLater.status).toBe(200);
  const conflict = await revert(open, laterAgentRev);
  expect(conflict.status).toBe(409);
  expect(conflict.body.error?.code).toBe("stale_rev");
  expect((await getCard(open, card.id))?.body.text).toBe("Person newer");

  const keepBoard = await ws.api<{ board: BoardDto }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
    { method: "POST", body: { type: "decision", space: "work", title: "Keep" } },
  );
  expect(keepBoard.status).toBe(201);
  const keep = keepBoard.body.board;
  const agentBoard = await ws.api<{ board: BoardDto; change_rev: number }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
    {
      method: "POST",
      body: { template: "plan", space: "work", title: "Agent plan", order: 0 },
      headers: agentHeaders(),
    },
  );
  expect(agentBoard.status).toBe(201);
  const listWithAgent = await ws.api<{ boards: BoardDto[] }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  expect(
    listWithAgent.body.boards
      .filter((item) => item.space === "work")
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((item) => item.id)
      .sort(),
  ).toEqual([keep.id, agentBoard.body.board.id].sort());
  const revertedBoardCreate = await revert(open, agentBoard.body.change_rev);
  expect(revertedBoardCreate.status).toBe(200);
  expect((await ws.api<ErrorBody>(open, `/api/boards/${agentBoard.body.board.id}`)).status).toBe(
    404,
  );
  const listAfterBoardRevert = await ws.api<{ boards: BoardDto[] }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const workAfter = listAfterBoardRevert.body.boards.filter((item) => item.space === "work");
  expect(workAfter.map((item) => item.id)).toEqual([keep.id]);
  expect(workAfter[0]?.rev).toBe(1);

  const agentArchive = await ws.api<{ board: BoardDto; change_rev: number }>(
    open,
    `/api/boards/${keep.id}`,
    { method: "PATCH", body: { archive: true, expected_rev: 1 }, headers: agentHeaders() },
  );
  expect(agentArchive.status).toBe(200);
  expect(agentArchive.body.board).toMatchObject({ space: "archive", status: "archived" });
  const revertedArchive = await revert(open, agentArchive.body.change_rev);
  expect(revertedArchive.status).toBe(200);
  const restoredBoard = await ws.api<{ board: BoardDto }>(open, `/api/boards/${keep.id}`);
  expect(restoredBoard.body.board).toMatchObject({
    title: "Keep",
    space: "work",
    status: "active",
    rev: 3,
  });
});

test("WebSocket clients receive structured change events after HTTP writes", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const client = await connectWs(open.port, open.token);
  try {
    const map = await boardForSpace(open, "map");
    const created = await ws.api<{ cards: CardDto[]; change_rev: number }>(
      open,
      `/api/boards/${map.id}/cards`,
      {
        method: "POST",
        body: { cards: [{ kind: "sticky", body: { text: "Live" } }] },
        headers: { "x-atrium-origin": "tab-one" },
      },
    );
    expect(created.status).toBe(201);
    const card = created.body.cards[0];
    if (!card) throw new Error("Expected card");
    const createEvent = await client.waitFor(
      (event) => event.op === "cards.create" && event.changed.cards.includes(card.id),
    );
    expect(createEvent).toMatchObject({
      type: "change",
      garden_id: open.gardenId,
      origin: "tab-one",
      change_rev: created.body.change_rev,
      actor: "person",
      actor_kind: "person",
      op: "cards.create",
      board_id: map.id,
      changed: { cards: [card.id] },
    });

    const agentPatch = await patchCard(
      open,
      card.id,
      { body: { text: "Agent live" } },
      1,
      agentHeaders("Live Agent"),
    );
    expect(agentPatch.status).toBe(200);
    const updateEvent = await client.waitFor(
      (event) => event.op === "cards.update" && event.changed.cards.includes(card.id),
    );
    expect(updateEvent).toMatchObject({
      origin: null,
      actor: "Live Agent",
      actor_kind: "agent",
      op: "cards.update",
      board_id: map.id,
      change_rev: agentPatch.body.change_rev,
    });

    const currentMap = await boardForSpace(open, "map");
    const camera = await ws.api<{ rev: number }>(open, `/api/boards/${map.id}/camera`, {
      method: "PATCH",
      body: { camera: { x: 10, y: 20, z: 1.5 }, expected_rev: currentMap.rev },
    });
    expect(camera.status).toBe(200);
    const cameraEvent = await client.waitFor((event) => event.op === "board.camera");
    expect(cameraEvent).toMatchObject({
      change_rev: null,
      op: "board.camera",
      board_id: map.id,
      board_rev: camera.body.rev,
      changed: { boards: [map.id], cards: [], edges: [] },
    });
  } finally {
    client.close();
  }
});

test("change history, revert markers and revisions persist across a daemon restart", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");
  const { card } = await createCard(open, map.id, "Start");
  const agentEdit = await patchCard(
    open,
    card.id,
    { body: { text: "Agent edit" } },
    1,
    agentHeaders(),
  );
  const agentRev = agentEdit.body.change_rev as number;
  const reverted = await revert(open, agentRev);
  expect(reverted.status).toBe(200);
  const beforeRestart = await getChanges(open);

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const afterRestart = await getChanges(reopened);
  expect(afterRestart.status).toBe(200);
  expect(afterRestart.body).toEqual(beforeRestart.body);
  expect((await getCard(reopened, card.id))?.body.text).toBe("Start");
  expect((await getCard(reopened, card.id))?.rev).toBe(3);

  const doubleRevert = await revert(reopened, agentRev);
  expect(doubleRevert.status).toBe(400);
  expect(doubleRevert.body.error?.code).toBe("invalid");

  const next = await patchCard(reopened, card.id, { body: { text: "After restart" } }, 3);
  expect(next.status).toBe(200);
  expect(next.body.card).toMatchObject({ body: { text: "After restart" }, rev: 4 });
  const logAfter = await getChanges(reopened);
  expect(logAfter.body.latest_rev).toBe((afterRestart.body.latest_rev ?? 0) + 1);
});

test("revert_change requires an actor-bound confirmation token that expires", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha", { extraEnv: { ATRIUM_CONFIRM_TTL_MS: "150" } });
  const map = await boardForSpace(open, "map");
  const { card } = await createCard(open, map.id, "Original");
  const agentEdit = await patchCard(
    open,
    card.id,
    { body: { text: "Agent text" } },
    1,
    agentHeaders("Revert Bot"),
  );
  expect(agentEdit.status).toBe(200);
  const rev = agentEdit.body.change_rev as number;
  const endpoint = `/api/gardens/${open.gardenId}/changes/${rev}/revert`;

  const missingToken = await ws.api<ErrorBody>(open, endpoint, {
    method: "POST",
    headers: agentHeaders("Revert Bot"),
  });
  expect(missingToken.status).toBe(400);
  expect(missingToken.body.error?.code).toBe("invalid");

  const dry = await ws.api<{
    confirmation_token: string;
    summary: string;
    would_revert: { rev: number; actor: string; op: string };
  }>(open, endpoint, {
    method: "POST",
    headers: agentHeaders("Revert Bot"),
    body: { dry_run: true },
  });
  expect(dry.status).toBe(200);
  expect(dry.body.summary).toContain("Would revert");
  expect(dry.body.would_revert).toMatchObject({ rev, actor: "Revert Bot", op: "cards.update" });

  const wrongActor = await ws.api<ErrorBody>(open, endpoint, {
    method: "POST",
    headers: agentHeaders("Other Bot"),
    body: { confirmation_token: dry.body.confirmation_token },
  });
  expect(wrongActor.status).toBe(403);
  expect(wrongActor.body.error?.code).toBe("forbidden");
  expect((await getCard(open, card.id))?.body.text).toBe("Agent text");

  await Bun.sleep(220);
  const expired = await ws.api<ErrorBody>(open, endpoint, {
    method: "POST",
    headers: agentHeaders("Revert Bot"),
    body: { confirmation_token: dry.body.confirmation_token },
  });
  expect(expired.status).toBe(400);
  expect(expired.body.error?.code).toBe("invalid");
  expect(expired.body.error?.message).toContain("expired");
  expect((await getCard(open, card.id))?.body.text).toBe("Agent text");

  const fresh = await ws.api<{ confirmation_token: string }>(open, endpoint, {
    method: "POST",
    headers: agentHeaders("Revert Bot"),
    body: { dry_run: true },
  });
  expect(fresh.status).toBe(200);
  const reverted = await ws.api<{ ok: boolean }>(open, endpoint, {
    method: "POST",
    headers: agentHeaders("Revert Bot"),
    body: { confirmation_token: fresh.body.confirmation_token },
  });
  expect(reverted.status).toBe(200);
  expect((await getCard(open, card.id))?.body.text).toBe("Original");

  const reused = await ws.api<ErrorBody>(open, endpoint, {
    method: "POST",
    headers: agentHeaders("Revert Bot"),
    body: { confirmation_token: fresh.body.confirmation_token },
  });
  expect(reused.status).toBe(400);
  expect(reused.body.error?.code).toBe("invalid");
});

test("undo and revert of a template-created Board fail stale after editing its copied diagram", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const source = await ws.api<{ board: BoardDto } & ErrorBody>(
    open,
    `/api/gardens/${garden.id}/boards`,
    { method: "POST", body: { type: "plan", space: "work", title: "Template source" } },
  );
  expect(source.status).toBe(201);
  const sourceDiagram = await ws.api<{ diagram: { id: string } } & ErrorBody>(
    open,
    `/api/boards/${source.body.board.id}/diagrams`,
    { method: "POST", body: { diagram_type: "flowchart", title: "Source diagram" } },
  );
  expect(sourceDiagram.status).toBe(201);
  const saved = await ws.api<{ template: { id: string } } & ErrorBody>(
    open,
    `/api/boards/${source.body.board.id}/templates`,
    { method: "POST", body: { name: "Board with diagram" } },
  );
  expect(saved.status).toBe(201);
  const templateId = saved.body.template.id;

  async function diagramForBoard(boardId: string): Promise<{ id: string; rev: number }> {
    const detail = await ws.api<{
      cards: Array<{ id: string; kind: string }>;
    }>(open, `/api/boards/${boardId}?touch=false`);
    const diagramCard = detail.body.cards.find((card) => card.kind === "diagram");
    if (!diagramCard) throw new Error("Expected copied diagram card");
    const diagram = await ws.api<{ diagram: { id: string; rev: number } }>(
      open,
      `/api/diagrams/${diagramCard.id}`,
    );
    expect(diagram.status).toBe(200);
    return diagram.body.diagram;
  }

  async function addDiagramNode(
    diagramId: string,
    rev: number,
    headers: Record<string, string> = {},
  ): Promise<void> {
    const added = await ws.api<ErrorBody>(open, `/api/diagrams/${diagramId}/nodes`, {
      method: "POST",
      body: { nodes: [{ id: "n1", label: "Edited diagram" }], expected_rev: rev },
      headers,
    });
    expect(added.status).toBe(201);
  }

  // Person creates the Board, an agent edits the copied diagram, then person undo is stale.
  const personCopy = await ws.api<{ board: BoardDto } & ErrorBody>(
    open,
    `/api/gardens/${garden.id}/boards`,
    { method: "POST", body: { template: templateId } },
  );
  expect(personCopy.status).toBe(201);
  const personDiagram = await diagramForBoard(personCopy.body.board.id);
  await addDiagramNode(personDiagram.id, personDiagram.rev, agentHeaders());
  const blockedUndo = await undo(open);
  expect(blockedUndo.status).toBe(409);
  expect(blockedUndo.body.error?.code).toBe("stale_rev");
  const stillThere = await ws.api<{ board: BoardDto }>(
    open,
    `/api/boards/${personCopy.body.board.id}?touch=false`,
  );
  expect(stillThere.status).toBe(200);
  const edited = await ws.api<{
    diagram: { rev: number; graph: { nodes: Array<{ id: string; label: string }> } };
  }>(open, `/api/diagrams/${personDiagram.id}`);
  expect(edited.body.diagram.rev).toBe(2);
  expect(edited.body.diagram.graph.nodes[0]).toMatchObject({
    id: "n1",
    label: "Edited diagram",
  });

  // Agent creates the Board, a person edits the copied diagram, then revert is stale too.
  const agentCopy = await ws.api<{ board: BoardDto; change_rev: number } & ErrorBody>(
    open,
    `/api/gardens/${garden.id}/boards`,
    { method: "POST", body: { template: templateId }, headers: agentHeaders("Template Bot") },
  );
  expect(agentCopy.status).toBe(201);
  const agentDiagram = await diagramForBoard(agentCopy.body.board.id);
  await addDiagramNode(agentDiagram.id, agentDiagram.rev);
  const blockedRevert = await revert(open, agentCopy.body.change_rev);
  expect(blockedRevert.status).toBe(409);
  expect(blockedRevert.body.error?.code).toBe("stale_rev");
  const stillPresent = await ws.api<{ board: BoardDto }>(
    open,
    `/api/boards/${agentCopy.body.board.id}?touch=false`,
  );
  expect(stillPresent.status).toBe(200);
  const agentEdited = await ws.api<{ diagram: { rev: number } }>(
    open,
    `/api/diagrams/${agentDiagram.id}`,
  );
  expect(agentEdited.body.diagram.rev).toBe(2);
});
