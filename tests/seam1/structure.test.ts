import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, type RegistryGarden, TestWorkspace } from "../helpers/workspace";

interface BoardDto {
  id: string;
  title: string;
  space: string;
  status: string;
  rev: number;
}

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  parent_id: string | null;
  body: { text: string; target_board_id?: string | null };
  rev: number;
}

interface EdgeDto {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  style: { line: "solid" | "dashed"; arrow: "forward" | "back" | "both" | "none" };
  meta: Record<string, unknown>;
  rev: number;
}

interface BoardsResponse {
  garden: RegistryGarden;
  boards: BoardDto[];
}

interface BoardResponse {
  board: BoardDto;
  cards: CardDto[];
  edges: EdgeDto[];
  camera: { x: number; y: number; z: number };
}

interface CardResponse {
  card: CardDto;
  cards?: CardDto[];
}

interface CardGraphResponse {
  card: CardDto;
  edges: EdgeDto[];
  backlinks: EdgeDto[];
  neighbours: CardDto[];
}

type ErrorBody = { error: { code: string; message: string } };

setDefaultTimeout(30_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

async function openMap(open: OpenResult): Promise<{ map: BoardDto; inbox: BoardDto }> {
  const boards = await ws.api<BoardsResponse>(open, `/api/gardens/${open.gardenId}/boards`);
  expect(boards.status).toBe(200);
  const map = boards.body.boards.find((board) => board.space === "map");
  const inbox = boards.body.boards.find((board) => board.space === "inbox");
  if (!map || !inbox) throw new Error("Expected Map and Inbox boards");
  return { map, inbox };
}

async function createCards(
  open: OpenResult,
  boardId: string,
  cards: Array<Record<string, unknown>>,
): Promise<CardDto[]> {
  const response = await ws.api<{ cards: CardDto[] } & ErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    { method: "POST", body: { cards } },
  );
  expect(response.status).toBe(201);
  return response.body.cards;
}

async function boardDetail(open: OpenResult, boardId: string): Promise<BoardResponse> {
  const response = await ws.api<BoardResponse>(open, `/api/boards/${boardId}`);
  expect(response.status).toBe(200);
  return response.body;
}

