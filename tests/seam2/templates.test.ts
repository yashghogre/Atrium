import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { callCreateBoard, callTool, connectMcp, type McpSession } from "../helpers/mcp";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  parent_id: string | null;
  body: { text: string };
  style: Record<string, unknown>;
  rev: number;
  source_paths: string[];
  verified_commit: string | null;
  status: string | null;
  tags: string[];
  z: number;
  rot: number;
}

interface EdgeDto {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  style: { line: string; arrow: string };
  meta: Record<string, unknown>;
  rev: number;
}

interface BoardDetail {
  board: {
    id: string;
    space: string;
    type: string;
    title: string;
    status: string;
    temporary: boolean;
    rev: number;
    card_count: number;
  };
  cards: CardDto[];
  edges: EdgeDto[];
}

interface ErrorPayload {
  error?: { code?: string; message?: string };
}

setDefaultTimeout(20_000);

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

async function readBoard(open: OpenResult, boardId: string): Promise<BoardDetail> {
  const response = await ws.api<BoardDetail & ErrorPayload>(open, `/api/boards/${boardId}`);
  expect(response.status).toBe(200);
  return response.body;
}

async function seedTemplatedBoard(open: OpenResult, gardenId: string) {
  const source = await ws.api<{ board: { id: string } } & ErrorPayload>(
    open,
    `/api/gardens/${gardenId}/boards`,
    { method: "POST", body: { type: "plan", space: "work", title: "Source" } },
  );
  expect(source.status).toBe(201);
  const sourceId = source.body.board.id;
  const created = await ws.api<{ cards: CardDto[] } & ErrorPayload>(
    open,
    `/api/boards/${sourceId}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          { kind: "frame", body: { text: "Group" }, x: 40, y: 80, w: 420, h: 300 },
          {
            kind: "sticky",
            body: { text: "Template task" },
            x: 90,
            y: 130,
            w: 220,
            h: 140,
            rot: 3,
            status: "in progress",
            tags: ["api"],
            source_paths: ["src/api.ts"],
            verified_commit: "abc1234",
            style: { accent: "blue" },
          },
          { kind: "note", body: { text: "Template note" }, x: 520, y: 130 },
        ],
      },
    },
  );
  expect(created.status).toBe(201);
  const [frame, sticky, note] = created.body.cards;
  if (!frame || !sticky || !note) throw new Error("Expected seeded cards");
  const joined = await ws.api<{ card: CardDto } & ErrorPayload>(open, `/api/cards/${sticky.id}`, {
    method: "PATCH",
    body: { patch: { parent_id: frame.id }, expected_rev: sticky.rev },
  });
  expect(joined.status).toBe(200);
  const edge = await ws.api<{ edges: EdgeDto[] } & ErrorPayload>(
    open,
    `/api/boards/${sourceId}/edges`,
    {
      method: "POST",
      body: {
        edges: [
          {
            from_id: sticky.id,
            to_id: note.id,
            label: "blocks",
            style: { line: "dashed", arrow: "back" },
          },
        ],
      },
    },
  );
  expect(edge.status).toBe(201);
  const saved = await ws.api<{ template: { id: string } } & ErrorPayload>(
    open,
    `/api/boards/${sourceId}/templates`,
    { method: "POST", body: { name: "Launch layout" } },
  );
  expect(saved.status).toBe(201);
  const sourceDetail = await readBoard(open, sourceId);
  return {
    sourceId,
    sourceCards: sourceDetail.cards,
    sourceEdge: sourceDetail.edges[0] as EdgeDto,
    templateId: saved.body.template.id,
  };
}

function expectCopiedStructure(
  detail: BoardDetail,
  sourceCards: CardDto[],
  sourceEdge: EdgeDto,
  copiedId: string,
) {
  expect(detail.board.id).toBe(copiedId);
  expect(detail.cards).toHaveLength(3);
  const sourceIds = new Set(sourceCards.map((card) => card.id));
  for (const card of detail.cards) expect(sourceIds.has(card.id)).toBe(false);

  const frame = detail.cards.find((card) => card.kind === "frame");
  const sticky = detail.cards.find((card) => card.kind === "sticky");
  const note = detail.cards.find((card) => card.kind === "note");
  if (!frame || !sticky || !note) throw new Error("Expected copied frame, sticky and note");
  expect(frame).toMatchObject({ body: { text: "Group" }, x: 40, y: 80, w: 420, h: 300 });
  expect(sticky).toMatchObject({
    body: { text: "Template task" },
    x: 90,
    y: 130,
    w: 220,
    h: 140,
    rot: 3,
    parent_id: frame.id,
    status: "in progress",
    tags: ["api"],
    source_paths: ["src/api.ts"],
    verified_commit: "abc1234",
    style: { accent: "blue" },
    rev: 1,
  });
  expect(sticky.id).not.toBe(sourceCards.find((card) => card.kind === "sticky")?.id);
  expect(note).toMatchObject({ body: { text: "Template note" }, rev: 1 });

  expect(detail.edges).toHaveLength(1);
  const edge = detail.edges[0];
  if (!edge) throw new Error("Expected copied edge");
  expect(edge).toMatchObject({
    board_id: copiedId,
    from_id: sticky.id,
    to_id: note.id,
    label: "blocks",
    style: { line: "dashed", arrow: "back" },
    meta: {},
    rev: 1,
  });
  expect(edge.id).not.toBe(sourceEdge.id);
}

test("MCP create_board copies a user-saved Template by name and by id with new ids and isolation", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const { templateId, sourceCards, sourceEdge, sourceId } = await seedTemplatedBoard(
    open,
    garden.id,
  );
  session = await connectMcp(ws, { cwd: garden.dir });

  const byName = await callCreateBoard(session, { template: "Launch layout" });
  expect(byName.isError).toBe(false);
  const nameBoard = byName.result?.board;
  if (!nameBoard) throw new Error("Expected board created by name");
  expect(nameBoard).toMatchObject({
    space: "work",
    type: "plan",
    title: "Launch layout",
    status: "active",
    temporary: false,
    rev: 1,
    card_count: 3,
  });
  expect(nameBoard.id).not.toBe(sourceId);
  expect(byName.result?.ids).toEqual([nameBoard.id]);
  const nameDetail = await readBoard(open, nameBoard.id);
  expectCopiedStructure(nameDetail, sourceCards, sourceEdge, nameBoard.id);

  const byId = await callCreateBoard(session, {
    template: templateId,
    title: "By id",
    space: "work",
  });
  expect(byId.isError).toBe(false);
  const idBoard = byId.result?.board;
  if (!idBoard) throw new Error("Expected board created by id");
  expect(idBoard).toMatchObject({ space: "work", type: "plan", title: "By id", card_count: 3 });
  expect(idBoard.id).not.toBe(nameBoard.id);
  expect(idBoard.id).not.toBe(sourceId);
  const idDetail = await readBoard(open, idBoard.id);
  expectCopiedStructure(idDetail, sourceCards, sourceEdge, idBoard.id);
  const firstCopyIds = new Set(nameDetail.cards.map((card) => card.id));
  for (const card of idDetail.cards) expect(firstCopyIds.has(card.id)).toBe(false);

  // Editing a copied Board must not change the saved Template or later copies.
  const copiedSticky = nameDetail.cards.find((card) => card.kind === "sticky");
  if (!copiedSticky) throw new Error("Expected copied sticky");
  const edited = await callTool<{ ok: boolean; ids: string[]; cards: CardDto[] }>(
    session,
    "update_nodes",
    {
      nodes: [
        {
          id: copiedSticky.id,
          patch: { body: { text: "Copy edited" } },
          expected_rev: copiedSticky.rev,
        },
      ],
    },
  );
  expect(edited.isError).toBe(false);
  const again = await callCreateBoard(session, { template: "Launch layout" });
  expect(again.isError).toBe(false);
  const againBoard = again.result?.board;
  if (!againBoard) throw new Error("Expected second copy");
  const againDetail = await readBoard(open, againBoard.id);
  expect(againDetail.cards.find((card) => card.kind === "sticky")?.body.text).toBe("Template task");
  const editedCopy = await readBoard(open, nameBoard.id);
  expect(editedCopy.cards.find((card) => card.kind === "sticky")?.body.text).toBe("Copy edited");
  const sourceAfter = await readBoard(open, sourceId);
  expect(sourceAfter.cards.find((card) => card.kind === "sticky")?.body.text).toBe("Template task");

  const unknown = await callCreateBoard(session, { template: "No saved template", space: "work" });
  expect(unknown.isError).toBe(true);
  expect(unknown.error?.code).toBe("invalid");
  expect(unknown.error?.message).toContain("Unknown template");

  const missingGarden = await callCreateBoard(session, {
    template: "Launch layout",
    garden_id: "missing-garden",
  });
  expect(missingGarden.isError).toBe(true);
  expect(missingGarden.error?.code).toBe("not_found");

  const badSpace = await callCreateBoard(session, { template: "Launch layout", space: "map" });
  expect(badSpace.isError).toBe(true);
  expect(badSpace.error?.code).toBe("invalid");
});
