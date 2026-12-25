import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { type OpenResult, type RegistryGarden, TestWorkspace } from "../helpers/workspace";

interface BoardDto {
  id: string;
  garden_id: string;
  space: string;
  type: string;
  title: string;
  card_count: number;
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
  rot: number;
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

interface ErrorPayload {
  error?: { code?: string; message?: string };
}

interface TemplateSummary {
  id: string;
  name: string;
  title: string;
  type: string | null;
  space: string | null;
  creatable: boolean;
  card_count: number;
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

async function mapBoardId(open: OpenResult, gardenId: string): Promise<string> {
  const listed = await ws.api<{ boards: BoardDto[] }>(open, `/api/gardens/${gardenId}/boards`);
  expect(listed.status).toBe(200);
  const map = listed.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map.id;
}

async function createCard(
  open: OpenResult,
  boardId: string,
  card: Record<string, unknown>,
): Promise<{ status: number; body: { cards?: CardDto[] } & ErrorPayload }> {
  return ws.api<{ cards?: CardDto[] } & ErrorPayload>(open, `/api/boards/${boardId}/cards`, {
    method: "POST",
    body: { cards: [card] },
  });
}

async function patchCard(
  open: OpenResult,
  cardId: string,
  card: Record<string, unknown>,
): Promise<{ status: number; body: { card?: CardDto } & ErrorPayload }> {
  return ws.api<{ card?: CardDto } & ErrorPayload>(open, `/api/cards/${cardId}`, {
    method: "PATCH",
    body: card,
  });
}

test("validates and persists status, tags and source links on Card create and update", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden.id);

  const created = await createCard(open, boardId, {
    kind: "sticky",
    body: { text: "Track this" },
    status: "in progress",
    tags: [" ui ", "ui", "polish"],
    source_paths: [" src/app.ts ", "docs/spec.md", "src/app.ts"],
    verified_commit: " abc1234 ",
  });
  expect(created.status).toBe(201);
  const card = created.body.cards?.[0];
  if (!card) throw new Error("Expected created card");
  expect(card).toMatchObject({
    status: "in progress",
    tags: ["ui", "polish"],
    source_paths: ["src/app.ts", "docs/spec.md"],
    verified_commit: "abc1234",
    rev: 1,
    updated_by: "you",
  });

  // Updating only geometry keeps the Card properties and bumps the revision.
  const moved = await patchCard(open, card.id, { patch: { x: 40 }, expected_rev: 1 });
  expect(moved.status).toBe(200);
  expect(moved.body.card).toMatchObject({
    x: 40,
    status: "in progress",
    tags: ["ui", "polish"],
    source_paths: ["src/app.ts", "docs/spec.md"],
    verified_commit: "abc1234",
    rev: 2,
    updated_by: "you",
  });
  expect(moved.body.card?.updated_at).toBeString();

  const clearedCommit = await patchCard(open, card.id, {
    patch: { status: "done", tags: ["backend"], verified_commit: null },
    expected_rev: 2,
  });
  expect(clearedCommit.status).toBe(200);
  expect(clearedCommit.body.card).toMatchObject({
    status: "done",
    tags: ["backend"],
    source_paths: ["src/app.ts", "docs/spec.md"],
    verified_commit: null,
    rev: 3,
  });

  const verified = await patchCard(open, card.id, {
    patch: { verified_commit: "def5678" },
    expected_rev: 3,
  });
  expect(verified.status).toBe(200);
  expect(verified.body.card?.verified_commit).toBe("def5678");
  expect(verified.body.card?.rev).toBe(4);

  // Changing the source path drops the old verified commit unless a new one is passed.
  const movedSource = await patchCard(open, card.id, {
    patch: { source_paths: ["src/new.ts"] },
    expected_rev: 4,
  });
  expect(movedSource.status).toBe(200);
  expect(movedSource.body.card).toMatchObject({
    source_paths: ["src/new.ts"],
    verified_commit: null,
    rev: 5,
  });

  const movedAndVerified = await patchCard(open, card.id, {
    patch: { source_paths: ["docs/other.md"], verified_commit: "fedcba9" },
    expected_rev: 5,
  });
  expect(movedAndVerified.status).toBe(200);
  expect(movedAndVerified.body.card).toMatchObject({
    source_paths: ["docs/other.md"],
    verified_commit: "fedcba9",
    rev: 6,
  });