test("Frames use explicit parent membership, reject nesting and detach members when deleted", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const { map } = await openMap(open);

  const [frame, otherFrame, sticky] = await createCards(open, map.id, [
    { kind: "frame", body: { text: "Group A" }, x: 100, y: 120, w: 420, h: 300 },
    { kind: "frame", body: { text: "Group B" }, x: 700, y: 120 },
    { kind: "sticky", body: { text: "Loose" } },
  ]);
  if (!frame || !otherFrame || !sticky) throw new Error("Expected created cards");
  expect(frame).toMatchObject({
    kind: "frame",
    body: { text: "Group A" },
    parent_id: null,
    w: 420,
    h: 300,
  });

  const nested = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "frame", body: { text: "Nested" }, parent_id: frame.id }] },
  });
  expect(nested.status).toBe(400);
  expect(nested.body.error.code).toBe("invalid");

  const notAFrame = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "note", body: { text: "Bad parent" }, parent_id: sticky.id }] },
  });
  expect(notAFrame.status).toBe(400);
  expect(notAFrame.body.error.code).toBe("invalid");

  const missingParent = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "note", body: { text: "Orphan" }, parent_id: "missing-frame" }] },
  });
  expect(missingParent.status).toBe(404);
  expect(missingParent.body.error.code).toBe("not_found");

  const plan = await ws.api<{ board: BoardDto }>(open, `/api/gardens/${open.gardenId}/boards`, {
    method: "POST",
    body: { type: "plan", space: "work", title: "Other board" },
  });
  expect(plan.status).toBe(201);
  const [otherFrameOnPlan] = await createCards(open, plan.body.board.id, [
    { kind: "frame", body: { text: "Elsewhere" } },
  ]);
  if (!otherFrameOnPlan) throw new Error("Expected frame on other board");
  const crossBoardParent = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "note", body: { text: "Cross" }, parent_id: otherFrameOnPlan.id }] },
  });
  expect(crossBoardParent.status).toBe(400);
  expect(crossBoardParent.body.error.code).toBe("invalid");

  const frameReparent = await ws.api<ErrorBody>(open, `/api/cards/${frame.id}`, {
    method: "PATCH",
    body: { patch: { parent_id: otherFrame.id }, expected_rev: 1 },
  });
  expect(frameReparent.status).toBe(400);
  expect(frameReparent.body.error.code).toBe("invalid");

  const joined = await createCards(open, map.id, [
    { kind: "note", body: { text: "Joined" }, parent_id: frame.id },
  ]);
  expect(joined[0]?.parent_id).toBe(frame.id);

  const movedToFrame = await ws.api<CardResponse>(open, `/api/cards/${sticky.id}`, {
    method: "PATCH",
    body: { patch: { parent_id: frame.id }, expected_rev: 1 },
  });
  expect(movedToFrame.status).toBe(200);
  expect(movedToFrame.body.card.parent_id).toBe(frame.id);
  expect(movedToFrame.body.card.rev).toBe(2);

  const movedToOtherFrame = await ws.api<CardResponse>(open, `/api/cards/${sticky.id}`, {
    method: "PATCH",
    body: { patch: { parent_id: otherFrame.id }, expected_rev: 2 },
  });
  expect(movedToOtherFrame.status).toBe(200);
  expect(movedToOtherFrame.body.card.parent_id).toBe(otherFrame.id);

  const detached = await ws.api<CardResponse>(open, `/api/cards/${sticky.id}`, {
    method: "PATCH",
    body: { patch: { parent_id: null }, expected_rev: 3 },
  });
  expect(detached.status).toBe(200);
  expect(detached.body.card.parent_id).toBeNull();

  const deleted = await ws.api<{ ok: boolean; id: string }>(
    open,
    `/api/cards/${frame.id}?expected_rev=1`,
    { method: "DELETE" },
  );
  expect(deleted.status).toBe(200);
  const detail = await boardDetail(open, map.id);
  expect(detail.cards.find((card) => card.id === frame.id)).toBeUndefined();
  const joinedAfter = detail.cards.find((card) => card.id === joined[0]?.id);
  expect(joinedAfter).toBeDefined();
  expect(joinedAfter?.parent_id).toBeNull();
});

