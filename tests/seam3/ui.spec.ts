import { expect, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

test("boots dark with the fixed Spaces sidebar and opens the empty Map and Inbox boards", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());

  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    "rgb(14, 14, 18)",
  );
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(
    "dark",
  );

  const spaces = page.getByRole("navigation", { name: "Spaces" });
  await expect(spaces).toBeVisible();
  for (const space of ["Map", "Brain", "Work", "Inbox", "Archive"]) {
    await expect(spaces.getByRole("heading", { level: 2, name: space, exact: true })).toBeVisible();
  }

  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();
  await expect(spaces.getByRole("button", { name: "Map", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  await expect(page.getByText("Your Garden's pinned overview will live here.")).toBeVisible();

  await spaces.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  await expect(
    page.getByText("Quick captures and unfiled agent findings land here."),
  ).toBeVisible();
  await expect(spaces.getByRole("button", { name: "Inbox", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(spaces.getByRole("button", { name: "Map", exact: true })).not.toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("switches between registered Gardens from the Garden switcher in one window", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());

  const switcher = page.getByRole("button", { name: /alpha/ });
  await expect(switcher).toBeVisible();
  await expect(switcher).toHaveAttribute("aria-haspopup", "menu");
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();

  await switcher.click();
  const menu = page.getByRole("menu", { name: "Switch garden" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /alpha/ })).toBeVisible();
  const betaItem = menu.getByRole("menuitem", { name: /beta/ });
  await expect(betaItem).toBeVisible();

  const boardsRequest = page.waitForResponse(
    (response) => response.url().includes(`/api/gardens/${beta.id}/boards`) && response.ok(),
  );
  await betaItem.click();
  await boardsRequest;

  await expect(page.getByRole("button", { name: /beta/ })).toBeVisible();
  await expect(page.getByRole("menu", { name: "Switch garden" })).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Spaces" })
      .getByRole("button", { name: "Map", exact: true }),
  ).toHaveAttribute("aria-current", "page");
});

test("inserts text cards from the toolbar and slash menu, edits in place and keeps text across reload", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  await page.getByRole("button", { name: "Insert card" }).click();
  const menu = page.getByRole("menu", { name: "Insert card" });
  await expect(menu).toBeVisible();
  for (const label of [
    "Sticky note",
    "Note",
    "Question",
    "Decision",
    "Source",
    "Link",
    "Heading",
    "Code",
    "Table",
  ]) {
    await expect(menu.getByRole("menuitem", { name: label, exact: true })).toBeVisible();
  }
  await menu.getByRole("menuitem", { name: "Sticky note", exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeHidden();
  const sticky = page.getByRole("article", { name: /Sticky note card: New sticky/ });
  await expect(sticky).toBeVisible();

  await page.keyboard.press("/");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Heading", exact: true }).click();
  await expect(menu).toBeHidden();
  const heading = page.getByRole("article", { name: /Heading card: Heading/ });
  await expect(heading).toBeVisible();

  await sticky.dblclick();
  const stickyEditor = page.getByRole("textbox", { name: "Edit sticky note text" });
  await expect(stickyEditor).toBeVisible();
  await stickyEditor.fill("Remember the milk");
  const saveSticky = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await stickyEditor.press("Enter");
  await saveSticky;
  await expect(
    page.getByRole("article", { name: /Sticky note card: Remember the milk/ }),
  ).toBeVisible();
  await expect(stickyEditor).toBeHidden();

  await heading.dblclick();
  const headingEditor = page.getByRole("textbox", { name: "Edit heading text" });
  await expect(headingEditor).toBeVisible();
  await headingEditor.fill("Sprint plan");
  const saveHeading = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await page.mouse.click(1000, 200);
  await saveHeading;
  await expect(page.getByRole("article", { name: /Heading card: Sprint plan/ })).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole("article", { name: /Sticky note card: Remember the milk/ }),
  ).toBeVisible();
  await expect(page.getByRole("article", { name: /Heading card: Sprint plan/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeHidden();
});

test("drags, resizes, rotates and deletes a selected card with its handles", async ({ page }) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());

  const createResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/cards") &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Sticky note" })
    .click();
  const initial = (await (await createResponse).json()).cards[0] as {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    rot: number;
  };
  const sticky = page.getByRole("article", { name: /Sticky note card: New sticky/ });
  await expect(sticky).toBeVisible();
  await expect(page.getByRole("button", { name: "Rotate card" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resize card" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete card" })).toBeVisible();

  const box = await sticky.boundingBox();
  if (!box) throw new Error("Expected sticky card bounds");
  const cardPatch = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname.startsWith("/api/cards/") &&
        response.ok(),
    );

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 40, { steps: 5 });
  const dragResponse = cardPatch();
  await page.mouse.up();
  const dragged = (await (await dragResponse).json()).card;
  expect(dragged.x).toBe(initial.x + 80);
  expect(dragged.y).toBe(initial.y + 40);
  const afterDrag = await sticky.boundingBox();
  if (!afterDrag) throw new Error("Expected dragged card bounds");
  expect(Math.abs(afterDrag.x - (box.x + 80))).toBeLessThan(3);
  expect(Math.abs(afterDrag.y - (box.y + 40))).toBeLessThan(3);

  const resizeHandle = page.getByRole("button", { name: "Resize card" });
  const resizeBox = await resizeHandle.boundingBox();
  if (!resizeBox) throw new Error("Expected resize handle bounds");
  await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    resizeBox.x + resizeBox.width / 2 + 60,
    resizeBox.y + resizeBox.height / 2 + 30,
    { steps: 5 },
  );
  const resizeResponse = cardPatch();
  await page.mouse.up();
  const resized = (await (await resizeResponse).json()).card;
  expect(resized.w).toBe(initial.w + 60);
  expect(resized.h).toBe(initial.h + 30);
  const afterResize = await sticky.boundingBox();
  if (!afterResize) throw new Error("Expected resized card bounds");
  expect(afterResize.width).toBeGreaterThan(afterDrag.width + 50);
  expect(afterResize.height).toBeGreaterThan(afterDrag.height + 20);

  const rotateHandle = page.getByRole("button", { name: "Rotate card" });
  const rotateBox = await rotateHandle.boundingBox();
  if (!rotateBox) throw new Error("Expected rotate handle bounds");
  const centerX = afterResize.x + afterResize.width / 2;
  const centerY = afterResize.y + afterResize.height / 2;
  await page.mouse.move(rotateBox.x + rotateBox.width / 2, rotateBox.y + rotateBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(centerX + 160, centerY, { steps: 10 });
  const rotateResponse = cardPatch();
  await page.mouse.up();
  const rotated = (await (await rotateResponse).json()).card;
  expect(rotated.rot).toBeGreaterThan(70);
  expect(rotated.rot).toBeLessThan(110);

  const deleteResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await page.keyboard.press("Delete");
  await deleteResponse;
  await expect(sticky).toBeHidden();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
});

