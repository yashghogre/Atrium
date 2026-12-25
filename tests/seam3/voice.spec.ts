import { expect, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

test.describe("voice note recording", () => {
  test.use({ permissions: ["microphone"] });

  test("records, stops, saves and plays back a voice note that survives reload", async ({
    page,
  }) => {
    ws.initGarden("alpha");
    const open = await ws.open("alpha");
    await page.goto(open.url.toString());

    await page.getByRole("button", { name: "Insert card" }).click();
    await page
      .getByRole("menu", { name: "Insert card" })
      .getByRole("menuitem", { name: "Voice note", exact: true })
      .click();

    const recorder = page.getByRole("dialog", { name: "Voice note recorder" });
    await expect(recorder).toBeVisible();
    await recorder.getByRole("button", { name: "Record", exact: true }).click();
    await expect(recorder.getByRole("status")).toContainText("Recording");
    await page.waitForTimeout(700);

    await recorder.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(recorder.getByRole("button", { name: "Save voice note" })).toBeVisible();
    const preview = recorder.getByLabel("Recording preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveJSProperty("controls", true);

    await recorder.getByRole("button", { name: "Save voice note" }).click();
    await expect(recorder).toBeHidden();

    const voiceCard = page.getByRole("article", { name: /^Voice note card/ });
    await expect(voiceCard).toBeVisible();
    const audio = voiceCard.locator("audio");
    await expect(audio).toBeVisible();
    await expect(audio).toHaveJSProperty("controls", true);
    await expect(audio).toHaveAttribute("src", /^blob:/);
    await expect
      .poll(async () => audio.evaluate((element: HTMLAudioElement) => element.readyState))
      .toBeGreaterThanOrEqual(1);

    await page.reload();
    const reloadedCard = page.getByRole("article", { name: /^Voice note card/ });
    await expect(reloadedCard).toBeVisible();
    const reloadedAudio = reloadedCard.locator("audio");
    await expect(reloadedAudio).toBeVisible();
    await expect(reloadedAudio).toHaveJSProperty("controls", true);
    await expect(reloadedAudio).toHaveAttribute("src", /^blob:/);
    await expect
      .poll(async () => reloadedAudio.evaluate((element: HTMLAudioElement) => element.readyState))
      .toBeGreaterThanOrEqual(1);
  });
});

test.describe("voice note microphone denied", () => {
  test.use({ permissions: [] });

  test("shows a clear error message when microphone access is denied", async ({ page }) => {
    // Chromium's fake device auto-grants; force the permission-denied rejection the UI must handle.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: () =>
            Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
        },
      });
    });
    ws.initGarden("alpha");
    const open = await ws.open("alpha");
    await page.goto(open.url.toString());

    await page.getByRole("button", { name: "Insert card" }).click();
    await page
      .getByRole("menu", { name: "Insert card" })
      .getByRole("menuitem", { name: "Voice note", exact: true })
      .click();

    const recorder = page.getByRole("dialog", { name: "Voice note recorder" });
    await expect(recorder).toBeVisible();
    await recorder.getByRole("button", { name: "Record", exact: true }).click();

    const alert = recorder.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("Microphone access was denied");
    await expect(page.getByRole("article", { name: /^Voice note card/ })).toHaveCount(0);
  });
});