test("moving a Frame moves its members in one transaction, resizing does not, and state persists", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const { map } = await openMap(open);

  const [frame, member, bystander] = await createCards(open, map.id, [
    { kind: "frame", body: { text: "Move me" }, x: 100, y: 120, w: 400, h: 300 },
    { kind: "sticky", body: { text: "Member" }, x: 140, y: 170 },
    { kind: "note", body: { text: "Bystander" }, x: 600, y: 600 },
  ]);
  if (!frame || !member || !bystander) throw new Error("Expected created cards");

  const attach = await ws.api<CardResponse>(open, `/api/cards/${member.id}`, {
    method: "PATCH",
    body: { patch: { parent_id: frame.id }, expected_rev: 1 },
  });
  expect(attach.status).toBe(200);
  expect(attach.body.card.rev).toBe(2);

  const move = await ws.api<CardResponse>(open, `/api/cards/${frame.id}`, {
    method: "PATCH",
    body: { patch: { x: 160, y: 150 }, expected_rev: 1 },
  });
  expect(move.status).toBe(200);
  expect(move.body.card).toMatchObject({ x: 160, y: 150, rev: 2 });
  expect(move.body.cards?.map((card) => card.id).sort()).toEqual([frame.id, member.id].sort());
  const movedMember = move.body.cards?.find((card) => card.id === member.id);
  expect(movedMember).toMatchObject({ x: 200, y: 200, rev: 3, parent_id: frame.id });
  const unchangedBystander = (await boardDetail(open, map.id)).cards.find(
    (card) => card.id === bystander.id,
  );
  expect(unchangedBystander).toMatchObject({ x: 600, y: 600, rev: 1 });

  const staleMove = await ws.api<ErrorBody>(open, `/api/cards/${frame.id}`, {
    method: "PATCH",
    body: { patch: { x: 999, y: 999 }, expected_rev: 1 },
  });
  expect(staleMove.status).toBe(409);
  expect(staleMove.body.error.code).toBe("stale_rev");
  const afterStale = await boardDetail(open, map.id);
  expect(afterStale.cards.find((card) => card.id === frame.id)).toMatchObject({ x: 160, y: 150 });
  expect(afterStale.cards.find((card) => card.id === member.id)).toMatchObject({
    x: 200,
    y: 200,
  });

  const resized = await ws.api<CardResponse>(open, `/api/cards/${frame.id}`, {
    method: "PATCH",
    body: { patch: { w: 520, h: 360 }, expected_rev: 2 },
  });
  expect(resized.status).toBe(200);
  expect(resized.body.card).toMatchObject({ w: 520, h: 360, rev: 3 });
  const memberAfterResize = (await boardDetail(open, map.id)).cards.find(
    (card) => card.id === member.id,
  );
  expect(memberAfterResize).toMatchObject({ x: 200, y: 200, rev: 3 });

  const leave = await ws.api<CardResponse>(open, `/api/cards/${member.id}`, {
    method: "PATCH",
    body: { patch: { parent_id: null }, expected_rev: 3 },
  });
  expect(leave.status).toBe(200);
  const finalMove = await ws.api<CardResponse>(open, `/api/cards/${frame.id}`, {
    method: "PATCH",
    body: { patch: { x: 10, y: 20 }, expected_rev: 3 },
  });
  expect(finalMove.status).toBe(200);
  expect(finalMove.body.cards?.map((card) => card.id)).toEqual([frame.id]);
  const memberAfterLeave = (await boardDetail(open, map.id)).cards.find(
    (card) => card.id === member.id,
  );
  expect(memberAfterLeave).toMatchObject({ x: 200, y: 200, parent_id: null, rev: 4 });

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await boardDetail(reopened, map.id);
  expect(persisted.cards.find((card) => card.id === frame.id)).toMatchObject({
    x: 10,
    y: 20,
    w: 520,
    h: 360,
  });
  expect(persisted.cards.find((card) => card.id === member.id)).toMatchObject({
    x: 200,
    y: 200,
    parent_id: null,
  });
});