test("pans and zooms the board, remembers the camera per board, and hides and shows the sidebar", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  const resetZoom = page.getByRole("button", { name: "Reset zoom" });
  await expect(resetZoom).toHaveText("100%");

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Sticky note" })
    .click();
  const sticky = page.getByRole("article", { name: /Sticky note card: New sticky/ });
  await expect(sticky).toBeVisible();

  const cameraPatch = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname.endsWith("/camera") &&
        response.ok(),
    );

  const zoomResponse = cameraPatch();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await zoomResponse;
  await expect(resetZoom).toHaveText("125%");

  await page.mouse.move(600, 200);
  const wheelResponse = cameraPatch();
  await page.mouse.wheel(0, -120);
  await wheelResponse;
  const zoomedText = ((await resetZoom.textContent()) ?? "").trim();
  expect(zoomedText).not.toBe("125%");
  expect(zoomedText.endsWith("%")).toBe(true);

  const beforePan = await sticky.boundingBox();
  if (!beforePan) throw new Error("Expected sticky bounds before pan");
  await page.mouse.move(950, 180);
  await page.mouse.down();
  await page.mouse.move(1010, 220, { steps: 5 });
  const panResponse = cameraPatch();
  await page.mouse.up();
  await panResponse;
  const afterPan = await sticky.boundingBox();
  if (!afterPan) throw new Error("Expected sticky bounds after pan");
  expect(Math.abs(afterPan.x - beforePan.x - 60)).toBeLessThan(3);
  expect(Math.abs(afterPan.y - beforePan.y - 40)).toBeLessThan(3);

  const spaces = page.getByRole("navigation", { name: "Spaces" });
  await spaces.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox", exact: true })).toBeVisible();
  await expect(resetZoom).toHaveText("100%");
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  await spaces.getByRole("button", { name: /^Map/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();
  await expect(resetZoom).toHaveText(zoomedText);
  await expect(sticky).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();
  await expect(resetZoom).toHaveText(zoomedText);
  await expect(sticky).toBeVisible();
  const afterReload = await sticky.boundingBox();
  if (!afterReload) throw new Error("Expected sticky bounds after reload");
  expect(Math.abs(afterReload.x - afterPan.x)).toBeLessThan(3);
  expect(Math.abs(afterReload.y - afterPan.y)).toBeLessThan(3);

  await expect(spaces).toBeVisible();
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await expect(spaces).toBeHidden();
  await expect(page.getByRole("button", { name: "Show sidebar" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Insert card" })).toBeVisible();
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await expect(spaces).toBeVisible();
  await expect(page.getByRole("button", { name: "Hide sidebar" })).toBeVisible();
});

test("inserts every text card kind from the menu and renders each board form", async ({ page }) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());

  const kinds = [
    ["Sticky note", /^Sticky note card: New sticky/],
    ["Note", /^Note card: New note/],
    ["Question", /^Question card: Open question/],
    ["Decision", /^Decision card: Decision/],
    ["Source", /^Source card: Source reference/],
    ["Link", /^Link card: https:\/\/example\.com/],
    ["Heading", /^Heading card: Heading/],
    ["Code", /^Code card: const answer = 42;/],
    ["Table", /^Table card: Item/],
    ["Device", /^Device card: Device screen/],
  ] as const;
  for (const [label, cardName] of kinds) {
    await page.getByRole("button", { name: "Insert card" }).click();
    await page
      .getByRole("menu", { name: "Insert card" })
      .getByRole("menuitem", { name: label, exact: true })
      .click();
    await expect(page.getByRole("article", { name: cardName })).toBeVisible();
  }

  await expect(page.getByText("const answer = 42;")).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Heading", exact: true })).toBeVisible();
  const table = page.getByRole("table", { name: "Table card content" });
  await expect(table).toBeVisible();
  await expect(table.getByRole("cell", { name: "Plan", exact: true })).toBeVisible();
  await expect(page.getByText("https://example.com")).toBeVisible();
});

test("renders device-frame cards as dark device frames and switches frame variants in the inspector", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Device", exact: true })
    .click();
  const card = page.getByRole("article", { name: /^Device card: Device screen/ });
  await expect(card).toBeVisible();
  const frame = card.locator(".deviceFrame");
  await expect(frame).toHaveAttribute("data-device-frame", "phone");
  await expect(frame.locator(".deviceBezel")).toBeVisible();

  await card.dblclick();
  const editor = page.getByRole("textbox", { name: "Edit device text" });
  await expect(editor).toBeVisible();
  await editor.fill("Checkout screen");
  const saveText = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await editor.press("Enter");
  await saveText;
  const editedCard = page.getByRole("article", { name: /^Device card: Checkout screen/ });
  await expect(editedCard).toBeVisible();
  const editedFrame = editedCard.locator(".deviceFrame");

  const inspector = page.getByLabel("Card inspector");
  await expect(inspector).toBeVisible();
  const frameSelect = inspector.getByLabel("Device frame");
  const saveFrame = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await frameSelect.selectOption("tablet");
  await saveFrame;
  await expect(editedFrame).toHaveAttribute("data-device-frame", "tablet");
  await expect(page.getByText("Checkout screen", { exact: true })).toBeVisible();

  await page.reload();
  const reloaded = page.getByRole("article", { name: /^Device card: Checkout screen/ });
  await expect(reloaded).toBeVisible();
  await expect(reloaded.locator(".deviceFrame")).toHaveAttribute("data-device-frame", "tablet");
});
