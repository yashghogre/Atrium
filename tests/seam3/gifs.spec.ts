import { expect, test } from "@playwright/test";
import {
  MOCK_PROVIDER_KEY,
  type MockGifProvider,
  startMockGifProvider,
} from "../helpers/gifProvider";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;
let provider: MockGifProvider & { requestLog: string[] };

test.beforeEach(async () => {
  ws = new TestWorkspace();
  provider = await startMockGifProvider();
});

test.afterEach(async () => {
  await ws.dispose();
  await provider.close();
});

test("settings key entry and pack opt-in feed the GIF picker; pack and online picks add cached GIF cards and failures show clearly", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha", {
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url },
  });
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "GIF", exact: true })
    .click();
  const beforeOptIn = page.getByRole("dialog", { name: "GIF picker" });
  await expect(beforeOptIn).toBeVisible();
  await expect(
    beforeOptIn.getByText(
      "The local GIF pack is off. Turn it on in Settings to add stickers and GIFs here.",
    ),
  ).toBeVisible();
  await expect(
    beforeOptIn.getByRole("button", { name: "Add Pixel Heart from the local pack" }),
  ).toHaveCount(0);
  await expect(
    beforeOptIn.getByText("Add a Giphy API key in Settings to search online GIFs."),
  ).toBeVisible();
  await beforeOptIn.getByRole("button", { name: "Close GIF picker" }).click();
  await expect(beforeOptIn).toBeHidden();

  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  const packToggle = settings.getByRole("checkbox", { name: "Enable local GIF pack" });
  await expect(packToggle).not.toBeChecked();
  await expect(settings.getByText("Not configured", { exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Save key" }).click();
  await expect(settings.getByRole("alert")).toContainText("Enter a Giphy API key first.");

  const keyInput = settings.getByLabel("Giphy API key");
  await expect(keyInput).toHaveAttribute("type", "password");
  await keyInput.fill(MOCK_PROVIDER_KEY);
  await settings.getByRole("button", { name: "Save key" }).click();
  await expect(settings.getByText("Configured", { exact: true })).toBeVisible();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await expect(keyInput).toHaveValue("");
  await expect(settings.getByRole("status")).toContainText("Key saved locally");
  await expect(settings).not.toContainText(MOCK_PROVIDER_KEY);

  await packToggle.click();
  await expect(packToggle).toBeChecked();
  await expect(settings.getByRole("status")).toContainText("Local GIF pack turned on");
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toBeHidden();

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "GIF", exact: true })
    .click();
  const packPicker = page.getByRole("dialog", { name: "GIF picker" });
  await expect(packPicker).toBeVisible();
  const heartButton = packPicker.getByRole("button", {
    name: "Add Pixel Heart from the local pack",
  });
  await expect(heartButton).toBeVisible();
  await expect(heartButton.locator("img")).toHaveAttribute("src", /^blob:/);
  await heartButton.click();
  await expect(packPicker).toBeHidden();

  const packCard = page.getByRole("article", { name: /^Sticker card: heart\.gif/ });
  await expect(packCard).toBeVisible();
  await expect(packCard.locator("img")).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(async () =>
      packCard.locator("img").evaluate((element: HTMLImageElement) => element.naturalWidth),
    )
    .toBe(40);

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "GIF", exact: true })
    .click();
  const onlinePicker = page.getByRole("dialog", { name: "GIF picker" });
  await onlinePicker.getByLabel("Search GIFs").fill("cats");
  await onlinePicker.getByRole("button", { name: "Search", exact: true }).click();
  const catOne = onlinePicker.getByRole("button", { name: "Add GIF: Cat One" });
  await expect(catOne).toBeVisible();
  await expect(onlinePicker.getByRole("button", { name: "Add GIF: Cat Two" })).toBeVisible();
  expect(provider.downloadHits["cat-1.gif"] ?? 0).toBe(0);
  await catOne.click();
  await expect(onlinePicker).toBeHidden();

  const onlineCard = page.getByRole("article", { name: /^GIF card: cat-1\.gif/ });
  await expect(onlineCard).toBeVisible();
  await expect(onlineCard.locator("img")).toHaveAttribute("src", /^blob:/);
  expect(provider.downloadHits["cat-1.gif"]).toBe(1);

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "GIF", exact: true })
    .click();
  const failingPicker = page.getByRole("dialog", { name: "GIF picker" });
  await failingPicker.getByLabel("Search GIFs").fill("broken");
  await failingPicker.getByRole("button", { name: "Search", exact: true }).click();
  await expect(failingPicker.getByRole("alert")).toContainText("Giphy search failed with HTTP 500");
  await failingPicker.getByRole("button", { name: "Close GIF picker" }).click();
  await expect(failingPicker).toBeHidden();

  await page.reload();
  await expect(page.getByRole("article", { name: /^Sticker card: heart\.gif/ })).toBeVisible();
  const persistedOnline = page.getByRole("article", { name: /^GIF card: cat-1\.gif/ });
  await expect(persistedOnline).toBeVisible();
  await expect(persistedOnline.locator("img")).toHaveAttribute("src", /^blob:/);

  await page.getByRole("button", { name: "Settings" }).click();
  const reopenedSettings = page.getByRole("dialog", { name: "Settings" });
  await expect(reopenedSettings.getByText("Configured", { exact: true })).toBeVisible();
  await expect(
    reopenedSettings.getByRole("checkbox", { name: "Enable local GIF pack" }),
  ).toBeChecked();
  await reopenedSettings.getByRole("button", { name: "Clear key" }).click();
  await expect(reopenedSettings.getByText("Not configured", { exact: true })).toBeVisible();
  await expect(reopenedSettings.getByRole("status")).toContainText("Key cleared");
  await reopenedSettings.getByRole("button", { name: "Close settings" }).click();
  await expect(reopenedSettings).toBeHidden();
});
