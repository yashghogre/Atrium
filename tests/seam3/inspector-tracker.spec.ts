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

test("selecting a card opens the slide-in inspector and edits persist across reload", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Sticky note", exact: true })
    .click();
  const sticky = page.getByRole("article", { name: /Sticky note card: New sticky/ });
  await expect(sticky).toBeVisible();
  const inspector = page.getByRole("complementary", { name: "Card inspector" });

  await page.mouse.click(700, 650);
  await expect(inspector).toBeHidden();
  await sticky.click();
  await expect(inspector).toBeVisible();
  const box = await inspector.boundingBox();
  if (!box) throw new Error("Expected inspector bounds");
  expect(box.width).toBeLessThan(400);
  expect(box.x).toBeGreaterThan(700);
  await expect(sticky).toBeVisible();

  await expect(inspector.getByLabel("Status")).toHaveValue("");
  await expect(inspector.getByLabel("Tags")).toHaveValue("");
  await expect(inspector.getByLabel("Source path or document")).toHaveValue("");
  await expect(inspector.getByLabel("Verified commit")).toHaveValue("");
  await expect(inspector.getByLabel("Frame")).toBeVisible();
  await expect(inspector.getByLabel("Width")).toBeVisible();
  await expect(inspector.getByLabel("Height")).toBeVisible();
  await expect(inspector.getByLabel("Rotation")).toBeVisible();
  await expect(inspector.getByLabel("Accent")).toHaveValue("default");

  let saved = cardPatch(page);
  await inspector.getByLabel("Status").selectOption("in progress");
  await saved;

  saved = cardPatch(page);
  await inspector.getByLabel("Tags").fill("ui, polish");
  await inspector.getByLabel("Tags").press("Enter");
  await saved;

  saved = cardPatch(page);
  await inspector.getByLabel("Source path or document").fill("src/app.ts");
  await inspector.getByLabel("Source path or document").press("Enter");
  await saved;

  saved = cardPatch(page);
  await inspector.getByLabel("Verified commit").fill("abc1234");
  await inspector.getByLabel("Verified commit").press("Enter");
  await saved;

  saved = cardPatch(page);
  await inspector.getByLabel("Accent").selectOption("blue");
  await saved;

  saved = cardPatch(page);
  await inspector.getByLabel("Width").fill("300");
  await inspector.getByLabel("Width").press("Enter");
  await saved;

  saved = cardPatch(page);
  await inspector.getByLabel("Rotation").fill("5");
  await inspector.getByLabel("Rotation").press("Enter");
  await saved;

  await expect(sticky).toHaveAttribute("data-accent", "blue");
  expect(await sticky.evaluate((element) => getComputedStyle(element).borderTopColor)).toBe(
    "rgb(127, 184, 255)",
  );

  await page.reload();
  await expect(sticky).toBeVisible();
  await expect(sticky).toContainText("In progress");
  await expect(sticky).toContainText("#ui");
  await expect(sticky).toContainText("#polish");
  await expect(sticky).toContainText("src/app.ts @ abc1234");
  expect(await sticky.evaluate((element) => getComputedStyle(element).borderTopColor)).toBe(
    "rgb(127, 184, 255)",
  );

  await sticky.click();
  await expect(inspector).toBeVisible();
  await expect(inspector.getByLabel("Status")).toHaveValue("in progress");
  await expect(inspector.getByLabel("Tags")).toHaveValue("ui, polish");
  await expect(inspector.getByLabel("Source path or document")).toHaveValue("src/app.ts");
  await expect(inspector.getByLabel("Verified commit")).toHaveValue("abc1234");
  await expect(inspector.getByLabel("Width")).toHaveValue("300");
  await expect(inspector.getByLabel("Rotation")).toHaveValue("5");
  await expect(inspector.getByLabel("Accent")).toHaveValue("blue");

  const deleteResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await inspector.getByRole("button", { name: "Delete selected card" }).click();
  await deleteResponse;
  await expect(sticky).toBeHidden();
  await expect(inspector).toBeHidden();
});

test("creates a tracker board with status columns and updates derived counts live", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());

  const work = page
    .getByRole("navigation", { name: "Spaces" })
    .getByRole("region", { name: "Work" });
  await work.getByRole("button", { name: "New board in Work" }).click();
  const menu = page.getByRole("menu", { name: "New board templates for Work" });
  const trackerItem = menu.getByRole("menuitem", { name: /^Tracker\b/ });
  await expect(trackerItem).toBeVisible();
  await trackerItem.click();
  await expect(page.getByRole("heading", { level: 1, name: "Untitled tracker" })).toBeVisible();

  for (const title of ["Todo", "In progress", "Blocked", "Done"]) {
    await expect(page.getByRole("region", { name: `${title} frame` })).toBeVisible();
  }
  const summary = page.getByRole("region", { name: "Status counts" });
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("Todo 2");
  await expect(summary).toContainText("In progress 1");
  await expect(summary).toContainText("Blocked 1");
  await expect(summary).toContainText("Done 1");
  await expect(page.getByRole("region", { name: "Todo frame" })).toContainText("2");
  await expect(page.getByRole("region", { name: "Done frame" })).toContainText("1");

  const todoCard = page.getByRole("article", { name: /Note card: Break the goal into tasks\./ });
  await expect(todoCard).toBeVisible();
  await todoCard.click();
  const inspector = page.getByRole("complementary", { name: "Card inspector" });
  await expect(inspector).toBeVisible();
  const frameSelect = inspector.getByLabel("Frame");
  await expect(frameSelect.locator("option:checked")).toHaveText("Todo");

  const saved = cardPatch(page);
  await inspector.getByLabel("Status").selectOption("done");
  await saved;
  await expect(summary).toContainText("Todo 1");
  await expect(summary).toContainText("Done 2");
  await expect(page.getByRole("region", { name: "Todo frame" })).toContainText("1");
  await expect(page.getByRole("region", { name: "Done frame" })).toContainText("2");

  await page.reload();
  const spaces = page.getByRole("navigation", { name: "Spaces" });
  await spaces.getByRole("button", { name: /Untitled tracker/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Untitled tracker" })).toBeVisible();
  const summaryAfter = page.getByRole("region", { name: "Status counts" });
  await expect(summaryAfter).toContainText("Todo 1");
  await expect(summaryAfter).toContainText("Done 2");
});
