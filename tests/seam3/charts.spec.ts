import { expect, type Page, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

function cardPatch(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
}

async function insertChart(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Chart", exact: true })
    .click();
}

test("inserts a chart card, renders SVG, edits type, columns and rows in the inspector, shows validation for invalid data and persists valid edits across reload", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  let cardPatches = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH" && new URL(request.url()).pathname.startsWith("/api/cards/")) {
      cardPatches += 1;
    }
  });

  await page.getByRole("button", { name: "Insert card" }).click();
  const menu = page.getByRole("menu", { name: "Insert card" });
  await expect(menu.getByRole("menuitem", { name: "Chart", exact: true })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Chart", exact: true }).click();

  const chartCard = page.getByRole("article", { name: /^Chart card: (bar|line|pie) chart$/ });
  const inspector = page.getByRole("complementary", { name: "Card inspector" });
  await expect(chartCard).toBeVisible();
  await expect(inspector).toBeVisible();

  const svg = chartCard.locator("svg");
  await expect(svg).toBeVisible();
  await expect(svg).toHaveAttribute("role", "img");
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Bar chart of Count by Stage: Plan 4, Build 7, Review 3",
  );
  for (const text of ["Plan", "4", "Build", "7", "Review", "3"]) {
    await expect(svg).toContainText(text);
  }

  await expect(inspector.getByLabel("Chart type")).toHaveValue("bar");
  await expect(inspector.getByLabel("Label column")).toHaveValue("Stage");
  await expect(inspector.getByLabel("Value column")).toHaveValue("Count");
  await expect(inspector.getByLabel("Label for row 1")).toHaveValue("Plan");
  await expect(inspector.getByLabel("Value for row 1")).toHaveValue("4");
  await expect(inspector.getByLabel("Label for row 2")).toHaveValue("Build");
  await expect(inspector.getByLabel("Value for row 2")).toHaveValue("7");
  await expect(inspector.getByLabel("Label for row 3")).toHaveValue("Review");
  await expect(inspector.getByLabel("Value for row 3")).toHaveValue("3");

  let saved = cardPatch(page);
  await inspector.getByLabel("Chart type").selectOption("line");
  await saved;
  await expect(page.getByRole("article", { name: "Chart card: line chart" })).toBeVisible();
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Line chart of Count by Stage: Plan 4, Build 7, Review 3",
  );
  await expect(svg.locator("polyline")).toBeVisible();

  saved = cardPatch(page);
  await inspector.getByLabel("Label column").fill("Phase");
  await inspector.getByLabel("Label column").press("Enter");
  await saved;
  saved = cardPatch(page);
  await inspector.getByLabel("Value column").fill("Hours");
  await saved;
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Line chart of Hours by Phase: Plan 4, Build 7, Review 3",
  );
  await expect(inspector.getByRole("columnheader", { name: "Phase" })).toBeVisible();
  await expect(inspector.getByRole("columnheader", { name: "Hours" })).toBeVisible();

  saved = cardPatch(page);
  await inspector.getByLabel("Label for row 1").fill("Design");
  await inspector.getByLabel("Label for row 1").press("Enter");
  await saved;
  saved = cardPatch(page);
  await inspector.getByLabel("Value for row 1").fill("2.5");
  await inspector.getByLabel("Value for row 1").press("Enter");
  await saved;
  saved = cardPatch(page);
  await inspector.getByLabel("Label for row 2").fill("Implement");
  await inspector.getByLabel("Label for row 2").press("Enter");
  await saved;
  saved = cardPatch(page);
  await inspector.getByLabel("Value for row 2").fill("6");
  await inspector.getByLabel("Value for row 2").press("Enter");
  await saved;
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Line chart of Hours by Phase: Design 2.5, Implement 6, Review 3",
  );

  // Add a row, edit it, then remove it.
  saved = cardPatch(page);
  await inspector.getByRole("button", { name: "Add row" }).click();
  await saved;
  await expect(inspector.getByLabel("Label for row 4")).toHaveValue("New row");
  await expect(inspector.getByLabel("Value for row 4")).toHaveValue("1");
  await expect(svg).toContainText("New row");
  saved = cardPatch(page);
  await inspector.getByLabel("Label for row 4").fill("Verify");
  await inspector.getByLabel("Label for row 4").press("Enter");
  await saved;
  saved = cardPatch(page);
  await inspector.getByLabel("Value for row 4").fill("3");
  await inspector.getByLabel("Value for row 4").press("Enter");
  await saved;
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Line chart of Hours by Phase: Design 2.5, Implement 6, Review 3, Verify 3",
  );
  saved = cardPatch(page);
  await inspector.getByRole("button", { name: "Remove row 4" }).click();
  await saved;
  await expect(inspector.getByLabel("Label for row 4")).toHaveCount(0);
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Line chart of Hours by Phase: Design 2.5, Implement 6, Review 3",
  );

  // Invalid numeric input shows validation and is not saved; fixing it saves once.
  const patchesBeforeInvalid = cardPatches;
  await inspector.getByLabel("Value for row 1").fill("not a number");
  await inspector.getByLabel("Value for row 1").press("Enter");
  await expect(inspector.getByRole("alert")).toBeVisible();
  await expect(inspector.getByRole("alert")).toContainText("Row 1 needs a numeric value.");
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Line chart of Hours by Phase: Design 2.5, Implement 6, Review 3",
  );
  saved = cardPatch(page);
  await inspector.getByLabel("Value for row 1").fill("2.75");
  await inspector.getByLabel("Value for row 1").press("Enter");
  await saved;
  await expect(inspector.getByRole("alert")).toHaveCount(0);
  expect(cardPatches).toBe(patchesBeforeInvalid + 1);
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Line chart of Hours by Phase: Design 2.75, Implement 6, Review 3",
  );

  // Switch to pie, then reject a negative pie value.
  saved = cardPatch(page);
  await inspector.getByLabel("Chart type").selectOption("pie");
  await saved;
  await expect(page.getByRole("article", { name: "Chart card: pie chart" })).toBeVisible();
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Pie chart of Hours by Phase: Design 2.75, Implement 6, Review 3",
  );
  await expect(svg.locator("path").first()).toBeVisible();
  await inspector.getByLabel("Value for row 2").fill("-3");
  await inspector.getByLabel("Value for row 2").press("Enter");
  await expect(inspector.getByRole("alert")).toBeVisible();
  await expect(inspector.getByRole("alert")).toContainText(
    "Pie chart values must be zero or greater",
  );
  await expect(svg).toHaveAttribute(
    "aria-label",
    "Pie chart of Hours by Phase: Design 2.75, Implement 6, Review 3",
  );

  // Reload keeps the last valid saved chart, not the rejected negative value.
  await page.reload();
  const reloaded = page.getByRole("article", { name: "Chart card: pie chart" });
  await expect(reloaded).toBeVisible();
  const reloadedSvg = reloaded.locator("svg");
  await expect(reloadedSvg).toHaveAttribute(
    "aria-label",
    "Pie chart of Hours by Phase: Design 2.75, Implement 6, Review 3",
  );
  await expect(reloadedSvg).toContainText("Design");
  await expect(reloadedSvg).toContainText("2.75");
  await expect(reloadedSvg).toContainText("Implement");
  await expect(reloadedSvg).toContainText("6");
  await expect(reloadedSvg).toContainText("Review");
  await expect(reloadedSvg).toContainText("3");

  await reloaded.click();
  await expect(inspector).toBeVisible();
  await expect(inspector.getByLabel("Chart type")).toHaveValue("pie");
  await expect(inspector.getByLabel("Label column")).toHaveValue("Phase");
  await expect(inspector.getByLabel("Value column")).toHaveValue("Hours");
  await expect(inspector.getByLabel("Label for row 1")).toHaveValue("Design");
  await expect(inspector.getByLabel("Value for row 1")).toHaveValue("2.75");
  await expect(inspector.getByLabel("Label for row 2")).toHaveValue("Implement");
  await expect(inspector.getByLabel("Value for row 2")).toHaveValue("6");
  await expect(inspector.getByLabel("Label for row 3")).toHaveValue("Review");
  await expect(inspector.getByLabel("Value for row 3")).toHaveValue("3");
  await expect(inspector.getByRole("alert")).toHaveCount(0);
});