test("Portal cards validate their target Board, keep their label and persist across reopen", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const { map, inbox } = await openMap(open);

  const targetRes = await ws.api<{ board: BoardDto }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
    { method: "POST", body: { template: "plan", space: "work", title: "Target plan" } },
  );
  expect(targetRes.status).toBe(201);
  const target = targetRes.body.board;

  const created = await createCards(open, map.id, [
    { kind: "portal", body: { text: "Go to the plan", target_board_id: target.id }, x: 40, y: 50 },
    { kind: "portal", body: { text: "Inbox portal", target_board_id: inbox.id } },
  ]);
  const portal = created[0];
  if (!portal) throw new Error("Expected portal");
  expect(portal).toMatchObject({
    kind: "portal",
    body: { text: "Go to the plan", target_board_id: target.id },
    rev: 1,
  });

  for (const [label, body, status, code] of [
    ["missing target", { kind: "portal", body: { text: "No target" } }, 400, "invalid"],
    [
      "self target",
      { kind: "portal", body: { text: "Loop", target_board_id: map.id } },
      400,
      "invalid",
    ],
    [
      "unknown target",
      { kind: "portal", body: { text: "Ghost", target_board_id: "missing-board" } },
      404,
      "not_found",
    ],
    [
      "non-portal target",
      { kind: "sticky", body: { text: "Not portal", target_board_id: target.id } },
      400,
      "invalid",
    ],
  ] as const) {
    const response = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/cards`, {
      method: "POST",
      body: { cards: [body] },
    });
    expect(response.status, label).toBe(status);
    expect(response.body.error.code, label).toBe(code);
    expect(response.body.error.message.length, label).toBeGreaterThan(0);
  }

  const relabeled = await ws.api<CardResponse>(open, `/api/cards/${portal.id}`, {
    method: "PATCH",
    body: { patch: { body: { text: "Plan portal" } }, expected_rev: 1 },
  });
  expect(relabeled.status).toBe(200);
  expect(relabeled.body.card).toMatchObject({
    body: { text: "Plan portal", target_board_id: target.id },
    rev: 2,
  });

  const retargeted = await ws.api<CardResponse>(open, `/api/cards/${portal.id}`, {
    method: "PATCH",
    body: { patch: { body: { target_board_id: inbox.id } }, expected_rev: 2 },
  });
  expect(retargeted.status).toBe(200);
  expect(retargeted.body.card).toMatchObject({
    body: { text: "Plan portal", target_board_id: inbox.id },
    rev: 3,
  });

  for (const [label, body, status, code] of [
    ["self retarget", { body: { target_board_id: map.id } }, 400, "invalid"],
    ["unknown retarget", { body: { target_board_id: "missing-board" } }, 404, "not_found"],
  ] as const) {
    const response = await ws.api<ErrorBody>(open, `/api/cards/${portal.id}`, {
      method: "PATCH",
      body: { patch: body, expected_rev: 3 },
    });
    expect(response.status, label).toBe(status);
    expect(response.body.error.code, label).toBe(code);
  }

  const stickyRes = await createCards(open, map.id, [{ kind: "sticky", body: { text: "Plain" } }]);
  const sticky = stickyRes[0];
  if (!sticky) throw new Error("Expected sticky");
  const badPatch = await ws.api<ErrorBody>(open, `/api/cards/${sticky.id}`, {
    method: "PATCH",
    body: { patch: { body: { target_board_id: target.id } }, expected_rev: 1 },
  });
  expect(badPatch.status).toBe(400);
  expect(badPatch.body.error.code).toBe("invalid");

  const archived = await ws.api<{ board: BoardDto }>(open, `/api/boards/${target.id}`, {
    method: "PATCH",
    body: { archive: true, expected_rev: target.rev },
  });
  expect(archived.status).toBe(200);
  expect(archived.body.board.status).toBe("archived");
  const toArchived = await createCards(open, map.id, [
    { kind: "portal", body: { text: "Old plan", target_board_id: target.id } },
  ]);
  expect(toArchived[0]?.body.target_board_id).toBe(target.id);
  const archivedTarget = await ws.api<BoardResponse>(open, `/api/boards/${target.id}`);
  expect(archivedTarget.status).toBe(200);
  expect(archivedTarget.body.board.status).toBe("archived");

  const retargetArchived = await ws.api<CardResponse>(open, `/api/cards/${portal.id}`, {
    method: "PATCH",
    body: { patch: { body: { target_board_id: target.id } }, expected_rev: 3 },
  });
  expect(retargetArchived.status).toBe(200);

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const detail = await boardDetail(reopened, map.id);
  const saved = detail.cards.find((card) => card.id === portal.id);
  expect(saved).toMatchObject({
    kind: "portal",
    body: { text: "Plan portal", target_board_id: target.id },
  });
});

test("Card edges validate endpoints, return edges and neighbours in reads, and cascade with Card deletes", async () => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const { map, inbox } = await openMap(open);

  const [a, b] = await createCards(open, map.id, [
    { kind: "sticky", body: { text: "Alpha" }, x: 100, y: 100 },
    { kind: "note", body: { text: "Beta" }, x: 500, y: 100 },
  ]);
  const [otherBoardCard] = await createCards(open, inbox.id, [
    { kind: "sticky", body: { text: "Elsewhere" } },
  ]);
  if (!a || !b || !otherBoardCard) throw new Error("Expected cards");

  const created = await ws.api<{ edges: EdgeDto[] } & ErrorBody>(
    open,
    `/api/boards/${map.id}/edges`,
    {
      method: "POST",
      body: {
        edges: [
          {
            from_id: a.id,
            to_id: b.id,
            label: "blocks",
            style: { line: "dashed", arrow: "both" },
          },
        ],
      },
    },
  );
  expect(created.status).toBe(201);
  expect(created.body.edges).toHaveLength(1);
  const edge = created.body.edges[0];
  if (!edge) throw new Error("Expected edge");
  expect(edge).toMatchObject({
    board_id: map.id,
    from_id: a.id,
    to_id: b.id,
    label: "blocks",
    style: { line: "dashed", arrow: "both" },
    meta: {},
    rev: 1,
  });
  expect(typeof edge.id).toBe("string");

  const detail = await boardDetail(open, map.id);
  expect(detail.edges).toHaveLength(1);
  expect(detail.edges[0]).toEqual(edge);

  const graphA = await ws.api<CardGraphResponse>(open, `/api/cards/${a.id}`);
  expect(graphA.status).toBe(200);
  expect(graphA.body.card.id).toBe(a.id);
  expect(graphA.body.edges.map((item) => item.id)).toEqual([edge.id]);
  expect(graphA.body.backlinks).toEqual([]);
  expect(graphA.body.neighbours.map((card) => card.id)).toEqual([b.id]);

  const graphB = await ws.api<CardGraphResponse>(open, `/api/cards/${b.id}`);
  expect(graphB.status).toBe(200);
  expect(graphB.body.edges).toEqual([]);
  expect(graphB.body.backlinks.map((item) => item.id)).toEqual([edge.id]);
  expect(graphB.body.neighbours.map((card) => card.id)).toEqual([a.id]);

  const second = await ws.api<{ edges: EdgeDto[] }>(open, `/api/boards/${map.id}/edges`, {
    method: "POST",
    body: { edges: [{ from_id: b.id, to_id: a.id, style: { arrow: "none" } }] },
  });
  expect(second.status).toBe(201);
  expect(second.body.edges[0]).toMatchObject({
    label: null,
    style: { line: "solid", arrow: "none" },
  });

  const invalidEdges: Array<[string, string, unknown[], number, string]> = [
    ["self edge", map.id, [{ from_id: a.id, to_id: a.id }], 400, "invalid"],
    ["missing from", map.id, [{ from_id: "missing-card", to_id: b.id }], 404, "not_found"],
    ["missing to", map.id, [{ from_id: a.id, to_id: "missing-card" }], 404, "not_found"],
    ["cross-board", map.id, [{ from_id: a.id, to_id: otherBoardCard.id }], 400, "invalid"],
    [
      "bad style",
      map.id,
      [{ from_id: a.id, to_id: b.id, style: { line: "dotted" } }],
      400,
      "invalid",
    ],
    ["empty batch", map.id, [], 400, "invalid"],
    ["missing board", "missing-board", [{ from_id: a.id, to_id: b.id }], 404, "not_found"],
  ];
  for (const [label, boardId, edges, status, code] of invalidEdges) {
    const response = await ws.api<ErrorBody>(open, `/api/boards/${boardId}/edges`, {
      method: "POST",
      body: { edges },
    });
    expect(response.status, label).toBe(status);
    expect(response.body.error.code, label).toBe(code);
    expect(response.body.error.message.length, label).toBeGreaterThan(0);
  }

  const atomic = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/edges`, {
    method: "POST",
    body: {
      edges: [
        { from_id: a.id, to_id: b.id },
        { from_id: a.id, to_id: a.id },
      ],
    },
  });
  expect(atomic.status).toBe(400);
  expect(atomic.body.error.code).toBe("invalid");
  expect((await boardDetail(open, map.id)).edges).toHaveLength(2);

  const malformed = await ws.api<ErrorBody>(open, `/api/boards/${map.id}/edges`, {
    method: "POST",
    body: "not an object",
  });
  expect(malformed.status).toBe(400);
  expect(malformed.body.error.code).toBe("invalid");

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await boardDetail(reopened, map.id);
  expect(persisted.edges.map((item) => item.id).sort()).toEqual(
    [edge.id, second.body.edges[0]?.id as string].sort(),
  );
  const persistedGraph = await ws.api<CardGraphResponse>(reopened, `/api/cards/${a.id}`);
  expect(persistedGraph.body.edges.map((item) => item.id)).toEqual([edge.id]);
  expect(persistedGraph.body.backlinks.map((item) => item.id)).toEqual([second.body.edges[0]?.id]);

  const deletedSingle = await ws.api<{ ok: boolean; id: string }>(
    reopened,
    `/api/edges/${edge.id}?expected_rev=1`,
    { method: "DELETE" },
  );
  expect(deletedSingle.status).toBe(200);
  expect(deletedSingle.body).toMatchObject({ ok: true, id: edge.id });
  expect(
    (
      await ws.api<ErrorBody>(reopened, `/api/edges/${edge.id}?expected_rev=1`, {
        method: "DELETE",
      })
    ).status,
  ).toBe(404);

  const secondId = second.body.edges[0]?.id as string;
  const batchMissing = await ws.api<ErrorBody>(reopened, "/api/edges", {
    method: "DELETE",
    body: {
      edges: [
        { id: secondId, expected_rev: 1 },
        { id: "missing-edge", expected_rev: 1 },
      ],
    },
  });
  expect(batchMissing.status).toBe(404);
  expect(batchMissing.body.error.code).toBe("not_found");
  expect((await boardDetail(reopened, map.id)).edges.map((item) => item.id)).toEqual([secondId]);

  const batchDeleted = await ws.api<{ ok: boolean; ids: string[] }>(reopened, "/api/edges", {
    method: "DELETE",
    body: { edges: [{ id: secondId, expected_rev: 1 }] },
  });
  expect(batchDeleted.status).toBe(200);
  expect(batchDeleted.body).toMatchObject({ ok: true, ids: [secondId] });

  const fresh = await ws.api<{ edges: EdgeDto[] }>(reopened, `/api/boards/${map.id}/edges`, {
    method: "POST",
    body: { edges: [{ from_id: a.id, to_id: b.id, label: "blocks" }] },
  });
  expect(fresh.status).toBe(201);
  const incidentId = fresh.body.edges[0]?.id as string;
  const deleteCard = await ws.api<{ ok: boolean; id: string }>(
    reopened,
    `/api/cards/${b.id}?expected_rev=1`,
    { method: "DELETE" },
  );
  expect(deleteCard.status).toBe(200);
  const afterDelete = await boardDetail(reopened, map.id);
  expect(afterDelete.cards.find((card) => card.id === b.id)).toBeUndefined();
  expect(afterDelete.edges).toEqual([]);
  const graphAfter = await ws.api<CardGraphResponse>(reopened, `/api/cards/${a.id}`);
  expect(graphAfter.body.edges).toEqual([]);
  expect(graphAfter.body.backlinks).toEqual([]);
  expect(graphAfter.body.neighbours).toEqual([]);
  expect(
    (
      await ws.api<ErrorBody>(reopened, `/api/edges/${incidentId}?expected_rev=1`, {
        method: "DELETE",
      })
    ).status,
  ).toBe(404);

  const unauth = await ws.api<ErrorBody>(reopened, `/api/boards/${map.id}/edges`, {
    method: "POST",
    token: null,
    body: { edges: [{ from_id: a.id, to_id: b.id }] },
  });
  expect(unauth.status).toBe(401);
});
