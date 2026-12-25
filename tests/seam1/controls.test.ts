import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

const PNG_BYTES = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==",
    "base64",
  ),
);

interface BoardDto {
  id: string;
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

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  body: {
    text?: string;
    target_board_id?: string | null;
    chartType?: string;
    columns?: [string, string];
    rows?: Array<{ label: string; value: number }>;
  };
  x: number;
  y: number;
  rev: number;
  parent_id: string | null;
}

interface EdgeDto {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  rev: number;
}

interface BoardDetail {
  board: BoardDto;
  cards: CardDto[];
  edges: EdgeDto[];
  camera: { x: number; y: number; z: number };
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
  reverted_by_rev: number | null;
}

interface ChangesResponse {
  garden_id: string;
  latest_rev: number;
  changes: ChangeDto[];
}

interface ErrorBody {
  error?: { code?: string; message?: string };
}

interface WsEvent {
  type: string;
  garden_id: string;
  change_rev: number | null;
  actor: string;
  actor_kind: string;
  op: string;
  board_id: string | null;
  changed: { boards: string[]; cards: string[]; edges: string[] };
}

setDefaultTimeout(30_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

function agentHeaders(label = "Patch Agent"): Record<string, string> {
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

async function getBoard(open: OpenResult, boardId: string): Promise<BoardDetail> {
  const response = await ws.api<BoardDetail & ErrorBody>(open, `/api/boards/${boardId}`);
  if (response.status !== 200) throw new Error(`GET board failed: ${response.status}`);
  return response.body;
}

async function createCard(
  open: OpenResult,
  boardId: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<CardDto> {
  const response = await ws.api<{ cards: CardDto[] } & ErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    { method: "POST", body: { cards: [input] }, headers },
  );
  if (response.status !== 201) {
    throw new Error(`create card failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  const card = response.body.cards[0];
  if (!card) throw new Error("Expected created card");
  return card;
}

async function createBoard(open: OpenResult, input: Record<string, unknown>): Promise<BoardDto> {
  const response = await ws.api<{ board: BoardDto } & ErrorBody>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
    { method: "POST", body: input },
  );
  if (response.status !== 201) {
    throw new Error(`create board failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body.board;
}

async function getChanges(open: OpenResult): Promise<ChangesResponse> {
  const response = await ws.api<ChangesResponse>(open, `/api/gardens/${open.gardenId}/changes`);
  if (response.status !== 200) throw new Error(`GET changes failed: ${response.status}`);
  return response.body;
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
    `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}&client=test&origin=tab-controls`,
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

async function uploadPng(
  open: OpenResult,
  gardenId: string,
): Promise<{ status: number; body: ErrorBody }> {
  const response = await fetch(`http://127.0.0.1:${open.port}/api/gardens/${gardenId}/assets`, {
    method: "POST",
    headers: { authorization: `Bearer ${open.token}`, "content-type": "image/png" },
    body: PNG_BYTES,
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as ErrorBody };
}

test("patch_board applies mixed operations with one change row, one event and one revert or undo", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");
  const target = await createBoard(open, { type: "plan", space: "work", title: "Patch target" });
  const wsClient = await connectWs(open.port, open.token);
  try {
    const before = await getChanges(open);
    const patched = await ws.api<
      { ok: boolean; ids: string[]; rev: number; change_rev: number; summary: string } & ErrorBody
    >(open, `/api/boards/${target.id}/patch`, {
      method: "POST",
      headers: agentHeaders(),
      body: {
        ops: [
          { op: "card.create", ref: "frame", card: { kind: "frame", body: { text: "Group" } } },
          {
            op: "card.create",
            ref: "note",
            card: { kind: "sticky", body: { text: "Hello" }, parent_id: "frame" },
          },
          {
            op: "card.create",
            ref: "chart",
            card: {
              kind: "chart",
              body: {
                chartType: "bar",
                columns: ["Label", "Value"],
                rows: [{ label: "A", value: 2 }],
              },
            },
          },
          {
            op: "card.create",
            ref: "portal",
            card: { kind: "portal", body: { text: "Go map", target_board_id: map.id } },
          },
          { op: "edge.create", edge: { from_id: "note", to_id: "chart", label: "links" } },
          { op: "board.update", patch: { title: "Patched board" }, expected_rev: 1 },
        ],
      },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.ok).toBe(true);
    expect(typeof patched.body.change_rev).toBe("number");
    expect(patched.body.rev).toBe(patched.body.change_rev);
    expect(patched.body.summary).toContain("Created");
    expect(patched.body.ids).toContain(target.id);

    const event = await wsClient.waitFor((item) => item.op === "board.patch");
    expect(event.change_rev).toBe(patched.body.change_rev);
    expect(event.actor).toBe("Patch Agent");
    expect(event.actor_kind).toBe("agent");
    await Bun.sleep(80);
    expect(wsClient.events.map((item) => item.op)).toEqual(["board.patch"]);

    const detail = await getBoard(open, target.id);
    expect(detail.board).toMatchObject({ title: "Patched board", rev: 2 });
    expect(detail.cards).toHaveLength(4);
    const frame = detail.cards.find((card) => card.kind === "frame");
    const sticky = detail.cards.find((card) => card.body.text === "Hello");
    const chart = detail.cards.find((card) => card.kind === "chart");
    const portal = detail.cards.find((card) => card.kind === "portal");
    if (!frame || !sticky || !chart || !portal) throw new Error("Expected patched cards");
    expect(sticky.parent_id).toBe(frame.id);
    expect(chart.body).toMatchObject({
      chartType: "bar",
      columns: ["Label", "Value"],
      rows: [{ label: "A", value: 2 }],
    });
    expect(portal.body.target_board_id).toBe(map.id);
    expect(detail.edges).toHaveLength(1);
    expect(detail.edges[0]).toMatchObject({ from_id: sticky.id, to_id: chart.id, label: "links" });

    const log = await getChanges(open);
    expect(log.latest_rev).toBe(patched.body.change_rev);
    expect(log.changes).toHaveLength(before.changes.length + 1);
    const change = log.changes[log.changes.length - 1];
    expect(change).toMatchObject({
      rev: patched.body.change_rev,
      actor: "Patch Agent",
      actor_kind: "agent",
      op: "board.patch",
      board_id: target.id,
    });
    expect(change?.patch.items.some((item) => item.type === "board")).toBe(true);
    expect(change?.patch.items.some((item) => item.type === "edge")).toBe(true);
    expect(change?.patch.items.filter((item) => item.type === "card")).toHaveLength(4);

    const revertDry = await ws.api<{ confirmation_token: string }>(
      open,
      `/api/gardens/${garden.id}/changes/${patched.body.change_rev}/revert`,
      { method: "POST", headers: agentHeaders("Reverter"), body: { dry_run: true } },
    );
    expect(revertDry.status).toBe(200);
    const reverted = await ws.api<{ ok: boolean; reverted_rev: number }>(
      open,
      `/api/gardens/${garden.id}/changes/${patched.body.change_rev}/revert`,
      {
        method: "POST",
        headers: agentHeaders("Reverter"),
        body: { confirmation_token: revertDry.body.confirmation_token },
      },
    );
    expect(reverted.status).toBe(200);
    expect(reverted.body).toMatchObject({ ok: true, reverted_rev: patched.body.change_rev });
    const restored = await getBoard(open, target.id);
    expect(restored.board).toMatchObject({ title: "Patch target", rev: 3 });
    expect(restored.cards).toEqual([]);
    expect(restored.edges).toEqual([]);
    for (const id of patched.body.ids) {
      if (id === target.id) continue;
      const gone = await ws.api<ErrorBody>(open, `/api/cards/${id}`);
      expect(gone.status).toBe(404);
    }

    const personPatch = await ws.api<{ ok: boolean; change_rev: number }>(
      open,
      `/api/boards/${target.id}/patch`,
      {
        method: "POST",
        body: {
          ops: [
            { op: "card.create", card: { kind: "sticky", body: { text: "Person batch" } } },
            { op: "board.update", patch: { title: "Person rename" }, expected_rev: 3 },
          ],
        },
      },
    );
    expect(personPatch.status).toBe(200);
    expect((await getBoard(open, target.id)).board).toMatchObject({
      title: "Person rename",
      rev: 4,
    });
    const undone = await ws.api<{ ok: boolean; rev: number }>(
      open,
      `/api/gardens/${garden.id}/undo`,
      { method: "POST" },
    );
    expect(undone.status).toBe(200);
    const afterUndo = await getBoard(open, target.id);
    expect(afterUndo.board.title).toBe("Patch target");
    expect(afterUndo.cards).toEqual([]);
    const finalLog = await getChanges(open);
    expect(finalLog.changes[finalLog.changes.length - 1]?.op).toBe("undo");
  } finally {
    wsClient.close();
  }
});

test("patch_board rolls back on invalid ops, nested expected_rev mismatches and missing revisions", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");
  const original = await createCard(open, map.id, { kind: "sticky", body: { text: "Original" } });
  const wsClient = await connectWs(open.port, open.token);
  try {
    const beforeChanges = await getChanges(open);
    const beforeBoard = await getBoard(open, map.id);

    const nestedStale = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/patch`, {
      method: "POST",
      body: {
        ops: [
          { op: "card.create", card: { kind: "sticky", body: { text: "Should roll back" } } },
          {
            op: "card.update",
            id: original.id,
            patch: { body: { text: "Edited first" } },
            expected_rev: 1,
          },
          {
            op: "card.update",
            id: original.id,
            patch: { body: { text: "Edited second" } },
            expected_rev: 1,
          },
        ],
      },
    });
    expect(nestedStale.status).toBe(409);
    expect(nestedStale.body.error?.code).toBe("stale_rev");

    const invalidOp = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/patch`, {
      method: "POST",
      body: {
        ops: [
          { op: "card.create", card: { kind: "sticky", body: { text: "Also roll back" } } },
          { op: "not-a-real-op" },
        ],
      },
    });
    expect(invalidOp.status).toBe(400);
    expect(invalidOp.body.error?.code).toBe("invalid");

    const missingRev = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/patch`, {
      method: "POST",
      body: { ops: [{ op: "card.delete", id: original.id }] },
    });
    expect(missingRev.status).toBe(400);
    expect(missingRev.body.error?.code).toBe("invalid");

    const staleBoardGuard = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/patch`, {
      method: "POST",
      body: {
        ops: [{ op: "card.create", card: { kind: "sticky", body: { text: "Guard rollback" } } }],
        expected_rev: 99,
      },
    });
    expect(staleBoardGuard.status).toBe(409);
    expect(staleBoardGuard.body.error?.code).toBe("stale_rev");

    const fixedMapRename = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/patch`, {
      method: "POST",
      body: {
        ops: [
          { op: "card.create", card: { kind: "sticky", body: { text: "Fixed rollback" } } },
          { op: "board.update", patch: { archive: true }, expected_rev: 1 },
        ],
      },
    });
    expect(fixedMapRename.status).toBe(400);
    expect(fixedMapRename.body.error?.code).toBe("invalid");

    const afterBoard = await getBoard(open, map.id);
    expect(afterBoard).toEqual(beforeBoard);
    const afterChanges = await getChanges(open);
    expect(afterChanges.latest_rev).toBe(beforeChanges.latest_rev);
    expect(afterChanges.changes).toHaveLength(beforeChanges.changes.length);
    await Bun.sleep(80);
    expect(wsClient.events).toEqual([]);
  } finally {
    wsClient.close();
  }
});

test("dry-run delete summaries and single-use tokens gate deletes; stale, invalid, expired and reused tokens change nothing", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", { extraEnv: { ATRIUM_CONFIRM_TTL_MS: "1500" } });
  const map = await boardForSpace(open, "map");
  const frame = await createCard(open, map.id, { kind: "frame", body: { text: "Group" } });
  const member = await createCard(open, map.id, {
    kind: "sticky",
    body: { text: "Member" },
    parent_id: frame.id,
  });
  const cardA = await createCard(open, map.id, { kind: "sticky", body: { text: "Alpha" } });
  const cardB = await createCard(open, map.id, { kind: "sticky", body: { text: "Beta" } });
  const edgeResponse = await ws.api<{ edges: EdgeDto[] }>(open, `/api/boards/${map.id}/edges`, {
    method: "POST",
    body: {
      edges: [
        { from_id: frame.id, to_id: member.id, label: "frame edge" },
        { from_id: cardA.id, to_id: cardB.id, label: "card edge" },
      ],
    },
  });
  expect(edgeResponse.status).toBe(201);
  const [frameEdge, cardEdge] = edgeResponse.body.edges;
  if (!frameEdge || !cardEdge) throw new Error("Expected two edges");
  const wsClient = await connectWs(open.port, open.token);
  try {
    const beforeChanges = await getChanges(open);
    const dryFrame = await ws.api<
      {
        ok: boolean;
        dry_run: boolean;
        operation: string;
        summary: string;
        confirmation_token: string;
        expires_at: string;
        counts: { cards: number; edges: number; frame_members_detached: number };
        cards: Array<{ id: string }>;
        edges: Array<{ id: string }>;
        frame_members_detached: Array<{ id: string }>;
      } & ErrorBody
    >(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: {
        operation: "delete_nodes",
        nodes: [{ id: frame.id, expected_rev: 1 }],
        dry_run: true,
      },
    });
    expect(dryFrame.status).toBe(200);
    expect(dryFrame.body).toMatchObject({
      ok: true,
      dry_run: true,
      operation: "delete_nodes",
      counts: { cards: 1, edges: 1, frame_members_detached: 1 },
      cards: [{ id: frame.id }],
      edges: [{ id: frameEdge.id }],
      frame_members_detached: [{ id: member.id }],
    });
    expect(dryFrame.body.summary).toContain("Would delete 1 card and 1 edge");
    expect(dryFrame.body.summary).toContain("detach 1 Frame member");
    expect(typeof dryFrame.body.confirmation_token).toBe("string");
    expect(Number.isNaN(Date.parse(dryFrame.body.expires_at))).toBe(false);
    expect((await getBoard(open, map.id)).cards).toHaveLength(4);
    expect((await getChanges(open)).latest_rev).toBe(beforeChanges.latest_rev);

    const missingToken = await ws.api<ErrorBody>(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: { operation: "delete_nodes", nodes: [{ id: frame.id, expected_rev: 1 }] },
    });
    expect(missingToken.status).toBe(400);
    expect(missingToken.body.error?.code).toBe("invalid");
    const bogusToken = await ws.api<ErrorBody>(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: {
        operation: "delete_nodes",
        nodes: [{ id: frame.id, expected_rev: 1 }],
        confirmation_token: "not-a-token",
      },
    });
    expect(bogusToken.status).toBe(400);
    expect(bogusToken.body.error?.code).toBe("invalid");
    const wrongTarget = await ws.api<ErrorBody>(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: {
        operation: "delete_nodes",
        nodes: [{ id: cardA.id, expected_rev: 1 }],
        confirmation_token: dryFrame.body.confirmation_token,
      },
    });
    expect(wrongTarget.status).toBe(403);
    expect(wrongTarget.body.error?.code).toBe("forbidden");
    await Bun.sleep(80);
    expect(wsClient.events).toEqual([]);

    const dryA = await ws.api<{ confirmation_token: string } & ErrorBody>(
      open,
      `/api/gardens/${garden.id}/deletions`,
      {
        method: "POST",
        body: {
          operation: "delete_nodes",
          nodes: [{ id: cardA.id, expected_rev: 1 }],
          dry_run: true,
        },
      },
    );
    expect(dryA.status).toBe(200);
    const editedA = await ws.api<{ card: CardDto }>(open, `/api/cards/${cardA.id}`, {
      method: "PATCH",
      body: { patch: { body: { text: "Alpha edited" } }, expected_rev: 1 },
    });
    expect(editedA.status).toBe(200);
    const staleConfirm = await ws.api<ErrorBody>(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: {
        operation: "delete_nodes",
        nodes: [{ id: cardA.id, expected_rev: 1 }],
        confirmation_token: dryA.body.confirmation_token,
      },
    });
    expect(staleConfirm.status).toBe(409);
    expect(staleConfirm.body.error?.code).toBe("stale_rev");
    expect(
      (await ws.api<{ card: CardDto }>(open, `/api/cards/${cardA.id}`)).body.card,
    ).toMatchObject({
      rev: 2,
      body: { text: "Alpha edited" },
    });

    const freshA = await ws.api<{ confirmation_token: string } & ErrorBody>(
      open,
      `/api/gardens/${garden.id}/deletions`,
      {
        method: "POST",
        body: {
          operation: "delete_nodes",
          nodes: [{ id: cardA.id, expected_rev: 2 }],
          dry_run: true,
        },
      },
    );
    expect(freshA.status).toBe(200);
    const changesBeforeDelete = await getChanges(open);
    const deletedA = await ws.api<{ ok: boolean; ids: string[]; rev: number; change_rev: number }>(
      open,
      `/api/gardens/${garden.id}/deletions`,
      {
        method: "POST",
        body: {
          operation: "delete_nodes",
          nodes: [{ id: cardA.id, expected_rev: 2 }],
          confirmation_token: freshA.body.confirmation_token,
        },
      },
    );
    expect(deletedA.status).toBe(200);
    expect(deletedA.body).toMatchObject({ ok: true, ids: [cardA.id] });
    expect(deletedA.body.change_rev).toBe(deletedA.body.rev);
    expect((await ws.api<ErrorBody>(open, `/api/cards/${cardA.id}`)).status).toBe(404);
    expect((await getChanges(open)).latest_rev).toBe(deletedA.body.change_rev);
    expect((await getChanges(open)).changes.length).toBe(changesBeforeDelete.changes.length + 1);
    const deleteEvent = await wsClient.waitFor((item) => item.op === "cards.delete");
    expect(deleteEvent.change_rev).toBe(deletedA.body.change_rev);
    const reused = await ws.api<ErrorBody>(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: {
        operation: "delete_nodes",
        nodes: [{ id: cardA.id, expected_rev: 2 }],
        confirmation_token: freshA.body.confirmation_token,
      },
    });
    expect(reused.status).toBe(400);
    expect(reused.body.error?.code).toBe("invalid");

    const dryB = await ws.api<{ confirmation_token: string } & ErrorBody>(
      open,
      `/api/gardens/${garden.id}/deletions`,
      {
        method: "POST",
        body: {
          operation: "delete_nodes",
          nodes: [{ id: cardB.id, expected_rev: 1 }],
          dry_run: true,
        },
      },
    );
    expect(dryB.status).toBe(200);
    await Bun.sleep(1800);
    const expired = await ws.api<ErrorBody>(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: {
        operation: "delete_nodes",
        nodes: [{ id: cardB.id, expected_rev: 1 }],
        confirmation_token: dryB.body.confirmation_token,
      },
    });
    expect(expired.status).toBe(400);
    expect(expired.body.error?.code).toBe("invalid");
    expect(expired.body.error?.message).toContain("expired");
    expect((await ws.api<{ card: CardDto }>(open, `/api/cards/${cardB.id}`)).status).toBe(200);

    const dryEdges = await ws.api<
      {
        ok: boolean;
        dry_run: boolean;
        summary: string;
        confirmation_token: string;
        edges: Array<{ id: string }>;
      } & ErrorBody
    >(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: {
        operation: "delete_edges",
        edges: [{ id: frameEdge.id, expected_rev: 1 }],
        dry_run: true,
      },
    });
    expect(dryEdges.status).toBe(200);
    expect(dryEdges.body).toMatchObject({
      ok: true,
      dry_run: true,
      summary: "Would delete 1 edge.",
      edges: [{ id: frameEdge.id }],
    });
    const changedRevision = await ws.api<ErrorBody>(open, `/api/gardens/${garden.id}/deletions`, {
      method: "POST",
      body: {
        operation: "delete_edges",
        edges: [{ id: frameEdge.id, expected_rev: 2 }],
        confirmation_token: dryEdges.body.confirmation_token,
      },
    });
    expect(changedRevision.status).toBe(403);
    expect(changedRevision.body.error?.code).toBe("forbidden");
    const deletedEdge = await ws.api<{ ok: boolean; ids: string[]; change_rev: number }>(
      open,
      `/api/gardens/${garden.id}/deletions`,
      {
        method: "POST",
        body: {
          operation: "delete_edges",
          edges: [{ id: frameEdge.id, expected_rev: 1 }],
          confirmation_token: dryEdges.body.confirmation_token,
        },
      },
    );
    expect(deletedEdge.status).toBe(200);
    expect(deletedEdge.body).toMatchObject({ ok: true, ids: [frameEdge.id] });
    const detail = await getBoard(open, map.id);
    expect(detail.edges.map((edge) => edge.id)).toEqual([]);
    expect(detail.cards.map((card) => card.id).sort()).toEqual(
      [frame.id, member.id, cardB.id].sort(),
    );
    const memberAfter = detail.cards.find((card) => card.id === member.id);
    expect(memberAfter?.parent_id).toBe(frame.id);
  } finally {
    wsClient.close();
  }
});

test("the per-Garden read-only switch persists and blocks every write with forbidden until turned off", async () => {
  const garden = ws.initGarden("alpha");
  let open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");
  const target = await createBoard(open, {
    type: "plan",
    space: "work",
    title: "Read only target",
  });
  const cardA = await createCard(open, map.id, { kind: "sticky", body: { text: "Alpha" } });
  const cardB = await createCard(open, map.id, { kind: "sticky", body: { text: "Beta" } });
  const edgeResponse = await ws.api<{ edges: EdgeDto[] }>(open, `/api/boards/${map.id}/edges`, {
    method: "POST",
    body: { edges: [{ from_id: cardA.id, to_id: cardB.id, label: "links" }] },
  });
  expect(edgeResponse.status).toBe(201);
  const edge = edgeResponse.body.edges[0];
  if (!edge) throw new Error("Expected edge");
  const savedTemplate = await ws.api<{ template: { id: string } }>(
    open,
    `/api/boards/${target.id}/templates`,
    { method: "POST", body: { name: "Before read-only" } },
  );
  expect(savedTemplate.status).toBe(201);
  const agentEdit = await ws.api<{ change_rev: number }>(open, `/api/cards/${cardB.id}`, {
    method: "PATCH",
    headers: agentHeaders("Agent Editor"),
    body: { patch: { body: { text: "Agent edit" } }, expected_rev: 1 },
  });
  expect(agentEdit.status).toBe(200);

  const changesBeforeToggle = await getChanges(open);
  const beforeMap = await getBoard(open, map.id);
  const beforeTarget = await getBoard(open, target.id);

  const on = await ws.api<{ settings: { read_only: boolean }; change_rev: number }>(
    open,
    `/api/gardens/${garden.id}/settings`,
    { method: "PUT", body: { read_only: true } },
  );
  expect(on.status).toBe(200);
  expect(on.body.settings.read_only).toBe(true);
  const changesAfterToggle = await getChanges(open);
  expect(changesAfterToggle.latest_rev).toBe(changesBeforeToggle.latest_rev + 1);
  expect(
    changesAfterToggle.changes.find((change) => change.rev === on.body.change_rev),
  ).toMatchObject({ op: "garden.settings.update", actor_kind: "person" });
  const before = changesAfterToggle;

  await ws.stopDaemon();
  open = await ws.open("alpha");
  const persisted = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${garden.id}/settings`,
  );
  expect(persisted.status).toBe(200);
  expect(persisted.body.settings.read_only).toBe(true);
  const wsClient = await connectWs(open.port, open.token);

  const forbiddenWrites: Array<[string, Promise<{ status: number; body: ErrorBody }>]> = [
    [
      "create board",
      ws.api(open, `/api/gardens/${garden.id}/boards`, {
        method: "POST",
        body: { type: "plan", space: "work", title: "Blocked board" },
      }),
    ],
    [
      "rename board",
      ws.api(open, `/api/boards/${target.id}`, {
        method: "PATCH",
        body: { title: "Blocked", expected_rev: target.rev },
      }),
    ],
    [
      "archive board",
      ws.api(open, `/api/boards/${target.id}`, {
        method: "PATCH",
        body: { archive: true, expected_rev: target.rev },
      }),
    ],
    [
      "create card",
      ws.api(open, `/api/boards/${map.id}/cards`, {
        method: "POST",
        body: { cards: [{ kind: "sticky", body: { text: "Blocked" } }] },
      }),
    ],
    [
      "update card",
      ws.api(open, `/api/cards/${cardA.id}`, {
        method: "PATCH",
        body: { patch: { body: { text: "Blocked" } }, expected_rev: cardA.rev },
      }),
    ],
    [
      "bulk update cards",
      ws.api(open, "/api/cards", {
        method: "PATCH",
        body: { updates: [{ id: cardA.id, patch: { x: 5 }, expected_rev: cardA.rev }] },
      }),
    ],
    [
      "delete card",
      ws.api(open, `/api/cards/${cardA.id}?expected_rev=${cardA.rev}`, { method: "DELETE" }),
    ],
    [
      "camera",
      ws.api(open, `/api/boards/${map.id}/camera`, {
        method: "PATCH",
        body: { camera: { x: 1, y: 2, z: 1 }, expected_rev: map.rev },
      }),
    ],
    [
      "create edge",
      ws.api(open, `/api/boards/${map.id}/edges`, {
        method: "POST",
        body: { edges: [{ from_id: cardA.id, to_id: cardB.id }] },
      }),
    ],
    [
      "delete edge",
      ws.api(open, `/api/edges/${edge.id}?expected_rev=${edge.rev}`, { method: "DELETE" }),
    ],
    [
      "delete edge batch",
      ws.api(open, "/api/edges", {
        method: "DELETE",
        body: { edges: [{ id: edge.id, expected_rev: edge.rev }] },
      }),
    ],
    [
      "save template",
      ws.api(open, `/api/boards/${target.id}/templates`, {
        method: "POST",
        body: { name: "Blocked template" },
      }),
    ],
    ["upload asset", uploadPng(open, garden.id) as Promise<{ status: number; body: ErrorBody }>],
    [
      "gif pack cache",
      ws.api(open, `/api/gardens/${garden.id}/gif-pack/heart/cache`, { method: "POST" }),
    ],
    [
      "gif cache",
      ws.api(open, `/api/gardens/${garden.id}/gifs/cache`, {
        method: "POST",
        body: { source: "https://example.com/blocked.gif" },
      }),
    ],
    [
      "patch board",
      ws.api(open, `/api/boards/${map.id}/patch`, {
        method: "POST",
        body: {
          ops: [{ op: "card.create", card: { kind: "sticky", body: { text: "Blocked" } } }],
          expected_rev: map.rev,
        },
      }),
    ],
    [
      "dry-run delete",
      ws.api(open, `/api/gardens/${garden.id}/deletions`, {
        method: "POST",
        body: {
          operation: "delete_nodes",
          nodes: [{ id: cardA.id, expected_rev: cardA.rev }],
          dry_run: true,
        },
      }),
    ],
    [
      "revert agent change",
      ws.api(open, `/api/gardens/${garden.id}/changes/${agentEdit.body.change_rev}/revert`, {
        method: "POST",
        headers: agentHeaders(),
      }),
    ],
    ["undo person change", ws.api(open, `/api/gardens/${garden.id}/undo`, { method: "POST" })],
  ];
  for (const [label, pending] of forbiddenWrites) {
    const response = await pending;
    expect(response.status, `${label}: status`).toBe(403);
    expect(response.body.error?.code, `${label}: code`).toBe("forbidden");
  }

  const afterMap = await getBoard(open, map.id);
  expect(afterMap.board).toEqual(beforeMap.board);
  expect(afterMap.cards).toEqual(beforeMap.cards);
  expect(afterMap.edges).toEqual(beforeMap.edges);
  expect(afterMap.camera).toEqual(beforeMap.camera);
  expect(afterMap.cards.find((card) => card.id === cardA.id)?.body.text).toBe("Alpha");
  expect((await getBoard(open, target.id)).board).toEqual(beforeTarget.board);
  const afterChanges = await getChanges(open);
  expect(afterChanges.latest_rev).toBe(before.latest_rev);
  expect(afterChanges.changes).toHaveLength(before.changes.length);
  const boards = await ws.api<{ boards: BoardDto[] }>(open, `/api/gardens/${garden.id}/boards`);
  expect(boards.status).toBe(200);
  expect(boards.body.boards.map((board) => board.title)).not.toContain("Blocked board");
  const templates = await ws.api<{ templates: Array<{ name: string; source: string }> }>(
    open,
    `/api/gardens/${garden.id}/templates`,
  );
  expect(templates.status).toBe(200);
  expect(
    templates.body.templates.filter((item) => item.source === "user").map((item) => item.name),
  ).toEqual(["Before read-only"]);
  expect((await ws.api<{ card: CardDto }>(open, `/api/cards/${cardA.id}`)).status).toBe(200);
  expect((await ws.api(open, `/api/gardens/${garden.id}/search?q=Alpha`)).status).toBe(200);
  expect((await ws.api(open, `/api/gardens/${garden.id}/changes`)).status).toBe(200);
  await Bun.sleep(80);
  expect(wsClient.events).toEqual([]);
  wsClient.close();

  const off = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${garden.id}/settings`,
    { method: "PUT", body: { read_only: false } },
  );
  expect(off.status).toBe(200);
  expect(off.body.settings.read_only).toBe(false);
  const createdAfterOff = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "sticky", body: { text: "After off" } }] },
  });
  expect(createdAfterOff.status).toBe(201);
  const renamedAfterOff = await ws.api<{ board: BoardDto }>(open, `/api/boards/${target.id}`, {
    method: "PATCH",
    body: { title: "Editable again", expected_rev: target.rev },
  });
  expect(renamedAfterOff.status).toBe(200);
  expect(renamedAfterOff.body.board).toMatchObject({ title: "Editable again", rev: 2 });
});

test("read-only toggle and template save log one change row, broadcast events and are not revertable", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const map = await boardForSpace(open, "map");
  const wsClient = await connectWs(open.port, open.token);
  try {
    const toggledOn = await ws.api<{
      settings: { read_only: boolean };
      change_rev: number;
    }>(open, `/api/gardens/${garden.id}/settings`, {
      method: "PUT",
      body: { read_only: true },
      headers: agentHeaders("Settings Agent"),
    });
    expect(toggledOn.status).toBe(200);
    expect(toggledOn.body.settings.read_only).toBe(true);
    expect(typeof toggledOn.body.change_rev).toBe("number");
    const changesAfterOn = await getChanges(open);
    const onRow = changesAfterOn.changes.find((change) => change.rev === toggledOn.body.change_rev);
    expect(onRow).toMatchObject({
      actor: "Settings Agent",
      actor_kind: "agent",
      op: "garden.settings.update",
      board_id: null,
      node_id: null,
      patch: { items: [], orders: [] },
    });
    expect(onRow?.patch.summary).toContain("read-only");
    const onEvent = await wsClient.waitFor(
      (event) =>
        event.op === "garden.settings.update" && event.change_rev === toggledOn.body.change_rev,
    );
    expect(onEvent).toMatchObject({
      garden_id: garden.id,
      actor: "Settings Agent",
      actor_kind: "agent",
      changed: { boards: [], cards: [], edges: [] },
    });

    const toggledOff = await ws.api<{ settings: { read_only: boolean }; change_rev: number }>(
      open,
      `/api/gardens/${garden.id}/settings`,
      { method: "PUT", body: { read_only: false } },
    );
    expect(toggledOff.status).toBe(200);
    expect(toggledOff.body.settings.read_only).toBe(false);
    const offRow = (await getChanges(open)).changes.find(
      (change) => change.rev === toggledOff.body.change_rev,
    );
    expect(offRow).toMatchObject({
      actor: "person",
      actor_kind: "person",
      op: "garden.settings.update",
    });
    await wsClient.waitFor(
      (event) =>
        event.op === "garden.settings.update" && event.change_rev === toggledOff.body.change_rev,
    );

    const revertSetting = await ws.api<ErrorBody>(
      open,
      `/api/gardens/${garden.id}/changes/${toggledOn.body.change_rev}/revert`,
      { method: "POST", headers: agentHeaders("Settings Agent") },
    );
    expect(revertSetting.status).toBe(400);
    expect(revertSetting.body.error?.code).toBe("invalid");
    expect(revertSetting.body.error?.message).toContain("not an invertible");

    const saved = await ws.api<{ template: { id: string; name: string }; change_rev: number }>(
      open,
      `/api/boards/${map.id}/templates`,
      {
        method: "POST",
        body: { name: "Logged template" },
        headers: agentHeaders("Template Agent"),
      },
    );
    expect(saved.status).toBe(201);
    expect(typeof saved.body.change_rev).toBe("number");
    const saveRow = (await getChanges(open)).changes.find(
      (change) => change.rev === saved.body.change_rev,
    );
    expect(saveRow).toMatchObject({
      actor: "Template Agent",
      actor_kind: "agent",
      op: "template.save",
      board_id: map.id,
      patch: { items: [], orders: [] },
    });
    expect(saveRow?.patch.summary).toContain("Logged template");
    const saveEvent = await wsClient.waitFor(
      (event) => event.op === "template.save" && event.change_rev === saved.body.change_rev,
    );
    expect(saveEvent).toMatchObject({
      garden_id: garden.id,
      actor: "Template Agent",
      actor_kind: "agent",
      changed: { boards: [], cards: [], edges: [] },
    });
    const revertSave = await ws.api<ErrorBody>(
      open,
      `/api/gardens/${garden.id}/changes/${saved.body.change_rev}/revert`,
      { method: "POST", headers: agentHeaders("Template Agent") },
    );
    expect(revertSave.status).toBe(400);
    expect(revertSave.body.error?.code).toBe("invalid");
    const templatesStill = await ws.api<{ templates: Array<{ name: string; source: string }> }>(
      open,
      `/api/gardens/${garden.id}/templates`,
    );
    expect(
      templatesStill.body.templates.some(
        (template) => template.source === "user" && template.name === "Logged template",
      ),
    ).toBe(true);

    const createdCard = await createCard(open, map.id, {
      kind: "sticky",
      body: { text: "Undo me" },
    });
    const personSave = await ws.api<{ template: { id: string }; change_rev: number }>(
      open,
      `/api/boards/${map.id}/templates`,
      { method: "POST", body: { name: "Skipped by undo" } },
    );
    expect(personSave.status).toBe(201);
    const undo = await ws.api<{ ok: boolean; reverted_rev: number; rev: number }>(
      open,
      `/api/gardens/${garden.id}/undo`,
      { method: "POST" },
    );
    expect(undo.status).toBe(200);
    expect(undo.body.reverted_rev).toBeLessThan(personSave.body.change_rev);
    expect((await ws.api<ErrorBody>(open, `/api/cards/${createdCard.id}`)).status).toBe(404);
    const templatesAfterUndo = await ws.api<{ templates: Array<{ name: string; source: string }> }>(
      open,
      `/api/gardens/${garden.id}/templates`,
    );
    expect(
      templatesAfterUndo.body.templates.some(
        (template) => template.source === "user" && template.name === "Skipped by undo",
      ),
    ).toBe(true);
  } finally {
    wsClient.close();
  }
});
