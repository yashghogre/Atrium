import { expect, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

test("creates a Frame, drags a Card in and out, moves and resizes the Frame with its members", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  await page.getByRole("button", { name: "Insert card" }).click();
  const menu = page.getByRole("menu", { name: "Insert card" });
  const frameResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/cards") &&
      response.ok(),
  );
  await menu.getByRole("menuitem", { name: "Frame", exact: true }).click();
  const frameCard = (await (await frameResponse).json()).cards[0] as {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
  };
  const frame = page.getByRole("article", { name: "Frame card: Frame" });
  await expect(frame).toBeVisible();

  await page.getByRole("button", { name: "Insert card" }).click();
  const stickyResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/cards") &&
      response.ok(),
  );
  await menu.getByRole("menuitem", { name: "Sticky note", exact: true }).click();
  const stickyCard = (await (await stickyResponse).json()).cards[0] as {
    id: string;
    x: number;
    y: number;
  };
  const sticky = page.getByRole("article", { name: /Sticky note card: New sticky/ });
  await expect(sticky).toBeVisible();

  const frameBox = await frame.boundingBox();
  const stickyBox = await sticky.boundingBox();
  if (!frameBox || !stickyBox) throw new Error("Expected Frame and sticky bounds");

  const intoFrame = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${stickyCard.id}` &&
      response.ok(),
  );
  await page.mouse.move(stickyBox.x + stickyBox.width / 2, stickyBox.y + stickyBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  const joined = (await (await intoFrame).json()).card as {
    x: number;
    y: number;
    parent_id: string | null;
  };
  expect(joined.parent_id).toBe(frameCard.id);

  const beforeMove = await sticky.boundingBox();
  if (!beforeMove) throw new Error("Expected sticky bounds before Frame move");
  const moveFrame = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${frameCard.id}` &&
      response.ok(),
  );
  await page.mouse.move(frameBox.x + 30, frameBox.y + 25);
  await page.mouse.down();
  await page.mouse.move(frameBox.x + 90, frameBox.y + 55, { steps: 6 });
  await page.mouse.up();
  const movedFrame = (await (await moveFrame).json()) as {
    card: { x: number; y: number };
    cards: Array<{ id: string; x: number; y: number }>;
  };
  expect(movedFrame.card.x).toBe(frameCard.x + 60);
  expect(movedFrame.card.y).toBe(frameCard.y + 30);
  expect(movedFrame.cards.find((card) => card.id === stickyCard.id)).toMatchObject({
    x: joined.x + 60,
    y: joined.y + 30,
  });
  const afterMove = await sticky.boundingBox();
  if (!afterMove) throw new Error("Expected sticky bounds after Frame move");
  expect(Math.abs(afterMove.x - beforeMove.x - 60)).toBeLessThan(3);
  expect(Math.abs(afterMove.y - beforeMove.y - 30)).toBeLessThan(3);

  const resizeHandle = page.getByRole("button", { name: "Resize card" });
  const resizeBox = await resizeHandle.boundingBox();
  if (!resizeBox) throw new Error("Expected Frame resize handle");
  const resizeFrame = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${frameCard.id}` &&
      response.ok(),
  );
  await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    resizeBox.x + resizeBox.width / 2 + 50,
    resizeBox.y + resizeBox.height / 2 + 30,
    { steps: 5 },
  );
  await page.mouse.up();
  const resized = (await (await resizeFrame).json()).card as { w: number; h: number };
  expect(resized.w).toBe(frameCard.w + 50);
  expect(resized.h).toBe(frameCard.h + 30);

  const movedFrameBox = await frame.boundingBox();
  const insideBox = await sticky.boundingBox();
  if (!movedFrameBox || !insideBox) throw new Error("Expected moved Frame and sticky bounds");
  const outOfFrame = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${stickyCard.id}` &&
      response.ok(),
  );
  await page.mouse.move(insideBox.x + insideBox.width / 2, insideBox.y + insideBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    movedFrameBox.x + movedFrameBox.width + 140,
    movedFrameBox.y + movedFrameBox.height / 2,
    { steps: 8 },
  );
  await page.mouse.up();
  const left = (await (await outOfFrame).json()).card as { parent_id: string | null };
  expect(left.parent_id).toBeNull();

  await page.reload();
  await expect(page.getByRole("article", { name: "Frame card: Frame" })).toBeVisible();
  await expect(page.getByRole("article", { name: /Sticky note card: New sticky/ })).toBeVisible();
});

