import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { MIGRATIONS } from "../../packages/core/src/migrations";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

interface BoardDto {
  id: string;
  space: string;
  type: string;
  title: string;
  rev: number;
  card_count: number;
}

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  rev: number;
  status: string | null;
  tags: string[];
  body: { text: string };
}

interface SearchResultDto {
  kind: "board" | "card";
  id: string;
  board_id: string;
  board_title: string;
  board_space: string;
  card_kind: string | null;
  status: string | null;
  tags: string[];
  snippet: string;
}

interface SearchResponseBody {
  garden_id: string;
  query: string;
  counts: { boards: number; cards: number; total: number };
  results: SearchResultDto[];
}

type ErrorPayload = { error?: { code?: string; message?: string } };
type SearchResponse = SearchResponseBody & ErrorPayload;

setDefaultTimeout(30_000);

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

async function createBoard(
  open: OpenResult,
  gardenId: string,
  body: Record<string, unknown>,
): Promise<BoardDto> {
  const created = await ws.api<{ board: BoardDto } & ErrorPayload>(
    open,
    `/api/gardens/${gardenId}/boards`,
    { method: "POST", body },
  );
  expect(created.status).toBe(201);
  if (!created.body.board) throw new Error("Expected created board");
  return created.body.board;
}

async function createCards(
  open: OpenResult,
  boardId: string,
  cards: Record<string, unknown>[],
): Promise<CardDto[]> {
  const created = await ws.api<{ cards: CardDto[] } & ErrorPayload>(
    open,
    `/api/boards/${boardId}/cards`,
    { method: "POST", body: { cards } },
  );
  expect(created.status).toBe(201);
  return created.body.cards ?? [];
}

async function patchCard(
  open: OpenResult,
  cardId: string,
  body: Record<string, unknown>,
): Promise<CardDto> {
  const updated = await ws.api<{ card: CardDto } & ErrorPayload>(open, `/api/cards/${cardId}`, {
    method: "PATCH",
    body,
  });
  expect(updated.status).toBe(200);
  if (!updated.body.card) throw new Error("Expected updated card");
  return updated.body.card;
}

async function search(
  open: OpenResult,
  gardenId: string,
  params: Record<string, string> | string,
  token?: string | null,
): Promise<{ status: number; body: SearchResponse }> {
  const query = typeof params === "string" ? params : new URLSearchParams(params).toString();
  return ws.api<SearchResponse>(
    open,
    `/api/gardens/${gardenId}/search${query ? `?${query}` : ""}`,
    token === undefined ? {} : { token },
  );
}

