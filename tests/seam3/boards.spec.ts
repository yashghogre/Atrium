import { expect, test } from "@playwright/test";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;

test.beforeEach(() => {
  ws = new TestWorkspace();
});

test.afterEach(async () => {
  await ws.dispose();
});

test("creates boards from templates, reorders and moves them, keeps a temporary board and archives it to Archive", async ({
  page,
}) => {
  ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());

  const spaces = page.getByRole("navigation", { name: "Spaces" });
  const brain = spaces.getByRole("region", { name: "Brain" });
  const work = spaces.getByRole("region", { name: "Work" });
  const archive = spaces.getByRole("region", { name: "Archive" });
  const actions = page.getByRole("group", { name: "Board actions" });

  await brain.getByRole("button", { name: "New board in Brain" }).click();
  const brainMenu = page.getByRole("menu", { name: "New board templates for Brain" });
  await expect(brainMenu).toBeVisible();
  await brainMenu.getByRole("menuitem", { name: /^Brain\b/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Untitled brain board" })).toBeVisible();
  const brainBoard = brain.getByRole("button", { name: /Untitled brain board/ });
  await expect(brainBoard).toBeVisible();
  await expect(brainBoard).toContainText("5");
  await expect(page.getByText("How it works", { exact: true })).toBeVisible();
  await expect(page.getByText("What this part does, its inputs and outputs.")).toBeVisible();

  await work.getByRole("button", { name: "New board in Work" }).click();
  await page
    .getByRole("menu", { name: "New board templates for Work" })
    .getByRole("menuitem", { name: /^Plan\b/ })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Untitled plan" })).toBeVisible();
  await expect(work.getByRole("button", { name: /Untitled plan/ })).toBeVisible();

  await work.getByRole("button", { name: "New board in Work" }).click();
  await page
    .getByRole("menu", { name: "New board templates for Work" })
    .getByRole("menuitem", { name: /^Research\b/ })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Untitled research" })).toBeVisible();

  const workBoards = work.getByRole("button", { name: /Untitled (plan|research)/ });
  await expect(workBoards).toHaveCount(2);
  await expect(workBoards.nth(0)).toContainText("Untitled plan");
  await expect(workBoards.nth(1)).toContainText("Untitled research");

  await actions.getByRole("button", { name: "Move up" }).click();
  await expect(workBoards.nth(0)).toContainText("Untitled research");
  await expect(workBoards.nth(1)).toContainText("Untitled plan");
  await expect(actions.getByRole("button", { name: "Move up" })).toBeDisabled();

  await actions.getByRole("button", { name: "Move to Brain" }).click();
  await expect(brain.getByRole("button", { name: /Untitled research/ })).toBeVisible();
  await expect(work.getByRole("button", { name: /Untitled research/ })).toHaveCount(0);
  await actions.getByRole("button", { name: "Move to Work" }).click();
  await expect(work.getByRole("button", { name: /Untitled research/ })).toBeVisible();

  await actions.getByRole("button", { name: "Make temporary" }).click();
  await expect(actions.getByText(/Temporary · 7 days left/)).toBeVisible();
  await expect(work.getByRole("button", { name: /Untitled research/ })).toContainText("Temporary");
  await actions.getByRole("button", { name: "Keep" }).click();
  await expect(actions.getByRole("button", { name: "Make temporary" })).toBeVisible();
  await expect(work.getByRole("button", { name: /Untitled research/ })).not.toContainText(
    "Temporary",
  );

  await actions.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(work.getByRole("button", { name: /Untitled research/ })).toHaveCount(0);
  const archivedBoard = archive.getByRole("button", { name: /Untitled research/ });
  await expect(archivedBoard).toBeVisible();
  await expect(actions.getByText("Archived", { exact: true })).toBeVisible();

  await spaces.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Map", exact: true })).toBeVisible();
  await archivedBoard.click();
  await expect(page.getByRole("heading", { level: 1, name: "Untitled research" })).toBeVisible();
  await expect(page.getByText("Research question", { exact: true })).toBeVisible();
  await expect(page.getByText("Add a source: a document, a URL or a code path.")).toBeVisible();
  await expect(actions.getByText("Archived", { exact: true })).toBeVisible();
});

test("shows a clear error when a board move is rejected with a stale revision", async ({
  page,
}) => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  // Keep this page offline from WebSocket events so it keeps the stale Board revision.
  await page.routeWebSocket(/\/ws(\?|$)/, () => {});
  await page.goto(open.url.toString());

  const work = page.getByRole("navigation", { name: "Spaces" }).getByRole("region", {
    name: "Work",
  });
  await work.getByRole("button", { name: "New board in Work" }).click();
  await page
    .getByRole("menu", { name: "New board templates for Work" })
    .getByRole("menuitem", { name: /^Plan\b/ })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Untitled plan" })).toBeVisible();

  const listed = await ws.api<{ boards: Array<{ id: string; title: string; rev: number }> }>(
    open,
    `/api/gardens/${garden.id}/boards`,
  );
  const plan = listed.body.boards.find((board) => board.title === "Untitled plan");
  if (!plan) throw new Error("Expected created plan board");
  const archived = await ws.api(open, `/api/boards/${plan.id}`, {
    method: "PATCH",
    body: { archive: true, expected_rev: plan.rev },
  });
  expect(archived.status).toBe(200);

  const actions = page.getByRole("group", { name: "Board actions" });
  await actions.getByRole("button", { name: "Move to Brain" }).click();

  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("expected rev");
  await expect(alert).toContainText("is at rev 2");
  await alert.getByRole("button", { name: "Dismiss" }).click();
  await expect(alert).toBeHidden();
});