  // Clearing source paths also clears the commit that was tied to them.
  const clearedSource = await patchCard(open, card.id, {
    patch: { source_paths: [] },
    expected_rev: 6,
  });
  expect(clearedSource.status).toBe(200);
  expect(clearedSource.body.card).toMatchObject({
    source_paths: [],
    verified_commit: null,
    rev: 7,
  });

  const clearedStatus = await patchCard(open, card.id, {
    patch: { status: null, tags: [] },
    expected_rev: 7,
  });
  expect(clearedStatus.status).toBe(200);
  expect(clearedStatus.body.card).toMatchObject({ status: null, tags: [], rev: 8 });

  const finalValues = await patchCard(open, card.id, {
    patch: {
      status: "blocked",
      tags: ["api", "v2"],
      source_paths: ["docs/spec.md"],
      verified_commit: "abc9999",
    },
    expected_rev: 8,
  });
  expect(finalValues.status).toBe(200);
  expect(finalValues.body.card?.rev).toBe(9);

  const invalidPatchCases: Array<[string, Record<string, unknown>]> = [
    ["unknown status", { status: "doing" }],
    ["uppercase status", { status: "TODO" }],
    ["padded status", { status: " todo " }],
    ["numeric status", { status: 3 }],
    ["tags not an array", { tags: "ui" }],
    ["empty tag", { tags: ["ui", "   "] }],
    ["non-string tag", { tags: [42] }],
    ["source paths not an array", { source_paths: "src/app.ts" }],
    ["empty source path", { source_paths: ["  "] }],
    ["empty verified commit", { verified_commit: "   ", source_paths: ["src/app.ts"] }],
    ["empty source path with commit", { source_paths: [], verified_commit: "abc1234" }],
    ["unexpected property", { status: "done", priority: 1 }],
  ];
  for (const [label, patch] of invalidPatchCases) {
    const response = await patchCard(open, card.id, { patch, expected_rev: 9 });
    expect(response.status, `${label}: status`).toBe(400);
    expect(response.body.error?.code, `${label}: code`).toBe("invalid");
    expect(response.body.error?.message?.length, `${label}: message`).toBeGreaterThan(0);
  }
  const invalidCreateCases: Array<[string, Record<string, unknown>]> = [
    ["unknown status", { kind: "note", status: "later" }],
    ["empty tag", { kind: "note", tags: [""] }],
    ["numeric tag", { kind: "note", tags: [7] }],
    ["empty source path", { kind: "note", source_paths: [""] }],
    ["commit without a path", { kind: "note", verified_commit: "abc1234" }],
    ["empty commit", { kind: "note", source_paths: ["a.ts"], verified_commit: "" }],
  ];
  for (const [label, body] of invalidCreateCases) {
    const response = await createCard(open, boardId, body);
    expect(response.status, `${label}: status`).toBe(400);
    expect(response.body.error?.code, `${label}: code`).toBe("invalid");
  }
  const unchanged = await ws.api<{ card: CardDto }>(open, `/api/cards/${card.id}`);
  expect(unchanged.body.card).toMatchObject({
    status: "blocked",
    tags: ["api", "v2"],
    source_paths: ["docs/spec.md"],
    verified_commit: "abc9999",
    rev: 9,
  });

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await ws.api<{ card: CardDto }>(reopened, `/api/cards/${card.id}`);
  expect(persisted.status).toBe(200);
  expect(persisted.body.card).toMatchObject({
    status: "blocked",
    tags: ["api", "v2"],
    source_paths: ["docs/spec.md"],
    verified_commit: "abc9999",
    rev: 9,
  });
  const board = await ws.api<{ cards: CardDto[]; garden: RegistryGarden }>(
    reopened,
    `/api/boards/${boardId}`,
  );
  expect(board.body.cards[0]).toMatchObject({
    id: card.id,
    status: "blocked",
    tags: ["api", "v2"],
  });
});