test("creates a Portal from the insert menu picker and opens its target Board when clicked", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const target = await ws.api<{ board: { id: string; title: string; rev: number } }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
    { method: "POST", body: { type: "plan", space: "work", title: "Target plan" } },
  );
  expect(target.status).toBe(201);
  const archived = await ws.api<{ board: { status: string } }>(
    open,
    `/api/boards/${target.body.board.id}`,
    { method: "PATCH", body: { archive: true, expected_rev: target.body.board.rev } },
  );
  expect(archived.status).toBe(200);
  expect(archived.body.board.status).toBe("archived");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Portal", exact: true })
    .click();
  const picker = page.getByRole("menu", { name: "Choose portal target" });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("menuitem", { name: "Map", exact: true })).toHaveCount(0);
  const portalResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/cards") &&
      response.ok(),
  );
  await picker.getByRole("menuitem", { name: "Target plan", exact: true }).click();
  const portalCard = (await (await portalResponse).json()).cards[0] as {
    kind: string;
    body: { target_board_id: string };
  };
  expect(portalCard.kind).toBe("portal");
  expect(portalCard.body.target_board_id).toBe(target.body.board.id);

  const portal = page.getByRole("article", { name: "Portal card: Target plan" });
  await expect(portal).toBeVisible();
  await expect(portal).toContainText("Target plan");
  await portal.click();
  await expect(page.getByRole("heading", { level: 1, name: "Target plan" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Board actions" })).toContainText("Archived");
  await expect(
    page.getByRole("navigation", { name: "Spaces" }).getByRole("button", { name: /^Target plan/ }),
  ).toHaveAttribute("aria-current", "page");
});

test("renders a seeded edge with its label and dashed style between Cards and updates it on drag", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();
  const boards = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const cards = await ws.api<{ cards: Array<{ id: string }> }>(
    open,
    `/api/boards/${map.id}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          { kind: "sticky", body: { text: "Alpha" }, x: 80, y: 160, w: 220, h: 120 },
          { kind: "note", body: { text: "Beta" }, x: 520, y: 160, w: 220, h: 120 },
        ],
      },
    },
  );
  expect(cards.status).toBe(201);
  const [alpha, beta] = cards.body.cards;
  if (!alpha || !beta) throw new Error("Expected seeded cards");
  const edge = await ws.api<{ edges: Array<{ id: string }> }>(open, `/api/boards/${map.id}/edges`, {
    method: "POST",
    body: {
      edges: [
        {
          from_id: alpha.id,
          to_id: beta.id,
          label: "supports",
          style: { line: "dashed", arrow: "forward" },
        },
      ],
    },
  });
  expect(edge.status).toBe(201);

  await page.reload();
  const alphaCard = page.getByRole("article", { name: /Sticky note card: Alpha/ });
  const betaCard = page.getByRole("article", { name: /Note card: Beta/ });
  await expect(alphaCard).toBeVisible();
  await expect(betaCard).toBeVisible();
  const edgeGraphic = page.getByRole("img", {
    name: "Edge from Alpha to Beta: supports (dashed line)",
  });
  await expect(edgeGraphic).toBeVisible();
  await expect(page.getByText("supports", { exact: true })).toBeVisible();
  const line = edgeGraphic.locator("line");
  await expect(line).toHaveAttribute("stroke-dasharray", "8 5");
  await expect(line).toHaveAttribute("marker-end", "url(#card-edge-arrow)");
  const x2Before = Number(await line.getAttribute("x2"));

  const betaBox = await betaCard.boundingBox();
  if (!betaBox) throw new Error("Expected Beta card bounds");
  const patch = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${beta.id}` &&
      response.ok(),
  );
  await page.mouse.move(betaBox.x + betaBox.width / 2, betaBox.y + betaBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(betaBox.x + betaBox.width / 2 + 60, betaBox.y + betaBox.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  await patch;
  await expect
    .poll(async () => Number(await line.getAttribute("x2")))
    .toBeGreaterThan(x2Before + 50);
});