test("search stays complete across Board rename, Card create, edit, delete and template Cards", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const mapId = await mapBoardId(open, garden.id);

  const launch = await createBoard(open, garden.id, {
    template: "plan",
    space: "work",
    title: "Launch plan",
  });

  const templateHit = await search(open, garden.id, { q: "Milestones" });
  expect(templateHit.status).toBe(200);
  const milestoneCard = templateHit.body.results.find((result) => result.kind === "card");
  expect(milestoneCard).toMatchObject({
    kind: "card",
    board_id: launch.id,
    board_title: "Launch plan",
    board_space: "work",
    card_kind: "note",
  });
  expect(milestoneCard?.snippet).toContain("Milestones");

  const [note] = await createCards(open, mapId, [
    {
      kind: "note",
      body: { text: "Architecture review of the onboarding flow" },
      status: "blocked",
      tags: ["ui", "polish"],
    },
  ]);
  if (!note) throw new Error("Expected created note");

  const byText = await search(open, garden.id, { q: "architecture" });
  expect(byText.status).toBe(200);
  expect(byText.body.garden_id).toBe(garden.id);
  expect(byText.body.results).toHaveLength(1);
  expect(byText.body.counts).toEqual({ boards: 0, cards: 1, total: 1 });
  expect(byText.body.results[0]).toMatchObject({
    kind: "card",
    id: note.id,
    board_id: mapId,
    board_title: "Map",
    board_space: "map",
    card_kind: "note",
    status: "blocked",
    tags: ["ui", "polish"],
  });
  expect(byText.body.results[0]?.snippet).toContain("Architecture");
  expect(byText.body.results[0]).not.toHaveProperty("body");

  for (const [term, label] of [
    ["blocked", "status"],
    ["polish", "tag"],
    ["ui", "tag"],
  ] as const) {
    const found = await search(open, garden.id, { q: term });
    expect(
      found.body.results.some((result) => result.id === note.id),
      `${label} ${term} finds the Card`,
    ).toBe(true);
  }

  const boardHit = await search(open, garden.id, { q: "Launch" });
  const boardResult = boardHit.body.results.find((result) => result.kind === "board");
  expect(boardResult).toMatchObject({
    kind: "board",
    id: launch.id,
    board_id: launch.id,
    board_title: "Launch plan",
    card_kind: null,
    status: null,
    tags: [],
    snippet: "Launch plan",
  });

  const renamed = await ws.api<{ board: BoardDto }>(
    open,
    `/api/boards/${encodeURIComponent(launch.id)}`,
    { method: "PATCH", body: { title: "Renamed roadmap", expected_rev: launch.rev } },
  );
  expect(renamed.status).toBe(200);

  const oldTitle = await search(open, garden.id, { q: "Launch" });
  expect(oldTitle.body.results.some((result) => result.id === launch.id)).toBe(false);
  const newTitle = await search(open, garden.id, { q: "roadmap" });
  expect(newTitle.body.results.find((result) => result.id === launch.id)).toMatchObject({
    kind: "board",
    snippet: "Renamed roadmap",
  });
  const cardBoardTitle = await search(open, garden.id, { q: "Milestones" });
  expect(cardBoardTitle.body.results.find((result) => result.board_id === launch.id)).toMatchObject(
    { board_title: "Renamed roadmap" },
  );

  const edited = await patchCard(open, note.id, {
    patch: {
      body: { text: "Fresh deployment guidance" },
      status: "done",
      tags: ["api"],
    },
    expected_rev: 1,
  });
  expect(edited.rev).toBe(2);

  for (const stale of ["architecture", "blocked", "polish", "ui"]) {
    const found = await search(open, garden.id, { q: stale });
    expect(
      found.body.results.some((result) => result.id === note.id),
      `old term ${stale} is gone after edit`,
    ).toBe(false);
  }
  const refreshed = await search(open, garden.id, { q: "deployment" });
  expect(refreshed.body.results).toHaveLength(1);
  expect(refreshed.body.results[0]).toMatchObject({
    id: note.id,
    status: "done",
    tags: ["api"],
    card_kind: "note",
  });
  expect(refreshed.body.results[0]?.snippet).toContain("deployment");
  expect(
    (await search(open, garden.id, { q: "done" })).body.results.some(
      (result) => result.id === note.id,
    ),
  ).toBe(true);
  expect(
    (await search(open, garden.id, { q: "api" })).body.results.some(
      (result) => result.id === note.id,
    ),
  ).toBe(true);

  const deleted = await ws.api<ErrorPayload>(open, `/api/cards/${note.id}?expected_rev=2`, {
    method: "DELETE",
  });
  expect(deleted.status).toBe(200);
  for (const term of ["deployment", "done", "api"]) {
    const found = await search(open, garden.id, { q: term });
    expect(
      found.body.results.some((result) => result.id === note.id),
      `deleted Card is gone for ${term}`,
    ).toBe(false);
  }

  const filler = Array.from({ length: 50 }, (_, index) => `filler${index}`).join(" ");
  const [longCard] = await createCards(open, mapId, [
    { kind: "note", body: { text: `${filler} needleword ${filler}` } },
  ]);
  if (!longCard) throw new Error("Expected long note");
  const snippetHit = await search(open, garden.id, { q: "needleword" });
  expect(snippetHit.body.results).toHaveLength(1);
  const snippet = snippetHit.body.results[0]?.snippet ?? "";
  expect(snippet).toContain("needleword");
  expect(snippet).toContain("…");
  expect(snippet.length).toBeLessThan(longCard.body.text.length);
});

