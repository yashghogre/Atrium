import { expect, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

interface CardDto {
  id: string;
  body: { text: string };
  rev: number;
}

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

const AGENT_HEADERS = {
  "x-atrium-actor-kind": "agent",
  "x-atrium-actor": encodeURIComponent("Playwright Agent"),
};

async function mapBoardId(open: Awaited<ReturnType<TestWorkspace["open"]>>): Promise<string> {
  const listed = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = listed.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map.id;
}

test("two browser pages receive live card and board updates from each other and agents", async ({
  browser,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    await pageA.goto(open.url.toString());
    await pageB.goto(open.url.toString());
    await expect(pageA.getByRole("heading", { name: "This board is empty" })).toBeVisible();
    await expect(pageB.getByRole("heading", { name: "This board is empty" })).toBeVisible();

    await pageA.getByRole("button", { name: "Insert card" }).click();
    await pageA
      .getByRole("menu", { name: "Insert card" })
      .getByRole("menuitem", { name: "Sticky note", exact: true })
      .click();
    await expect(
      pageA.getByRole("article", { name: /Sticky note card: New sticky/ }),
    ).toBeVisible();
    await expect(
      pageB.getByRole("article", { name: /Sticky note card: New sticky/ }),
    ).toBeVisible();

    await pageA.getByRole("article", { name: /Sticky note card: New sticky/ }).dblclick();
    const editorA = pageA.getByRole("textbox", { name: "Edit sticky note text" });
    await expect(editorA).toBeVisible();
    await editorA.fill("Shared note");
    const saved = pageA.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname.startsWith("/api/cards/") &&
        response.ok(),
    );
    await editorA.press("Enter");
    const savedPayload = (await (await saved).json()) as { card: CardDto };
    await expect(
      pageB.getByRole("article", { name: /Sticky note card: Shared note/ }),
    ).toBeVisible();
    await expect(
      pageA.getByRole("article", { name: /Sticky note card: Shared note/ }),
    ).toBeVisible();

    const agentWrite = await ws.api<{ card: CardDto }>(open, `/api/cards/${savedPayload.card.id}`, {
      method: "PATCH",
      headers: AGENT_HEADERS,
      body: {
        patch: { body: { text: "Agent live update" } },
        expected_rev: savedPayload.card.rev,
      },
    });
    expect(agentWrite.status).toBe(200);
    await expect(
      pageA.getByRole("article", { name: /Sticky note card: Agent live update/ }),
    ).toBeVisible();
    await expect(
      pageB.getByRole("article", { name: /Sticky note card: Agent live update/ }),
    ).toBeVisible();

    const workA = pageA.getByRole("navigation", { name: "Spaces" }).getByRole("region", {
      name: "Work",
    });
    await workA.getByRole("button", { name: "New board in Work" }).click();
    await pageA
      .getByRole("menu", { name: "New board templates for Work" })
      .getByRole("menuitem", { name: /^Plan\b/ })
      .click();
    await expect(pageA.getByRole("heading", { level: 1, name: "Untitled plan" })).toBeVisible();
    const workB = pageB.getByRole("navigation", { name: "Spaces" }).getByRole("region", {
      name: "Work",
    });
    await expect(workB.getByRole("button", { name: /Untitled plan/ })).toBeVisible();
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("conflict banner keeps unsaved text and offers Show agent's version and Keep mine", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const mapId = await mapBoardId(open);
  const seeded = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${mapId}/cards`, {
    method: "POST",
    body: {
      cards: [
        {
          kind: "sticky",
          body: { text: "Server start" },
          x: 100,
          y: 160,
          w: 240,
          h: 170,
        },
        {
          kind: "sticky",
          body: { text: "Second start" },
          x: 500,
          y: 160,
          w: 240,
          h: 170,
        },
      ],
    },
  });
  const card1 = seeded.body.cards[0];
  const card2 = seeded.body.cards[1];
  if (!card1 || !card2) throw new Error("Expected two seeded cards");

  await page.goto(open.url.toString());
  await expect(page.getByRole("article", { name: /Sticky note card: Server start/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Sticky note card: Second start/ })).toBeVisible();

  await page.getByRole("article", { name: /Sticky note card: Server start/ }).dblclick();
  const editor = page.getByRole("textbox", { name: "Edit sticky note text" });
  await expect(editor).toBeVisible();
  await editor.fill("My unsaved draft");

  const agentWrite = await ws.api(open, `/api/cards/${card1.id}`, {
    method: "PATCH",
    headers: AGENT_HEADERS,
    body: { patch: { body: { text: "Agent version" } }, expected_rev: 1 },
  });
  expect(agentWrite.status).toBe(200);
  await expect(
    page.getByRole("article", { name: /Sticky note card: Agent version/ }),
  ).toBeVisible();
  const banner = page.getByRole("alert", { name: "Card changed in another session" });
  await expect(banner).toBeVisible();
  await expect(editor).toHaveValue("My unsaved draft");
  await expect(banner.getByRole("button", { name: "Show agent's version" })).toBeVisible();
  await expect(banner.getByRole("button", { name: "Keep mine" })).toBeVisible();

  // Pressing save before choosing must not overwrite the agent's version.
  await editor.press("Enter");
  await expect(banner).toBeVisible();
  await expect(editor).toHaveValue("My unsaved draft");
  const stillAgent = await ws.api<{ card: CardDto }>(open, `/api/cards/${card1.id}`);
  expect(stillAgent.body.card).toMatchObject({ body: { text: "Agent version" }, rev: 2 });

  await banner.getByRole("button", { name: "Show agent's version" }).click();
  await expect(banner).toBeHidden();
  await expect(editor).toHaveValue("Agent version");
  const saveAfterShow = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${card1.id}` &&
      response.ok(),
  );
  await editor.fill("Person after showing");
  await editor.press("Enter");
  await saveAfterShow;
  await expect(
    page.getByRole("article", { name: /Sticky note card: Person after showing/ }),
  ).toBeVisible();
  const serverAfterShow = await ws.api<{ card: CardDto }>(open, `/api/cards/${card1.id}`);
  expect(serverAfterShow.body.card.body.text).toBe("Person after showing");

  await page.getByRole("article", { name: /Sticky note card: Second start/ }).dblclick();
  await expect(editor).toBeVisible();
  await editor.fill("My kept draft");
  const agentSecond = await ws.api(open, `/api/cards/${card2.id}`, {
    method: "PATCH",
    headers: AGENT_HEADERS,
    body: { patch: { body: { text: "Agent second" } }, expected_rev: 1 },
  });
  expect(agentSecond.status).toBe(200);
  await expect(page.getByRole("article", { name: /Sticky note card: Agent second/ })).toBeVisible();
  await expect(banner).toBeVisible();
  await expect(editor).toHaveValue("My kept draft");
  await banner.getByRole("button", { name: "Keep mine" }).click();
  await expect(banner).toBeHidden();
  await expect(editor).toHaveValue("My kept draft");
  const saveKept = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${card2.id}` &&
      response.ok(),
  );
  await editor.press("Enter");
  await saveKept;
  await expect(
    page.getByRole("article", { name: /Sticky note card: My kept draft/ }),
  ).toBeVisible();
  const serverKept = await ws.api<{ card: CardDto }>(open, `/api/cards/${card2.id}`);
  expect(serverKept.body.card).toMatchObject({ body: { text: "My kept draft" }, rev: 3 });
});

test("a stale text save surfaces the conflict banner instead of overwriting", async ({ page }) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const mapId = await mapBoardId(open);
  const seeded = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${mapId}/cards`, {
    method: "POST",
    body: {
      cards: [
        {
          kind: "sticky",
          body: { text: "Original server text" },
          x: 100,
          y: 160,
          w: 240,
          h: 170,
        },
      ],
    },
  });
  const card = seeded.body.cards[0];
  if (!card) throw new Error("Expected seeded card");
  // No WebSocket delivery, so the editor still holds the older revision when saving.
  await page.routeWebSocket(/\/ws(\?|$)/, () => {});
  await page.goto(open.url.toString());
  await expect(
    page.getByRole("article", { name: /Sticky note card: Original server text/ }),
  ).toBeVisible();
  await page.getByRole("article", { name: /Sticky note card: Original server text/ }).dblclick();
  const editor = page.getByRole("textbox", { name: "Edit sticky note text" });
  await expect(editor).toBeVisible();
  await editor.fill("My draft before conflict");

  const agentWrite = await ws.api(open, `/api/cards/${card.id}`, {
    method: "PATCH",
    headers: AGENT_HEADERS,
    body: { patch: { body: { text: "Agent newer" } }, expected_rev: 1 },
  });
  expect(agentWrite.status).toBe(200);
  const banner = page.getByRole("alert", { name: "Card changed in another session" });
  await expect(banner).toBeHidden();

  const staleSave = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${card.id}` &&
      response.status() === 409,
  );
  await editor.press("Enter");
  await staleSave;
  await expect(banner).toBeVisible();
  await expect(editor).toHaveValue("My draft before conflict");
  const serverCard = await ws.api<{ card: CardDto }>(open, `/api/cards/${card.id}`);
  expect(serverCard.body.card).toMatchObject({ body: { text: "Agent newer" }, rev: 2 });

  await banner.getByRole("button", { name: "Show agent's version" }).click();
  await expect(banner).toBeHidden();
  await expect(editor).toHaveValue("Agent newer");
});

test("undo shortcut reverts only the person's edit, leaves agent edits, and stays native in inputs", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const mapId = await mapBoardId(open);
  const seeded = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${mapId}/cards`, {
    method: "POST",
    body: {
      cards: [
        {
          kind: "sticky",
          body: { text: "Person original" },
          x: 100,
          y: 160,
          w: 240,
          h: 170,
        },
        {
          kind: "sticky",
          body: { text: "Agent original" },
          x: 500,
          y: 160,
          w: 240,
          h: 170,
        },
      ],
    },
  });
  const cardA = seeded.body.cards[0];
  const cardB = seeded.body.cards[1];
  if (!cardA || !cardB) throw new Error("Expected two seeded cards");

  const undoRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/undo")) {
      undoRequests.push(request.url());
    }
  });

  await page.goto(open.url.toString());
  await expect(
    page.getByRole("article", { name: /Sticky note card: Person original/ }),
  ).toBeVisible();

  await page.getByRole("article", { name: /Sticky note card: Person original/ }).dblclick();
  const editor = page.getByRole("textbox", { name: "Edit sticky note text" });
  await expect(editor).toBeVisible();
  await editor.fill("Person edited");
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await editor.press("Enter");
  await saved;
  await expect(
    page.getByRole("article", { name: /Sticky note card: Person edited/ }),
  ).toBeVisible();

  const agentWrite = await ws.api<{ card: CardDto }>(open, `/api/cards/${cardB.id}`, {
    method: "PATCH",
    headers: AGENT_HEADERS,
    body: { patch: { body: { text: "Agent edited" } }, expected_rev: 1 },
  });
  expect(agentWrite.status).toBe(200);
  await expect(page.getByRole("article", { name: /Sticky note card: Agent edited/ })).toBeVisible();

  const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";

  // Inside a text editor the shortcut stays native and never calls the undo endpoint.
  await page.getByRole("article", { name: /Sticky note card: Person edited/ }).dblclick();
  await expect(editor).toBeVisible();
  await editor.press(undoKey);
  await page.waitForTimeout(150);
  expect(undoRequests).toHaveLength(0);
  const beforeUndo = await ws.api<{ card: CardDto }>(open, `/api/cards/${cardA.id}`);
  expect(beforeUndo.body.card.body.text).toBe("Person edited");
  await editor.press("Escape");
  await expect(editor).toBeHidden();
  await page.mouse.click(1000, 650);

  const undoResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/undo") &&
      response.ok(),
  );
  await page.keyboard.press(undoKey);
  await undoResponse;
  expect(undoRequests).toHaveLength(1);
  await expect(
    page.getByRole("article", { name: /Sticky note card: Person original/ }),
  ).toBeVisible();
  await expect(page.getByRole("article", { name: /Sticky note card: Agent edited/ })).toBeVisible();
  const afterUndoA = await ws.api<{ card: CardDto }>(open, `/api/cards/${cardA.id}`);
  const afterUndoB = await ws.api<{ card: CardDto }>(open, `/api/cards/${cardB.id}`);
  expect(afterUndoA.body.card.body.text).toBe("Person original");
  expect(afterUndoB.body.card.body.text).toBe("Agent edited");
});