test("chart cards select, drag, resize, rotate and delete with the card handles and persist position", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());

  const createResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/cards") &&
      response.ok(),
  );
  await insertChart(page);
  const initial = (await (await createResponse).json()).cards[0] as {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
  };
  const chartCard = page.getByRole("article", { name: "Chart card: bar chart" });
  await expect(chartCard).toBeVisible();
  await expect(page.getByRole("button", { name: "Rotate card" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resize card" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete card" })).toBeVisible();

  const box = await chartCard.boundingBox();
  if (!box) throw new Error("Expected chart card bounds");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2 - 30, { steps: 5 });
  const dragResponse = cardPatch(page);
  await page.mouse.up();
  const dragged = (await (await dragResponse).json()).card;
  expect(dragged.x).toBe(initial.x - 80);
  expect(dragged.y).toBe(initial.y - 30);
  const afterDrag = await chartCard.boundingBox();
  if (!afterDrag) throw new Error("Expected dragged chart bounds");
  expect(Math.abs(afterDrag.x - (box.x - 80))).toBeLessThan(3);
  expect(Math.abs(afterDrag.y - (box.y - 30))).toBeLessThan(3);
  await expect(chartCard.locator("svg")).toBeVisible();

  const resizeHandle = page.getByRole("button", { name: "Resize card" });
  const resizeBox = await resizeHandle.boundingBox();
  if (!resizeBox) throw new Error("Expected resize handle bounds");
  await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    resizeBox.x + resizeBox.width / 2 + 40,
    resizeBox.y + resizeBox.height / 2 + 20,
    { steps: 5 },
  );
  const resizeResponse = cardPatch(page);
  await page.mouse.up();
  const resized = (await (await resizeResponse).json()).card;
  expect(resized.w).toBe(initial.w + 40);
  expect(resized.h).toBe(initial.h + 20);
  const afterResize = await chartCard.boundingBox();
  if (!afterResize) throw new Error("Expected resized chart bounds");

  const rotateHandle = page.getByRole("button", { name: "Rotate card" });
  const rotateBox = await rotateHandle.boundingBox();
  if (!rotateBox) throw new Error("Expected rotate handle bounds");
  const centerX = afterResize.x + afterResize.width / 2;
  const centerY = afterResize.y + afterResize.height / 2;
  await page.mouse.move(rotateBox.x + rotateBox.width / 2, rotateBox.y + rotateBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(centerX + 160, centerY, { steps: 10 });
  const rotateResponse = cardPatch(page);
  await page.mouse.up();
  const rotated = (await (await rotateResponse).json()).card;
  expect(rotated.rot).toBeGreaterThan(70);
  expect(rotated.rot).toBeLessThan(110);

  await page.reload();
  const reloaded = page.getByRole("article", { name: "Chart card: bar chart" });
  await expect(reloaded).toBeVisible();
  await expect(reloaded.locator("svg")).toBeVisible();
  await reloaded.click();
  const inspector = page.getByRole("complementary", { name: "Card inspector" });
  await expect(inspector.getByLabel("Width")).toHaveValue(String(resized.w));
  await expect(inspector.getByLabel("Height")).toHaveValue(String(resized.h));
  await expect(inspector.getByLabel("Rotation")).toHaveValue(String(rotated.rot));

  const deleteResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await inspector.getByRole("button", { name: "Delete selected card" }).click();
  await deleteResponse;
  await expect(reloaded).toBeHidden();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
});