test("search filters by board, kinds, tags and limit, isolates Gardens and validates input", async () => {
  const alpha = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  const open = await ws.open("alpha");

  const betaMap = await mapBoardId(open, beta.id);

  const alphaPlans = await createBoard(open, alpha.id, {
    type: "plan",
    space: "work",
    title: "Alpha plans",
  });
  const otherBoard = await createBoard(open, alpha.id, {
    type: "research",
    space: "work",
    title: "Other board",
  });
  const sharedBoard = await createBoard(open, alpha.id, {
    type: "brain",
    space: "brain",
    title: "sharedword board",
  });

  const [designNote] = await createCards(open, alphaPlans.id, [
    {
      kind: "note",
      body: { text: "sharedword design note" },
      status: "todo",
      tags: ["design", "ui"],
    },
  ]);
  const [opsSticky] = await createCards(open, otherBoard.id, [
    {
      kind: "sticky",
      body: { text: "sharedword ops sticky" },
      status: "in progress",
      tags: ["ops"],
    },
  ]);
  const [betaCard] = await createCards(open, betaMap, [
    { kind: "note", body: { text: "sharedword beta secret" }, tags: ["design"] },
  ]);
  if (!designNote || !opsSticky || !betaCard) throw new Error("Expected seeded Cards");

  const inAlpha = await search(open, alpha.id, { q: "sharedword" });
  expect(inAlpha.status).toBe(200);
  expect(inAlpha.body.counts).toEqual({ boards: 1, cards: 2, total: 3 });
  expect(inAlpha.body.results.map((result) => result.id).sort()).toEqual(
    [designNote.id, opsSticky.id, sharedBoard.id].sort(),
  );
  expect(inAlpha.body.results.some((result) => result.id === betaCard.id)).toBe(false);

  const inBeta = await search(open, beta.id, { q: "sharedword" });
  expect(inBeta.status).toBe(200);
  expect(inBeta.body.results.map((result) => result.id)).toEqual([betaCard.id]);
  expect(inBeta.body.garden_id).toBe(beta.id);

  const scopedBoard = await search(open, alpha.id, {
    q: "sharedword",
    board_id: alphaPlans.id,
  });
  expect(scopedBoard.body.results.map((result) => result.id)).toEqual([designNote.id]);
  expect(scopedBoard.body.counts).toEqual({ boards: 0, cards: 1, total: 1 });
  const scopedBoardTitle = await search(open, alpha.id, {
    q: "sharedword",
    board_id: sharedBoard.id,
  });
  expect(scopedBoardTitle.body.results.map((result) => result.id)).toEqual([sharedBoard.id]);

  const crossGardenBoard = await search(open, alpha.id, {
    q: "sharedword",
    board_id: betaMap,
  });
  expect(crossGardenBoard.status).toBe(404);
  expect(crossGardenBoard.body.error?.code).toBe("not_found");
  const unknownBoard = await search(open, alpha.id, { q: "sharedword", board_id: "missing-board" });
  expect(unknownBoard.status).toBe(404);
  expect(unknownBoard.body.error?.code).toBe("not_found");

  const boardsOnly = await search(open, alpha.id, { q: "sharedword", kinds: "board" });
  expect(boardsOnly.body.results.map((result) => result.id)).toEqual([sharedBoard.id]);
  expect(boardsOnly.body.results.every((result) => result.kind === "board")).toBe(true);
  const cardsOnly = await search(open, alpha.id, { q: "sharedword", kinds: "card" });
  expect(cardsOnly.body.results.map((result) => result.id).sort()).toEqual(
    [designNote.id, opsSticky.id].sort(),
  );
  expect(cardsOnly.body.results.every((result) => result.kind === "card")).toBe(true);
  const notesOnly = await search(open, alpha.id, { q: "sharedword", kinds: "note" });
  expect(notesOnly.body.results.map((result) => result.id)).toEqual([designNote.id]);
  const notesAndStickies = await search(open, alpha.id, {
    q: "sharedword",
    kinds: "note,sticky",
  });
  expect(notesAndStickies.body.results.map((result) => result.id).sort()).toEqual(
    [designNote.id, opsSticky.id].sort(),
  );
  const repeatedKinds = await search(open, alpha.id, "q=sharedword&kinds=note&kinds=sticky");
  expect(repeatedKinds.body.results.map((result) => result.id).sort()).toEqual(
    [designNote.id, opsSticky.id].sort(),
  );

  const byDesign = await search(open, alpha.id, { q: "sharedword", tags: "design" });
  expect(byDesign.body.results.map((result) => result.id)).toEqual([designNote.id]);
  const byBothTags = await search(open, alpha.id, { q: "sharedword", tags: "design,ui" });
  expect(byBothTags.body.results.map((result) => result.id)).toEqual([designNote.id]);
  const byUppercaseTag = await search(open, alpha.id, { q: "sharedword", tags: "DESIGN" });
  expect(byUppercaseTag.body.results.map((result) => result.id)).toEqual([designNote.id]);
  const byConflictingTags = await search(open, alpha.id, { q: "sharedword", tags: "design,ops" });
  expect(byConflictingTags.body.results).toEqual([]);
  const byRepeatedTags = await search(open, alpha.id, "q=sharedword&tags=design&tags=ops");
  expect(byRepeatedTags.body.results).toEqual([]);

  const limited = await search(open, alpha.id, { q: "sharedword", limit: "1" });
  expect(limited.status).toBe(200);
  expect(limited.body.results).toHaveLength(1);
  expect(limited.body.counts).toEqual({ boards: 1, cards: 2, total: 3 });

  const queryAlias = await search(open, alpha.id, { query: "sharedword", limit: "1" });
  expect(queryAlias.status).toBe(200);
  expect(queryAlias.body.results).toHaveLength(1);

  const invalidParams: Array<[string, Record<string, string>, string]> = [
    ["missing query", {}, "invalid"],
    ["blank query", { q: "   " }, "invalid"],
    ["long query", { q: "x".repeat(501) }, "invalid"],
    ["unknown kind", { q: "sharedword", kinds: "bogus" }, "invalid"],
    ["overlong tag", { q: "sharedword", tags: "x".repeat(81) }, "invalid"],
    ["zero limit", { q: "sharedword", limit: "0" }, "invalid"],
    ["oversized limit", { q: "sharedword", limit: "101" }, "invalid"],
    ["non-numeric limit", { q: "sharedword", limit: "lots" }, "invalid"],
  ];
  for (const [label, params, code] of invalidParams) {
    const response = await search(open, alpha.id, params);
    expect(response.status, `${label}: status`).toBe(400);
    expect(response.body.error?.code, `${label}: code`).toBe(code);
    expect(response.body.error?.message?.length ?? 0, `${label}: message`).toBeGreaterThan(0);
  }

  const unauthorized = await search(open, alpha.id, { q: "sharedword" }, null);
  expect(unauthorized.status).toBe(401);
  expect((await search(open, "not-a-garden", { q: "sharedword" })).status).toBe(404);
  const post = await ws.api<ErrorPayload>(open, `/api/gardens/${alpha.id}/search`, {
    method: "POST",
  });
  expect(post.status).toBe(405);
  expect(post.body.error?.code).toBe("method_not_allowed");
});

