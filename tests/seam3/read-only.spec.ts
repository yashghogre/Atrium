import { expect, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

test("the read-only switch shows state, persists across reload, blocks edits clearly and restores editing when off", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  await page.getByRole("button", { name: "Settings" }).click();
  let settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  const toggle = settings.getByRole("checkbox", { name: "Read-only Garden" });
  await expect(toggle).not.toBeChecked();
  await expect(settings.getByText(/every edit is blocked with a forbidden error/i)).toBeVisible();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(settings.getByRole("status")).toContainText("read-only");
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toBeHidden();

  await page.reload();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("checkbox", { name: "Read-only Garden" })).toBeChecked();
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toBeHidden();

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Sticky note", exact: true })
    .click();
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("read-only");
  await expect(alert).toContainText("forbidden");
  await expect(page.getByRole("article", { name: /Sticky note card:/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Settings" }).click();
  settings = page.getByRole("dialog", { name: "Settings" });
  const toggleOff = settings.getByRole("checkbox", { name: "Read-only Garden" });
  await expect(toggleOff).toBeChecked();
  await toggleOff.click();
  await expect(toggleOff).not.toBeChecked();
  await expect(settings.getByRole("status")).toContainText("editable again");
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toBeHidden();

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Sticky note", exact: true })
    .click();
  const card = page.getByRole("article", { name: /Sticky note card:/ });
  await expect(card).toBeVisible();
  await card.dblclick();
  const editor = page.getByRole("textbox", { name: "Edit sticky note text" });
  await expect(editor).toBeVisible();
  await editor.fill("Editable again note");
  await editor.press("Enter");
  await expect(
    page.getByRole("article", { name: /Sticky note card: Editable again note/ }),
  ).toBeVisible();
});
