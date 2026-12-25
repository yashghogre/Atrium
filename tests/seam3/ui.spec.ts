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
