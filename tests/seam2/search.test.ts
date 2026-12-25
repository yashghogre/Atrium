import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import {
  callCreateBoard,
  callListBoards,
  callSearch,
  callTool,
  connectMcp,
  type McpSession,
} from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

setDefaultTimeout(30_000);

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

async function mapBoard(session: McpSession): Promise<{ id: string }> {
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map;
}

test("search returns compact Board and Card results with snippets, status and tags", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = await mapBoard(session);

  const createdBoard = await callCreateBoard(session, {
    template: "plan",
    space: "work",
    title: "Atrium launch",
  });
  expect(createdBoard.isError).toBe(false);
  const board = createdBoard.result?.board;
  if (!board) throw new Error("Expected created board");

  const filler = Array.from({ length: 45 }, (_, index) => `padding${index}`).join(" ");
  const longText = `${filler} needleword ${filler}`;
  const created = await callTool<{ ok: boolean; ids: string[]; cards: Array<{ id: string }> }>(
    session,
    "create_nodes",
    {
      board_id: map.id,
      nodes: [
        {
          kind: "note",
          body: { text: longText },
          status: "in progress",
          tags: ["search", "ui"],
        },
      ],
    },
  );
  expect(created.isError).toBe(false);
  const cardId = created.result?.ids[0];
  if (!cardId) throw new Error("Expected created card");

  const hit = await callSearch(session, { query: "needleword" });
  expect(hit.isError).toBe(false);
  expect(hit.result?.garden_id).toBe(garden.id);
  expect(hit.result?.query).toBe("needleword");
  expect(hit.result?.counts).toEqual({ boards: 0, cards: 1, total: 1 });
  expect(hit.result?.results).toHaveLength(1);
  const result = hit.result?.results[0];
  if (!result) throw new Error("Expected search result");
  expect(result).toMatchObject({
    kind: "card",
    id: cardId,
    board_id: map.id,
    board_title: "Map",
    board_space: "map",
    card_kind: "note",
    status: "in progress",
    tags: ["search", "ui"],
  });
  expect(result.snippet).toContain("needleword");
  expect(result.snippet).toContain("…");
  expect(result.snippet.length).toBeLessThan(longText.length);
  expect(Object.keys(result).sort()).toEqual(
    [
      "board_id",
      "board_space",
      "board_title",
      "card_kind",
      "id",
      "kind",
      "snippet",
      "status",
      "tags",
    ].sort(),
  );

  const boardHit = await callSearch(session, { query: "Atrium" });
  expect(boardHit.isError).toBe(false);
  expect(boardHit.result?.counts).toEqual({ boards: 1, cards: 0, total: 1 });
  expect(boardHit.result?.results[0]).toMatchObject({
    kind: "board",
    id: board.id,
    board_id: board.id,
    board_title: "Atrium launch",
    board_space: "work",
    card_kind: null,
    status: null,
    tags: [],
    snippet: "Atrium launch",
  });

  const templateHit = await callSearch(session, { query: "Milestones" });
  expect(templateHit.isError).toBe(false);
  expect(templateHit.result?.results[0]).toMatchObject({
    kind: "card",
    board_id: board.id,
    card_kind: "note",
  });
  expect(templateHit.result?.results[0]?.snippet).toContain("Milestones");
});

test("search resolves the Garden from the project folder and only searches another Garden when garden_id is supplied", async () => {
  const alpha = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");

  session = await connectMcp(ws, { cwd: alpha.dir });
  const alphaMap = await mapBoard(session);
  const alphaBoard = (
    await callCreateBoard(session, { template: "plan", space: "work", title: "Alpha roadmap" })
  ).result?.board;
  if (!alphaBoard) throw new Error("Expected alpha board");
  const alphaNode = await callTool<{ ids: string[] }>(session, "create_nodes", {
    board_id: alphaMap.id,
    nodes: [{ kind: "note", body: { text: "sharedword alpha card" } }],
  });
  const alphaCardId = alphaNode.result?.ids[0];
  if (!alphaCardId) throw new Error("Expected alpha card");
  await session.close();
  session = null;

  session = await connectMcp(ws, { cwd: beta.dir });
  const betaMap = await mapBoard(session);
  const betaBoard = (
    await callCreateBoard(session, { template: "plan", space: "work", title: "Beta roadmap" })
  ).result?.board;
  if (!betaBoard) throw new Error("Expected beta board");
  const betaNode = await callTool<{ ids: string[] }>(session, "create_nodes", {
    board_id: betaMap.id,
    nodes: [{ kind: "note", body: { text: "sharedword beta card" } }],
  });
  const betaCardId = betaNode.result?.ids[0];
  if (!betaCardId) throw new Error("Expected beta card");

  const ownGarden = await callSearch(session, { query: "sharedword" });
  expect(ownGarden.isError).toBe(false);
  expect(ownGarden.result?.garden_id).toBe(beta.id);
  expect(ownGarden.result?.results.map((result) => result.id)).toEqual([betaCardId]);
  expect(ownGarden.result?.results.some((result) => result.id === alphaCardId)).toBe(false);

  const otherGarden = await callSearch(session, {
    query: "sharedword",
    garden_id: alpha.id,
  });
  expect(otherGarden.isError).toBe(false);
  expect(otherGarden.result?.garden_id).toBe(alpha.id);
  expect(otherGarden.result?.results.map((result) => result.id)).toEqual([alphaCardId]);
  expect(otherGarden.result?.results.some((result) => result.id === betaCardId)).toBe(false);

  const ownBoard = await callSearch(session, { query: "roadmap" });
  expect(ownBoard.result?.results.map((result) => result.id)).toEqual([betaBoard.id]);
  const otherBoard = await callSearch(session, {
    query: "roadmap",
    garden_id: alpha.id,
  });
  expect(otherBoard.result?.results.map((result) => result.id)).toEqual([alphaBoard.id]);

  const crossBoardFilter = await callSearch(session, {
    query: "sharedword",
    board_id: alphaBoard.id,
  });
  expect(crossBoardFilter.isError).toBe(true);
  expect(crossBoardFilter.error?.code).toBe("not_found");

  const missingGarden = await callSearch(session, {
    query: "sharedword",
    garden_id: "not-a-garden",
  });
  expect(missingGarden.isError).toBe(true);
  expect(missingGarden.error?.code).toBe("not_found");

  await session.close();
  session = null;
  const plain = path.join(ws.root, "plain-folder");
  mkdirSync(plain, { recursive: true });
  session = await connectMcp(ws, { cwd: plain });
  const outside = await callSearch(session, { query: "sharedword" });
  expect(outside.isError).toBe(true);
  expect(outside.error?.code).toBe("not_found");
  expect(outside.error?.message).toContain(plain);
  expect(existsSync(path.join(plain, ".atrium"))).toBe(false);
});

