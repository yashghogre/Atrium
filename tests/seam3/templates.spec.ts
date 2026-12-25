import { expect, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

test("saves a Board as a template from Board actions, lists it in New board, and copies without live links", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const sourceResponse = await ws.api<{ board: { id: string } }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
    { method: "POST", body: { type: "plan", space: "work", title: "Launch board" } },
  );
  expect(sourceResponse.status).toBe(201);
  const sourceId = sourceResponse.body.board.id;

  const frameResponse = await ws.api<{ cards: Array<{ id: string }> }>(
    open,
    `/api/boards/${sourceId}/cards`,
    {
      method: "POST",
      body: {
        cards: [{ kind: "frame", body: { text: "Group" }, x: 80, y: 120, w: 420, h: 300 }],
      },
    },
  );
  expect(frameResponse.status).toBe(201);
  const frame = frameResponse.body.cards[0];
  if (!frame) throw new Error("Expected seeded frame");

  const cardsResponse = await ws.api<{ cards: Array<{ id: string }> }>(
    open,
    `/api/boards/${sourceId}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          {
            kind: "sticky",
            body: { text: "Copied task" },
            x: 120,
            y: 180,
            w: 220,
            h: 130,
            parent_id: frame.id,
            status: "todo",
          },
          { kind: "note", body: { text: "Edge note" }, x: 580, y: 180, w: 220, h: 130 },
        ],
      },
    },
  );
  expect(cardsResponse.status).toBe(201);
  const sticky = cardsResponse.body.cards[0];
  const note = cardsResponse.body.cards[1];
  if (!sticky || !note) throw new Error("Expected seeded cards");
  const edgeResponse = await ws.api<{ edges: unknown[] }>(open, `/api/boards/${sourceId}/edges`, {
    method: "POST",
    body: {
      edges: [
        {
          from_id: sticky.id,
          to_id: note.id,
          label: "blocks",
          style: { line: "dashed", arrow: "both" },
        },
      ],
    },
  });
  expect(edgeResponse.status).toBe(201);

  await page.goto(open.url.toString());
  const spaces = page.getByRole("navigation", { name: "Spaces" });
  const work = spaces.getByRole("region", { name: "Work" });

  await work.getByRole("button", { name: /^Launch board/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Launch board" })).toBeVisible();
  const actions = page.getByRole("group", { name: "Board actions" });
  await actions.getByRole("button", { name: "Save as template" }).click();

  const dialog = page.getByRole("dialog", { name: "Save as template" });
  await expect(dialog).toBeVisible();
  const nameInput = dialog.getByLabel("Template name");
  await expect(nameInput).toBeFocused();
  await nameInput.fill("Launch layout");
  const saveResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/boards/${sourceId}/templates` &&
      response.ok(),
  );
  await dialog.getByRole("button", { name: "Save template", exact: true }).click();
  await saveResponse;
  await expect(dialog).toBeHidden();

  await work.getByRole("button", { name: "New board in Work" }).click();
  const menu = page.getByRole("menu", { name: "New board templates for Work" });
  const savedItem = menu.getByRole("menuitem", { name: /^Launch layout/ });
  await expect(savedItem).toBeVisible();
  await expect(savedItem).toContainText("Saved template");
  await expect(menu.getByRole("menuitem", { name: /^Plan\b/ })).toBeVisible();

  const createResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/gardens/${open.gardenId}/boards` &&
      response.ok(),
  );
  await savedItem.click();
  const createdBoard = (await (await createResponse).json()).board as { id: string };
  expect(createdBoard.id).not.toBe(sourceId);
  await expect(page.getByRole("heading", { level: 1, name: "Launch layout" })).toBeVisible();
  await expect(page.getByRole("article", { name: "Frame card: Group" })).toBeVisible();
  await expect(page.getByRole("article", { name: /Sticky note card: Copied task/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Note card: Edge note/ })).toBeVisible();
  await expect(
    page.getByRole("img", { name: "Edge from Copied task to Edge note: blocks (dashed line)" }),
  ).toBeVisible();

  // Editing the copy changes neither the source Board nor the saved Template.
  const copySticky = page.getByRole("article", { name: /Sticky note card: Copied task/ });
  await copySticky.dblclick();
  const editor = page.getByRole("textbox", { name: "Edit sticky note text" });
  await expect(editor).toBeVisible();
  await editor.fill("Edited copy");
  const patchResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/cards/") &&
      response.ok(),
  );
  await editor.press("Enter");
  await patchResponse;
  await expect(page.getByRole("article", { name: /Sticky note card: Edited copy/ })).toBeVisible();

  await work.getByRole("button", { name: /^Launch board/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Launch board" })).toBeVisible();
  await expect(page.getByRole("article", { name: /Sticky note card: Copied task/ })).toBeVisible();
  await expect(page.getByText("Edited copy", { exact: true })).toHaveCount(0);

  // The saved Template persists across reload and still copies its original snapshot.
  await page.reload();
  const workAfterReload = page
    .getByRole("navigation", { name: "Spaces" })
    .getByRole("region", { name: "Work" });
  await workAfterReload.getByRole("button", { name: "New board in Work" }).click();
  const menuAfterReload = page.getByRole("menu", { name: "New board templates for Work" });
  const persistedItem = menuAfterReload.getByRole("menuitem", { name: /^Launch layout/ });
  await expect(persistedItem).toBeVisible();
  const secondCreateResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/gardens/${open.gardenId}/boards` &&
      response.ok(),
  );
  await persistedItem.click();
  const secondBoard = (await (await secondCreateResponse).json()).board as { id: string };
  expect(secondBoard.id).not.toBe(sourceId);
  expect(secondBoard.id).not.toBe(createdBoard.id);
  await expect(page.getByRole("heading", { level: 1, name: "Launch layout" })).toBeVisible();
  await expect(page.getByRole("article", { name: "Frame card: Group" })).toBeVisible();
  await expect(page.getByRole("article", { name: /Sticky note card: Copied task/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Note card: Edge note/ })).toBeVisible();
  await expect(
    page.getByRole("img", { name: "Edge from Copied task to Edge note: blocks (dashed line)" }),
  ).toBeVisible();
  await expect(page.getByText("Edited copy", { exact: true })).toHaveCount(0);
});
