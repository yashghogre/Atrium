import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TestWorkspace } from "../helpers/workspace";

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";
const GIF_B64 = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const PDF_BYTES = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n";
const MP4_BYTES = [
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
  0x69, 0x73, 0x6f, 0x6d,
];

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

test("adds image, GIF, video and PDF cards from the file picker, drop and paste, previews them, and keeps them across reload", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const fixtures = path.join(ws.root, "fixtures");
  mkdirSync(fixtures, { recursive: true });
  const pngPath = path.join(fixtures, "shot.png");
  const pdfPath = path.join(fixtures, "readme.pdf");
  writeFileSync(pngPath, Buffer.from(PNG_B64, "base64"));
  writeFileSync(pdfPath, PDF_BYTES);

  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  await page.getByRole("button", { name: "Insert card" }).click();
  const menu = page.getByRole("menu", { name: "Insert card" });
  await expect(menu.getByRole("menuitem", { name: "Upload media", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByLabel("Upload media files").setInputFiles([pngPath, pdfPath]);

  const imageCard = page.getByRole("article", { name: /^Image card: shot\.png/ });
  await expect(imageCard).toBeVisible();
  const image = imageCard.locator("img");
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(async () => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBe(2);

  const pdfCard = page.getByRole("article", { name: /^PDF\/file card: readme\.pdf/ });
  await expect(pdfCard).toBeVisible();
  await expect(pdfCard.getByText("readme.pdf", { exact: true })).toBeVisible();
  const openLink = pdfCard.getByRole("link", { name: "Open" });
  await expect(openLink).toBeVisible();
  await expect(openLink).toHaveAttribute("href", /^blob:/);
  await expect(pdfCard.getByTitle("Preview of readme.pdf")).toBeVisible();

  await imageCard.evaluate((element, bytes) => {
    const binary = atob(bytes);
    const data = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      data[index] = binary.charCodeAt(index);
    }
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], "clip.mp4", { type: "video/mp4" }));
    const rect = element.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
      clientX: rect.left + 40,
      clientY: rect.top + 40,
    };
    element.dispatchEvent(new DragEvent("dragover", init));
    element.dispatchEvent(new DragEvent("drop", init));
  }, Buffer.from(MP4_BYTES).toString("base64"));

  const videoCard = page.getByRole("article", { name: /^Video card: clip\.mp4/ });
  await expect(videoCard).toBeVisible();
  const video = videoCard.locator("video");
  await expect(video).toBeVisible();
  await expect(video).toHaveJSProperty("controls", true);
  await expect(video).toHaveAttribute("src", /^blob:/);

  await page.evaluate((gifBase64) => {
    const binary = atob(gifBase64);
    const data = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      data[index] = binary.charCodeAt(index);
    }
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], "anim.gif", { type: "image/gif" }));
    window.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
    );
  }, GIF_B64);

  const gifCard = page.getByRole("article", { name: /^GIF card: anim\.gif/ });
  await expect(gifCard).toBeVisible();
  await expect(gifCard.locator("img")).toHaveAttribute("src", /^blob:/);

  await page.reload();
  await expect(imageCard).toBeVisible();
  await expect(imageCard.locator("img")).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(async () =>
      imageCard.locator("img").evaluate((element: HTMLImageElement) => element.naturalWidth),
    )
    .toBe(2);
  await expect(pdfCard).toBeVisible();
  await expect(pdfCard.getByRole("link", { name: "Open" })).toHaveAttribute("href", /^blob:/);
  await expect(pdfCard.getByTitle("Preview of readme.pdf")).toBeVisible();
  await expect(videoCard).toBeVisible();
  await expect(videoCard.locator("video")).toHaveJSProperty("controls", true);
  await expect(gifCard).toBeVisible();
  await expect(gifCard.locator("img")).toHaveAttribute("src", /^blob:/);
});