test("chart inspector sends its base revision and surfaces a stale save instead of overwriting an agent edit", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boards = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = boards.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const seeded = await ws.api<{
    cards: Array<{ id: string; rev: number }>;
  }>(open, `/api/boards/${map.id}/cards`, {
    method: "POST",
    body: {
      cards: [
        {
          kind: "chart",
          body: {
            chartType: "bar",
            columns: ["Stage", "Count"],
            rows: [{ label: "Plan", value: 4 }],
          },
          x: 120,
          y: 120,
          w: 360,
          h: 260,
        },
      ],
    },
  });
  const card = seeded.body.cards[0];
  if (!card) throw new Error("Expected seeded chart card");

  await page.goto(open.url.toString());
  const chartCard = page.getByRole("article", { name: /^Chart card: bar chart$/ });
  await expect(chartCard).toBeVisible();
  await chartCard.click();
  const inspector = page.getByRole("complementary", { name: "Card inspector" });
  await expect(inspector.getByLabel("Label column")).toHaveValue("Stage");

  // Another session updates the chart while the inspector stays open on the old revision.
  const agentData = {
    chartType: "bar",
    columns: ["Agent", "Total"],
    rows: [{ label: "Deploy", value: 9 }],
  };
  const agentWrite = await ws.api<{ card: { rev: number } }>(open, `/api/cards/${card.id}`, {
    method: "PATCH",
    headers: {
      "x-atrium-actor-kind": "agent",
      "x-atrium-actor": encodeURIComponent("Chart Agent"),
    },
    body: { patch: { body: agentData }, expected_rev: card.rev },
  });
  expect(agentWrite.status).toBe(200);
  expect(agentWrite.body.card.rev).toBe(card.rev + 1);

  const conflict = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${card.id}` &&
      response.status() === 409,
  );
  await inspector.getByLabel("Label column").fill("Person");
  await inspector.getByLabel("Label column").press("Enter");
  expect((await conflict).status()).toBe(409);

  const serverCard = await ws.api<{ card: { body: typeof agentData; rev: number } }>(
    open,
    `/api/cards/${card.id}`,
  );
  expect(serverCard.body.card).toMatchObject({ body: agentData, rev: card.rev + 1 });
  await expect(page.getByText(/Couldn't save the card/)).toBeVisible();
  await expect(inspector.getByLabel("Label column")).toHaveValue("Person");
});