test("migration backfills existing Boards and Cards into the search index", async () => {
  const garden = ws.initGarden("legacy");
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${garden.dbPath}${suffix}`, { force: true });
  }
  const db = new Database(garden.dbPath);
  db.exec(
    "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
  );
  const initial = MIGRATIONS.find((migration) => migration.version === 1);
  if (!initial) throw new Error("Expected migration 1");
  db.exec(initial.sql);
  const now = new Date().toISOString();
  db.query("INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)").run(
    initial.name,
    now,
  );
  db.query(
    `INSERT INTO boards (id, space, type, title, temp_until, status, sort_order, camera_json, rev, created_at, updated_at)
     VALUES ('legacy-map', 'map', 'map', 'Legacy Map', NULL, 'active', 0, '{}', 1, ?, ?)`,
  ).run(now, now);
  db.query(
    `INSERT INTO nodes (id, board_id, kind, x, y, w, h, rot, z, parent_id, body_json, style_json, rev,
                        source_paths_json, verified_commit, status, tags_json, updated_by, updated_at)
     VALUES ('legacy-card', 'legacy-map', 'note', 0, 0, 270, 180, 0, 1, NULL,
             '{"text":"Ancient legacyword knowledge"}', '{}', 1, '[]', NULL, 'blocked', '["archived-tag"]', 'you', ?)`,
  ).run(now);
  db.close();

  const open = await ws.open("legacy");
  const cardHit = await search(open, garden.id, { q: "legacyword" });
  expect(cardHit.status).toBe(200);
  expect(cardHit.body.results).toHaveLength(1);
  expect(cardHit.body.results[0]).toMatchObject({
    kind: "card",
    id: "legacy-card",
    board_id: "legacy-map",
    board_title: "Legacy Map",
    card_kind: "note",
    status: "blocked",
    tags: ["archived-tag"],
  });
  expect(cardHit.body.results[0]?.snippet).toContain("legacyword");
  const boardHit = await search(open, garden.id, { q: "legacy" });
  expect(boardHit.body.results.some((result) => result.kind === "board")).toBe(true);
  const tagHit = await search(open, garden.id, { q: "archived-tag" });
  expect(tagHit.body.results.map((result) => result.id)).toEqual(["legacy-card"]);
});

test("large search result sets apply the SQL limit and keep full counts", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const board = await createBoard(open, garden.id, {
    type: "plan",
    space: "work",
    title: "Bulk board",
  });
  for (let batch = 0; batch < 2; batch += 1) {
    const cards = Array.from({ length: 60 }, (_, index) => ({
      kind: "sticky",
      body: { text: `bulkword item ${batch * 60 + index}` },
    }));
    const created = await createCards(open, board.id, cards);
    expect(created).toHaveLength(60);
  }
  const limited = await search(open, garden.id, { q: "bulkword", limit: "5" });
  expect(limited.status).toBe(200);
  expect(limited.body.results).toHaveLength(5);
  expect(limited.body.counts).toEqual({ boards: 0, cards: 120, total: 120 });
  for (const result of limited.body.results) {
    expect(result.kind).toBe("card");
    expect(result.snippet).toContain("bulkword");
  }
  const defaults = await search(open, garden.id, { q: "bulkword" });
  expect(defaults.status).toBe(200);
  expect(defaults.body.results).toHaveLength(20);
  expect(defaults.body.counts).toEqual({ boards: 0, cards: 120, total: 120 });
  const full = await search(open, garden.id, { q: "bulkword", limit: "100" });
  expect(full.status).toBe(200);
  expect(full.body.results).toHaveLength(100);
  expect(full.body.counts.total).toBe(120);
});
