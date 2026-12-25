import { expect, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

interface BoardSeed {
  id: string;
  space: string;
  title: string;
}

interface SeedResult {
  open: Awaited<ReturnType<TestWorkspace["open"]>>;
  gardenId: string;
  mapId: string;
}

async function seedGarden(): Promise<SeedResult> {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const listed = await ws.api<{ boards: BoardSeed[] }>(open, `/api/gardens/${garden.id}/boards`);
  expect(listed.status).toBe(200);
  const map = listed.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return { open, gardenId: garden.id, mapId: map.id };
}

async function seedBoard(
  seed: SeedResult,
  input: { title: string; template?: string; type?: string; space?: string },
): Promise<string> {
  const created = await ws.api<{ board: BoardSeed }>(
    seed.open,
    `/api/gardens/${seed.gardenId}/boards`,
    { method: "POST", body: input },
  );
  expect(created.status).toBe(201);
  return created.body.board.id;
}

async function seedCard(
  seed: SeedResult,
  boardId: string,
  card: Record<string, unknown>,
): Promise<string> {
  const created = await ws.api<{ cards: Array<{ id: string }> }>(
    seed.open,
    `/api/boards/${boardId}/cards`,
    { method: "POST", body: { cards: [card] } },
  );
  expect(created.status).toBe(201);
  const id = created.body.cards[0]?.id;
  if (!id) throw new Error("Expected created card");
  return id;
}

test("⌘K and Ctrl+K open search, show results grouped by Board, and selecting Board and Card results works", async ({
  page,
}) => {
  const seed = await seedGarden();
  const launchBoardId = await seedBoard(seed, {
    template: "plan",
    space: "work",
    title: "Launchpad plan",
  });
  await seedCard(seed, launchBoardId, {
    kind: "note",
    body: { text: "Launchpad checklist for the release" },
    status: "in progress",
    tags: ["release"],
  });
  await seedCard(seed, seed.mapId, {
    kind: "note",
    body: { text: "Launchpad notes on the map" },
  });

  await page.goto(seed.open.url.toString());
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();

  const dialog = page.getByRole("dialog", { name: "Search this Garden" });
  const combo = page.getByRole("combobox", { name: "Search current Garden" });
  await expect(dialog).toBeHidden();

  await page.keyboard.press("Meta+k");
  await expect(dialog).toBeVisible();
  await expect(combo).toBeFocused();
  await expect(combo).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("listbox", { name: "Search results" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.keyboard.press("Control+k");
  await expect(dialog).toBeVisible();
  await expect(combo).toBeFocused();

  await combo.fill("Launchpad");
  const boardsGroup = dialog.getByRole("group", { name: "Boards" });
  await expect(boardsGroup).toBeVisible();
  const planGroup = dialog.getByRole("group", { name: "Cards on board Launchpad plan" });
  await expect(planGroup).toBeVisible();
  const mapGroup = dialog.getByRole("group", { name: "Cards on board Map" });
  await expect(mapGroup).toBeVisible();
  await expect(
    planGroup.getByRole("option", { name: /Launchpad checklist for the release/ }),
  ).toBeVisible();
  await expect(mapGroup.getByRole("option", { name: /Launchpad notes on the map/ })).toBeVisible();
  await expect(dialog.getByRole("option")).toHaveCount(3);

  await boardsGroup.getByRole("option", { name: /Launchpad plan/ }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("heading", { level: 1, name: "Launchpad plan", exact: true }),
  ).toBeVisible();
  const releaseCard = page.getByRole("article", {
    name: /Note card: Launchpad checklist for the release/,
  });
  await expect(releaseCard).toBeVisible();
  await expect(releaseCard).toContainText("In progress");
  await expect(releaseCard).toContainText("#release");

  // The visible Search button also opens the palette; Enter selects the active result.
  await page.getByRole("button", { name: "Search this Garden" }).click();
  await expect(dialog).toBeVisible();
  await combo.fill("Launchpad notes on the map");
  const mapHit = dialog.getByRole("option", { name: /Launchpad notes on the map/ });
  await expect(mapHit).toBeVisible();
  await expect(mapHit).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();
  const mapCard = page.getByRole("article", { name: /Note card: Launchpad notes on the map/ });
  await expect(mapCard).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Card inspector" })).toBeVisible();
});

test("selecting a Card result opens its Board, selects the Card, brings it into view and briefly highlights it", async ({
  page,
}) => {
  const seed = await seedGarden();
  const deepBoardId = await seedBoard(seed, {
    template: "brain",
    space: "brain",
    title: "Deep dive",
  });
  const farCardId = await seedCard(seed, deepBoardId, {
    kind: "note",
    body: { text: "zebracorn on the deep board" },
    x: 2600,
    y: 1800,
    status: "in progress",
    tags: ["far"],
  });
  await seedCard(seed, seed.mapId, {
    kind: "note",
    body: { text: "zebracorn on the map" },
    x: 40,
    y: 60,
  });

  await page.goto(seed.open.url.toString());
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();

  const dialog = page.getByRole("dialog", { name: "Search this Garden" });
  const combo = page.getByRole("combobox", { name: "Search current Garden" });
  await page.keyboard.press("Control+k");
  await expect(dialog).toBeVisible();
  await combo.fill("zebracorn");

  const deepGroup = dialog.getByRole("group", { name: "Cards on board Deep dive" });
  await expect(deepGroup).toBeVisible();
  await expect(dialog.getByRole("group", { name: "Cards on board Map" })).toBeVisible();
  await deepGroup.getByRole("option", { name: /zebracorn on the deep board/ }).click();

  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("heading", { level: 1, name: "Deep dive", exact: true }),
  ).toBeVisible();
  const card = page.getByRole("article", { name: /Note card: zebracorn on the deep board/ });
  await expect(card).toBeVisible();
  await expect(card).toBeInViewport();
  await expect(page.getByRole("complementary", { name: "Card inspector" })).toBeVisible();
  await expect(card).toHaveAttribute("data-card-id", farCardId);
  await expect(card).toHaveAttribute("data-search-hit", "true");
  await expect(card).not.toHaveAttribute("data-search-hit", "true", { timeout: 4000 });

  const box = await card.boundingBox();
  if (!box) throw new Error("Expected card bounds");
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Expected viewport size");
  expect(box.x).toBeGreaterThan(0);
  expect(box.y).toBeGreaterThan(0);
  expect(box.x + box.width).toBeLessThan(viewport.width);
  expect(box.y + box.height).toBeLessThan(viewport.height);
  expect(Math.abs(box.x + box.width / 2 - 618)).toBeLessThan(220);
  expect(Math.abs(box.y + box.height / 2 - 400)).toBeLessThan(120);
});

test("⌘K does not fire while typing in an in-place Card editor", async ({ page }) => {
  const seed = await seedGarden();
  await page.goto(seed.open.url.toString());
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Insert card" }).click();
  await page
    .getByRole("menu", { name: "Insert card" })
    .getByRole("menuitem", { name: "Sticky note", exact: true })
    .click();
  const sticky = page.getByRole("article", { name: /Sticky note card: New sticky/ });
  await expect(sticky).toBeVisible();
  await sticky.dblclick();
  const editor = page.getByRole("textbox", { name: "Edit sticky note text" });
  await expect(editor).toBeVisible();
  await editor.fill("Keep typing intact");

  const dialog = page.getByRole("dialog", { name: "Search this Garden" });
  await page.keyboard.press("Control+k");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Meta+k");
  await expect(dialog).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("Keep typing intact");

  const save = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await editor.press("Enter");
  await save;
  await expect(editor).toBeHidden();
  await expect(
    page.getByRole("article", { name: /Sticky note card: Keep typing intact/ }),
  ).toBeVisible();
});