test("copies the tracker template into Frame status columns and keeps derived counts snapshot-based", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");

  const templates = await ws.api<{ templates: TemplateSummary[] }>(open, "/api/templates");
  expect(templates.status).toBe(200);
  const tracker = templates.body.templates.find((template) => template.id === "tracker");
  expect(tracker).toMatchObject({
    name: "Tracker",
    title: "Untitled tracker",
    type: "plan",
    space: "work",
    creatable: true,
    card_count: 9,
  });

  const created = await ws.api<{ board: BoardDto; cards: CardDto[] }>(
    open,
    `/api/gardens/${garden.id}/boards`,
    { method: "POST", body: { template: "tracker" } },
  );
  expect(created.status).toBe(201);
  expect(created.body.board).toMatchObject({
    space: "work",
    type: "plan",
    title: "Untitled tracker",
    card_count: 9,
  });
  const cards = created.body.cards;
  const frames = cards.filter((card) => card.kind === "frame");
  expect(frames.map((card) => card.body.text)).toEqual(["Todo", "In progress", "Blocked", "Done"]);
  expect(frames.every((frame) => frame.status === null)).toBe(true);
  expect(frames.map((frame) => frame.x)).toEqual(
    [...frames.map((frame) => frame.x)].sort((a, b) => a - b),
  );

  const byTitle = new Map(frames.map((frame) => [frame.body.text.toLowerCase(), frame]));
  const contentCards = cards.filter((card) => card.kind !== "frame");
  expect(contentCards).toHaveLength(5);
  const counts: Record<string, number> = {};
  for (const card of contentCards) {
    if (!card.status) throw new Error(`Starter card ${card.id} needs a status`);
    counts[card.status] = (counts[card.status] ?? 0) + 1;
    const parentFrame = byTitle.get(card.status);
    if (!parentFrame) throw new Error(`No frame column for status ${card.status}`);
    expect(card.parent_id).toBe(parentFrame.id);
    expect(card.x).toBeGreaterThanOrEqual(parentFrame.x);
  }
  expect(counts).toEqual({ todo: 2, "in progress": 1, blocked: 1, done: 1 });

  const firstCard = contentCards[0];
  const todoFrame = byTitle.get("todo");
  const doneFrame = byTitle.get("done");
  if (!firstCard || !todoFrame || !doneFrame) throw new Error("Expected tracker starters");
  expect(firstCard.parent_id).toBe(todoFrame.id);

  const movedFrame = await patchCard(open, firstCard.id, {
    patch: { parent_id: doneFrame.id },
    expected_rev: 1,
  });
  expect(movedFrame.status).toBe(200);
  expect(movedFrame.body.card).toMatchObject({ parent_id: doneFrame.id, status: "todo", rev: 2 });

  for (const parentId of [firstCard.id, contentCards[1]?.id]) {
    const invalid = await patchCard(open, firstCard.id, {
      patch: { parent_id: parentId },
      expected_rev: 2,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error?.code).toBe("invalid");
  }
  const missingParent = await patchCard(open, firstCard.id, {
    patch: { parent_id: "missing-frame" },
    expected_rev: 2,
  });
  expect(missingParent.status).toBe(404);
  expect(missingParent.body.error?.code).toBe("not_found");
  const nestedFrame = await patchCard(open, todoFrame.id, {
    patch: { parent_id: doneFrame.id },
    expected_rev: 1,
  });
  expect(nestedFrame.status).toBe(400);
  expect(nestedFrame.body.error?.code).toBe("invalid");

  const statusChange = await patchCard(open, firstCard.id, {
    patch: { status: "done" },
    expected_rev: 2,
  });
  expect(statusChange.status).toBe(200);
  expect(statusChange.body.card).toMatchObject({ status: "done", rev: 3 });

  const copied = await ws.api<{ board: BoardDto; cards: CardDto[] }>(
    open,
    `/api/gardens/${garden.id}/boards`,
    { method: "POST", body: { template: "tracker", title: "Second tracker" } },
  );
  expect(copied.status).toBe(201);
  const secondCounts: Record<string, number> = {};
  for (const card of copied.body.cards) {
    if (card.kind === "frame") continue;
    if (card.status) secondCounts[card.status] = (secondCounts[card.status] ?? 0) + 1;
  }
  expect(secondCounts).toEqual({ todo: 2, "in progress": 1, blocked: 1, done: 1 });

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const persisted = await ws.api<{ cards: CardDto[] }>(
    reopened,
    `/api/boards/${created.body.board.id}/cards`,
  );
  const persistedCard = persisted.body.cards.find((card) => card.id === firstCard.id);
  expect(persistedCard).toMatchObject({ parent_id: doneFrame.id, status: "done", rev: 3 });
});
