import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, type RegistryGarden, TestWorkspace } from "../helpers/workspace";

interface BoardDto {
  id: string;
  garden_id: string;
  space: string;
  type: string;
  title: string;
  status: string;
  temporary: boolean;
  temp_until: string | null;
  sort_order: number;
  rev: number;
  card_count: number;
  created_at: string;
  updated_at: string;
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
  body: { text: string };
}

interface BoardsResponse {
  garden: RegistryGarden;
  boards: BoardDto[];
}

interface BoardResponse {
  garden: RegistryGarden;
  board: BoardDto;
  cards: CardDto[];
}

interface CreateResponse {
  board: BoardDto;
  cards: CardDto[];
}

interface UpdateResponse {
  board: BoardDto;
  summary: string;
}

type ErrorPayload = { error?: { code?: string; message?: string } };

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 10, 12, 0, 0);
const ALLOWED_STARTER_KINDS = new Set([
  "heading",
  "note",
  "question",
  "decision",
  "source",
  "link",
]);

setDefaultTimeout(30_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

async function createBoard(
  open: OpenResult,
  gardenId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: CreateResponse & ErrorPayload }> {
  return ws.api<CreateResponse & ErrorPayload>(open, `/api/gardens/${gardenId}/boards`, {
    method: "POST",
    body,
  });
}

async function patchBoard(
  open: OpenResult,
  boardId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: UpdateResponse & ErrorPayload }> {
  return ws.api<UpdateResponse & ErrorPayload>(open, `/api/boards/${boardId}`, {
    method: "PATCH",
    body,
  });
}

async function listBoards(open: OpenResult, gardenId: string) {
  const response = await ws.api<BoardsResponse & ErrorPayload>(
    open,
    `/api/gardens/${gardenId}/boards`,
  );
  expect(response.status).toBe(200);
  return response.body.boards;
}

function titlesIn(boards: BoardDto[], space: string): string[] {
  return boards
    .filter((board) => board.space === space)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((board) => board.title);
}

async function openAt(offsetMs: number): Promise<OpenResult> {
  if (ws.hasRuntimeFile()) await ws.stopDaemon();
  return ws.open("alpha", { extraEnv: { ATRIUM_NOW_MS: String(T0 + offsetMs) } });
}

test("board routes resolve the owning Garden without tripping earlier read-only Gardens", async () => {
  const alpha = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  const open = await ws.open("alpha");
  const betaBoard = await createBoard(open, beta.id, {
    type: "plan",
    space: "work",
    title: "Beta plan",
  });
  expect(betaBoard.status).toBe(201);
  const alphaBoard = await createBoard(open, alpha.id, {
    type: "plan",
    space: "work",
    title: "Alpha plan",
  });
  expect(alphaBoard.status).toBe(201);
  const readOnly = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${alpha.id}/settings`,
    { method: "PUT", body: { read_only: true } },
  );
  expect(readOnly.status).toBe(200);

  const betaId = betaBoard.body.board.id;
  const betaRev = betaBoard.body.board.rev;
  const gotBeta = await ws.api<{ board: BoardDto; garden: RegistryGarden }>(
    open,
    `/api/boards/${betaId}`,
  );
  expect(gotBeta.status).toBe(200);
  expect(gotBeta.body.garden.id).toBe(beta.id);
  expect(gotBeta.body.board.title).toBe("Beta plan");

  const patchedBeta = await patchBoard(open, betaId, {
    title: "Beta renamed",
    expected_rev: betaRev,
  });
  expect(patchedBeta.status).toBe(200);
  expect(patchedBeta.body.board).toMatchObject({
    id: betaId,
    garden_id: beta.id,
    title: "Beta renamed",
    rev: betaRev + 1,
  });

  const alphaId = alphaBoard.body.board.id;
  const forbidden = await patchBoard(open, alphaId, {
    title: "Should fail",
    expected_rev: alphaBoard.body.board.rev,
  });
  expect(forbidden.status).toBe(403);
  expect(forbidden.body.error?.code).toBe("forbidden");
  const gotAlpha = await ws.api<{ board: BoardDto }>(open, `/api/boards/${alphaId}`);
  expect(gotAlpha.status).toBe(200);
  expect(gotAlpha.body.board.title).toBe("Alpha plan");
});

test("creates typed boards from built-in templates with starter cards", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");

  const templates = await ws.api<{
    templates: Array<{ id: string; name: string; creatable: boolean; card_count: number }>;
  }>(open, "/api/templates");
  expect(templates.status).toBe(200);
  expect(templates.body.templates.map((template) => template.id)).toEqual([
    "map",
    "brain",
    "plan",
    "research",
    "decision",
    "tracker",
    "temporary",
  ]);
  expect(templates.body.templates.find((template) => template.id === "map")?.creatable).toBe(false);

  const brain = await createBoard(open, garden.id, {
    template: "brain",
    space: "brain",
    title: "Auth brain",
  });
  expect(brain.status).toBe(201);
  expect(brain.body.board).toMatchObject({
    garden_id: garden.id,
    space: "brain",
    type: "brain",
    title: "Auth brain",
    status: "active",
    temporary: false,
    temp_until: null,
    sort_order: 0,
    rev: 1,
    card_count: 5,
  });
  expect(brain.body.cards).toHaveLength(5);
  for (const card of brain.body.cards) {
    expect(ALLOWED_STARTER_KINDS.has(card.kind)).toBe(true);
    const body = card.body;
    expect(Object.keys(body)).toEqual(["text"]);
    expect(typeof body.text).toBe("string");
    expect(String(body.text).length).toBeGreaterThan(0);
    expect(Number.isFinite(card.x) && Number.isFinite(card.y)).toBe(true);
    expect(card.w).toBeGreaterThan(0);
    expect(card.h).toBeGreaterThan(0);
    expect(Number.isFinite(card.rot)).toBe(true);
  }
  const heading = brain.body.cards.find((card) => card.kind === "heading");
  expect(heading?.body.text).toBe("How it works");

  const plan = await createBoard(open, garden.id, { template: "plan" });
  expect(plan.status).toBe(201);
  expect(plan.body.board).toMatchObject({
    space: "work",
    type: "plan",
    title: "Untitled plan",
    temporary: false,
    sort_order: 0,
  });
  expect(plan.body.cards.length).toBeGreaterThan(0);

  const scratch = await createBoard(open, garden.id, {
    template: "temporary",
    type: "research",
    space: "brain",
  });
  expect(scratch.status).toBe(201);
  expect(scratch.body.board).toMatchObject({
    space: "brain",
    type: "research",
    title: "Untitled temporary board",
    temporary: true,
  });
  expect(scratch.body.board.temp_until).not.toBeNull();
  expect(scratch.body.cards.length).toBeGreaterThan(0);

  const plain = await createBoard(open, garden.id, { type: "decision", space: "work" });
  expect(plain.status).toBe(201);
  expect(plain.body.board).toMatchObject({
    space: "work",
    type: "decision",
    title: "Untitled decision",
    temporary: false,
    card_count: 0,
  });
  expect(plain.body.cards).toEqual([]);

  const boards = await listBoards(open, garden.id);
  expect(titlesIn(boards, "brain")).toEqual(["Auth brain", "Untitled temporary board"]);
  expect(titlesIn(boards, "work")).toEqual(["Untitled plan", "Untitled decision"]);
  expect(boards.find((board) => board.space === "map")?.title).toBe("Map");
  expect(boards.find((board) => board.space === "inbox")?.title).toBe("Inbox");
});

test("reorders boards within a space, moves them between Brain and Work, and persists order", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");

  const a = (await createBoard(open, garden.id, { template: "plan", space: "work", title: "A" }))
    .body.board;
  const b = (
    await createBoard(open, garden.id, { template: "research", space: "work", title: "B" })
  ).body.board;
  const c = (
    await createBoard(open, garden.id, { template: "decision", space: "work", title: "C" })
  ).body.board;
  expect([a.sort_order, b.sort_order, c.sort_order]).toEqual([0, 1, 2]);

  const movedUp = await patchBoard(open, b.id, { order: 0, expected_rev: 1 });
  expect(movedUp.status).toBe(200);
  expect(movedUp.body.board).toMatchObject({ sort_order: 0, rev: 2 });
  expect(movedUp.body.summary).toContain("Reordered");
  expect(titlesIn(await listBoards(open, garden.id), "work")).toEqual(["B", "A", "C"]);

  const movedMiddle = await patchBoard(open, c.id, { order: 1, expected_rev: 1 });
  expect(movedMiddle.status).toBe(200);
  expect(titlesIn(await listBoards(open, garden.id), "work")).toEqual(["B", "C", "A"]);

  const toBrain = await patchBoard(open, c.id, { space: "brain", expected_rev: 2 });
  expect(toBrain.status).toBe(200);
  expect(toBrain.body.board).toMatchObject({ space: "brain", sort_order: 0, rev: 3 });
  expect(titlesIn(await listBoards(open, garden.id), "work")).toEqual(["B", "A"]);

  const d = (await createBoard(open, garden.id, { template: "brain", space: "brain", title: "D" }))
    .body.board;
  expect(d.sort_order).toBe(1);
  expect(titlesIn(await listBoards(open, garden.id), "brain")).toEqual(["C", "D"]);

  const toBrainFirst = await patchBoard(open, a.id, { space: "brain", order: 0, expected_rev: 1 });
  expect(toBrainFirst.status).toBe(200);
  expect(toBrainFirst.body.board).toMatchObject({ space: "brain", sort_order: 0, rev: 2 });
  let boards = await listBoards(open, garden.id);
  expect(titlesIn(boards, "brain")).toEqual(["A", "C", "D"]);
  expect(titlesIn(boards, "work")).toEqual(["B"]);
  expect(
    boards
      .filter((board) => board.space === "brain")
      .sort((x, y) => x.sort_order - y.sort_order)
      .map((board) => board.sort_order),
  ).toEqual([0, 1, 2]);

  const inserted = await createBoard(open, garden.id, {
    template: "plan",
    space: "work",
    title: "E",
    order: 0,
  });
  expect(inserted.status).toBe(201);
  expect(titlesIn(await listBoards(open, garden.id), "work")).toEqual(["E", "B"]);

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  boards = await listBoards(reopened, garden.id);
  expect(titlesIn(boards, "brain")).toEqual(["A", "C", "D"]);
  expect(titlesIn(boards, "work")).toEqual(["E", "B"]);

  const detail = await ws.api<BoardResponse>(reopened, `/api/boards/${a.id}`);
  expect(detail.status).toBe(200);
  expect(detail.body.board.space).toBe("brain");
  expect(detail.body.board.sort_order).toBe(0);
});

test("archives boards whole to Archive, clears temporary, and refuses fixed boards", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");

  const plan = (
    await createBoard(open, garden.id, { template: "plan", space: "work", title: "Ship plan" })
  ).body.board;
  expect(plan.card_count).toBe(5);

  const archived = await patchBoard(open, plan.id, { archive: true, expected_rev: 1 });
  expect(archived.status).toBe(200);
  expect(archived.body.board).toMatchObject({
    id: plan.id,
    space: "archive",
    status: "archived",
    temporary: false,
    temp_until: null,
    rev: plan.rev + 1,
    card_count: 5,
  });
  expect(archived.body.summary).toContain("Archived");

  let boards = await listBoards(open, garden.id);
  expect(titlesIn(boards, "work")).toEqual([]);
  expect(titlesIn(boards, "archive")).toEqual(["Ship plan"]);

  const detail = await ws.api<BoardResponse>(open, `/api/boards/${plan.id}`);
  expect(detail.status).toBe(200);
  expect(detail.body.board.status).toBe("archived");
  expect(detail.body.cards).toHaveLength(5);
  expect(detail.body.cards.map((card) => card.kind)).toContain("heading");

  const temp = (
    await createBoard(open, garden.id, { template: "plan", space: "work", temporary: true })
  ).body.board;
  expect(temp.temporary).toBe(true);
  const archivedTemp = await patchBoard(open, temp.id, { archive: true, expected_rev: 1 });
  expect(archivedTemp.status).toBe(200);
  expect(archivedTemp.body.board).toMatchObject({
    space: "archive",
    status: "archived",
    temporary: false,
    temp_until: null,
  });

  const second = (
    await createBoard(open, garden.id, { template: "research", space: "work", title: "Second" })
  ).body.board;
  await patchBoard(open, second.id, { archive: true, expected_rev: 1 });
  boards = await listBoards(open, garden.id);
  expect(titlesIn(boards, "archive")).toEqual(["Ship plan", "Untitled plan", "Second"]);
  expect(
    boards.filter((board) => board.space === "archive").map((board) => board.sort_order),
  ).toEqual([0, 1, 2]);
});

test("temporary boards count 7 days, refresh on open or edit, Keep clears the flag, and expiry archives them", async () => {
  const garden = ws.initGarden("alpha");
  const open = await openAt(0);

  const created = await createBoard(open, garden.id, {
    template: "plan",
    space: "work",
    title: "Temp",
    temporary: true,
  });
  expect(created.status).toBe(201);
  const p = created.body.board;
  expect(p.temporary).toBe(true);
  expect(p.temp_until).toBe(new Date(T0 + 7 * DAY).toISOString());
  expect(p.created_at).toBe(new Date(T0).toISOString());
  expect(p.updated_at).toBe(new Date(T0).toISOString());

  const r = (
    await createBoard(open, garden.id, {
      template: "research",
      space: "work",
      title: "Kept",
      temporary: true,
    })
  ).body.board;
  expect(r.temp_until).toBe(new Date(T0 + 7 * DAY).toISOString());
  const n = (
    await createBoard(open, garden.id, {
      template: "decision",
      space: "work",
      title: "Normal",
    })
  ).body.board;
  expect(n.temporary).toBe(false);
  expect(n.temp_until).toBeNull();

  // Listing does not count as activity.
  let boards = await listBoards(open, garden.id);
  expect(boards.find((board) => board.id === p.id)?.temp_until).toBe(
    new Date(T0 + 7 * DAY).toISOString(),
  );

  // Opening at day 3 refreshes P to day 10 and bumps its rev.
  let at = await openAt(3 * DAY);
  const opened = await ws.api<BoardResponse>(at, `/api/boards/${p.id}`);
  expect(opened.status).toBe(200);
  expect(opened.body.board.temp_until).toBe(new Date(T0 + 10 * DAY).toISOString());
  expect(opened.body.board.rev).toBe(2);

  // R was only listed, not opened, so its expiry is still day 7.
  boards = await listBoards(at, garden.id);
  expect(boards.find((board) => board.id === r.id)?.temp_until).toBe(
    new Date(T0 + 7 * DAY).toISOString(),
  );

  // At day 6 both are still active.
  at = await openAt(6 * DAY);
  boards = await listBoards(at, garden.id);
  expect(titlesIn(boards, "work")).toEqual(["Temp", "Kept", "Normal"]);

  // Editing P refreshes its window to day 13.
  const edited = await patchBoard(at, p.id, { title: "Temp edited", expected_rev: 2 });
  expect(edited.status).toBe(200);
  expect(edited.body.board.temp_until).toBe(new Date(T0 + 13 * DAY).toISOString());
  expect(edited.body.board.rev).toBe(3);
  expect(edited.body.summary).toContain("refreshed");

  // Keep clears R's flag so it stays in Work forever.
  const kept = await patchBoard(at, r.id, { keep: true, expected_rev: 1 });
  expect(kept.status).toBe(200);
  expect(kept.body.board).toMatchObject({ temporary: false, temp_until: null, rev: 2 });

  // Day 8: past R's old expiry and P's first expiry, but both remain in Work.
  at = await openAt(8 * DAY);
  boards = await listBoards(at, garden.id);
  expect(titlesIn(boards, "work")).toEqual(["Temp edited", "Kept", "Normal"]);
  expect(titlesIn(boards, "archive")).toEqual([]);

  // Day 13 + 1ms: P's refreshed window lapses and it moves whole to Archive.
  at = await openAt(13 * DAY + 1);
  boards = await listBoards(at, garden.id);
  const expired = boards.find((board) => board.id === p.id);
  expect(expired).toMatchObject({
    space: "archive",
    status: "archived",
    temporary: false,
    temp_until: null,
    card_count: 5,
  });
  expect(expired?.rev).toBe(4);
  expect(titlesIn(boards, "work")).toEqual(["Kept", "Normal"]);
  expect(titlesIn(boards, "archive")).toEqual(["Temp edited"]);

  const archivedDetail = await ws.api<BoardResponse>(at, `/api/boards/${p.id}`);
  expect(archivedDetail.status).toBe(200);
  expect(archivedDetail.body.board.status).toBe("archived");
  expect(archivedDetail.body.cards).toHaveLength(5);

  // A board flagged temporary later expires exactly 7 days after creation of the flag.
  const later = await createBoard(at, garden.id, {
    type: "plan",
    space: "work",
    title: "Boundary",
    temporary: true,
  });
  const laterBoard = later.body.board;
  expect(laterBoard.temp_until).toBe(new Date(T0 + 13 * DAY + 1 + 7 * DAY).toISOString());
  at = await openAt(13 * DAY + 1 + 7 * DAY);
  boards = await listBoards(at, garden.id);
  expect(boards.find((board) => board.id === laterBoard.id)).toMatchObject({
    space: "archive",
    status: "archived",
  });
});

test("outline and context expire Temporary Boards instead of showing them active", async () => {
  const garden = ws.initGarden("alpha");
  let at = await openAt(0);
  const created = await createBoard(at, garden.id, {
    template: "plan",
    space: "work",
    title: "Expiring outline",
    temporary: true,
  });
  expect(created.status).toBe(201);
  const board = created.body.board;

  at = await openAt(8 * DAY);
  const outline = await ws.api<{
    board: { id: string; space: string; status: string; temporary: boolean };
    counts: { cards: number };
  }>(at, `/api/gardens/${garden.id}/boards/${board.id}/outline`);
  expect(outline.status).toBe(200);
  expect(outline.body.board).toMatchObject({
    id: board.id,
    space: "archive",
    status: "archived",
    temporary: false,
  });
  expect(outline.body.counts.cards).toBeGreaterThan(0);

  const context = await ws.api<{
    active_board: { id: string; space: string; status: string; temporary: boolean } | null;
    recent_changes: Array<{ op: string }>;
  }>(at, `/api/gardens/${garden.id}/context?board_id=${board.id}`);
  expect(context.status).toBe(200);
  expect(context.body.active_board).toMatchObject({
    id: board.id,
    space: "archive",
    status: "archived",
    temporary: false,
  });
  expect(context.body.recent_changes.map((change) => change.op)).toContain("board.expire");
});

test("rejects invalid board moves, archives, temporary combinations and malformed bodies", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await listBoards(open, garden.id);
  const map = boards.find((board) => board.space === "map");
  const inbox = boards.find((board) => board.space === "inbox");
  if (!map || !inbox) throw new Error("Expected fixed Map and Inbox boards");

  const board = (
    await createBoard(open, garden.id, { template: "plan", space: "work", title: "Active" })
  ).body.board;
  const archived = (
    await createBoard(open, garden.id, { template: "plan", space: "work", title: "Old" })
  ).body.board;
  const archivedBoard = (
    await patchBoard(open, archived.id, { archive: true, expected_rev: archived.rev })
  ).body.board;
  expect(archivedBoard.status).toBe("archived");

  const invalidUpdates: Array<[string, string, Record<string, unknown>]> = [
    [map.id, "archive the Map board", { archive: true }],
    [map.id, "rename the Map board", { title: "Renamed" }],
    [map.id, "reorder the Map board", { order: 0 }],
    [map.id, "make the Map board temporary", { temporary: true }],
    [inbox.id, "archive the Inbox board", { archive: true }],
    [inbox.id, "move the Inbox board", { space: "brain" }],
    [inbox.id, "keep the Inbox board", { keep: true }],
    [board.id, "archive and make temporary", { archive: true, temporary: true }],
    [board.id, "set and keep temporary", { temporary: true, keep: true }],
    [board.id, "archive with order", { archive: true, order: 0 }],
    [board.id, "archive with space", { archive: true, space: "brain" }],
    [board.id, "move to Archive via space", { space: "archive" }],
    [board.id, "move to Map", { space: "map" }],
    [board.id, "move to Inbox", { space: "inbox" }],
    [board.id, "unknown space", { space: "attic" }],
    [board.id, "order out of range", { order: 9 }],
    [board.id, "empty title", { title: "   " }],
    [board.id, "empty patch", {}],
    [board.id, "wrong type for order", { order: "first" }],
    [archived.id, "move an archived board", { space: "brain" }],
    [archived.id, "reorder an archived board", { order: 0 }],
    [archived.id, "make an archived board temporary", { temporary: true }],
    [archived.id, "keep an archived board", { keep: true }],
  ];
  for (const [boardId, label, patch] of invalidUpdates) {
    const expected_rev = boardId === archived.id ? archivedBoard.rev : 1;
    const response = await patchBoard(open, boardId, { ...patch, expected_rev });
    expect(response.status, `${label}: status`).toBe(400);
    expect(response.body.error?.code, `${label}: code`).toBe("invalid");
    expect(response.body.error?.message?.length, `${label}: message`).toBeGreaterThan(0);
  }

  const invalidCreates: Array<[string, Record<string, unknown>]> = [
    ["unknown template", { template: "mystery", space: "work" }],
    ["Map template", { template: "map", space: "map" }],
    ["create in Map", { type: "brain", space: "map" }],
    ["create in Inbox", { type: "brain", space: "inbox" }],
    ["create in Archive", { type: "brain", space: "archive" }],
    ["create a Map type", { type: "map", space: "brain" }],
    ["create an Inbox type", { type: "inbox", space: "work" }],
    ["missing type and template", { space: "work" }],
    ["empty title", { type: "brain", title: " " }],
  ];
  for (const [label, body] of invalidCreates) {
    const response = await createBoard(open, garden.id, body);
    expect(response.status, `${label}: status`).toBe(400);
    expect(response.body.error?.code, `${label}: code`).toBe("invalid");
    expect(response.body.error?.message?.length, `${label}: message`).toBeGreaterThan(0);
  }

  const stale = await patchBoard(open, board.id, { title: "Next", expected_rev: 99 });
  expect(stale.status).toBe(409);
  expect(stale.body.error?.code).toBe("stale_rev");

  const fresh = await patchBoard(open, board.id, { title: "Next", expected_rev: board.rev });
  expect(fresh.status).toBe(200);
  expect(fresh.body.board.rev).toBe(board.rev + 1);

  const missing = await ws.api<ErrorPayload>(open, "/api/boards/not-a-board", {
    method: "PATCH",
    body: { title: "Nope", expected_rev: 1 },
  });
  expect(missing.status).toBe(404);
  expect(missing.body.error?.code).toBe("not_found");

  const malformed = await ws.api<ErrorPayload>(open, `/api/boards/${board.id}`, {
    method: "PATCH",
    body: "not json",
  });
  expect(malformed.status).toBe(400);
  expect(malformed.body.error?.code).toBe("invalid");
});