test("search filters by board, kinds, tags and limit and returns structured errors for invalid input", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = await mapBoard(session);
  const createdBoard = await callCreateBoard(session, {
    template: "plan",
    space: "work",
    title: "Filters board",
  });
  const board = createdBoard.result?.board;
  if (!board) throw new Error("Expected board");

  const created = await callTool<{ ids: string[] }>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      {
        kind: "note",
        body: { text: "filterword design note" },
        status: "todo",
        tags: ["design", "ui"],
      },
    ],
  });
  const noteId = created.result?.ids[0];
  const second = await callTool<{ ids: string[] }>(session, "create_nodes", {
    board_id: board.id,
    nodes: [
      {
        kind: "sticky",
        body: { text: "filterword ops sticky" },
        status: "in progress",
        tags: ["ops"],
      },
    ],
  });
  const stickyId = second.result?.ids[0];
  if (!noteId || !stickyId) throw new Error("Expected cards");

  const all = await callSearch(session, { query: "filterword" });
  expect(all.isError).toBe(false);
  expect(all.result?.counts).toEqual({ boards: 0, cards: 2, total: 2 });
  expect(all.result?.results.map((result) => result.id).sort()).toEqual([noteId, stickyId].sort());

  const cardsOnly = await callSearch(session, { query: "filterword", kinds: ["card"] });
  expect(cardsOnly.result?.results).toHaveLength(2);
  const notesOnly = await callSearch(session, { query: "filterword", kinds: ["note"] });
  expect(notesOnly.result?.results.map((result) => result.id)).toEqual([noteId]);
  const boardsOnly = await callSearch(session, { query: "filterword", kinds: ["board"] });
  expect(boardsOnly.result?.results).toEqual([]);

  const byBoard = await callSearch(session, { query: "filterword", board_id: board.id });
  expect(byBoard.result?.results.map((result) => result.id)).toEqual([stickyId]);

  const byTag = await callSearch(session, { query: "filterword", tags: ["design"] });
  expect(byTag.result?.results.map((result) => result.id)).toEqual([noteId]);
  const bothTags = await callSearch(session, { query: "filterword", tags: ["design", "ops"] });
  expect(bothTags.result?.results).toEqual([]);

  const limited = await callSearch(session, { query: "filterword", limit: 1 });
  expect(limited.isError).toBe(false);
  expect(limited.result?.results).toHaveLength(1);
  expect(limited.result?.counts).toEqual({ boards: 0, cards: 2, total: 2 });

  const invalidCases: Array<[string, Record<string, unknown>]> = [
    ["empty query", { query: "" }],
    ["blank query", { query: "   " }],
    ["long query", { query: "x".repeat(501) }],
    ["zero limit", { query: "filterword", limit: 0 }],
    ["oversized limit", { query: "filterword", limit: 101 }],
    ["fractional limit", { query: "filterword", limit: 1.5 }],
    ["unknown kind", { query: "filterword", kinds: ["bogus"] }],
    ["blank tag", { query: "filterword", tags: [" "] }],
    ["long tag", { query: "filterword", tags: ["x".repeat(81)] }],
  ];
  for (const [label, args] of invalidCases) {
    const response = await callSearch(session, args as Parameters<typeof callSearch>[1]);
    expect(response.isError, `${label}: isError`).toBe(true);
    expect(response.error?.code, `${label}: code`).toBe("invalid");
    expect(response.error?.message.length, `${label}: message`).toBeGreaterThan(0);
  }

  const missingBoard = await callSearch(session, {
    query: "filterword",
    board_id: "missing-board",
  });
  expect(missingBoard.isError).toBe(true);
  expect(missingBoard.error?.code).toBe("not_found");
});
