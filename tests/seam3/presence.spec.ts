import { expect, test } from "@playwright/test";
import { callListBoards, callTool, connectMcp, type McpSession } from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

let ws: TestWorkspace;
const sessions: McpSession[] = [];

test.beforeEach(() => {
  ws = new TestWorkspace();
  sessions.length = 0;
});

test.afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close().catch(() => {});
  await ws.dispose();
});

async function openSession(
  gardenDir: string,
  options: { clientName?: string; extraEnv?: Record<string, string> } = {},
): Promise<McpSession> {
  const session = await connectMcp(ws, { cwd: gardenDir, ...options });
  sessions.push(session);
  return session;
}

test("shows presence pills for MCP sessions with duplicate counts, override and fallback, and removes them on disconnect", async ({
  page,
}) => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  const pills = page.getByRole("list", { name: "Agents viewing this board" });
  await expect(pills).toBeHidden();

  const claudeA = await openSession(garden.dir, { clientName: "Claude Code" });
  await callListBoards(claudeA);
  await expect(pills.getByRole("listitem", { name: "Claude Code", exact: true })).toBeVisible();

  const claudeB = await openSession(garden.dir, { clientName: "Claude Code" });
  await callListBoards(claudeB);
  await expect(pills.getByRole("listitem", { name: "Claude Code ×2", exact: true })).toBeVisible();
  await expect(pills.getByRole("listitem", { name: "Claude Code", exact: true })).toHaveCount(0);

  const override = await openSession(garden.dir, {
    clientName: "Ignored Client",
    extraEnv: { ATRIUM_AGENT_LABEL: "Override Bot" },
  });
  await callListBoards(override);
  await expect(pills.getByRole("listitem", { name: "Override Bot", exact: true })).toBeVisible();

  const fallback = await openSession(garden.dir, { clientName: " " });
  await callListBoards(fallback);
  await expect(pills.getByRole("listitem", { name: "Agent", exact: true })).toBeVisible();

  await claudeB.close();
  sessions.splice(sessions.indexOf(claudeB), 1);
  await expect(pills.getByRole("listitem", { name: "Claude Code", exact: true })).toBeVisible();
  await expect(pills.getByRole("listitem", { name: "Claude Code ×2", exact: true })).toHaveCount(0);

  for (const session of sessions.splice(0)) await session.close();
  await expect(pills).toBeHidden();
});

test("removes the presence pill when the viewing window expires", async ({ page }) => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", {
    extraEnv: { ATRIUM_PRESENCE_WINDOW_MS: "1500" },
  });
  await page.goto(open.url.toString());
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  const agent = await openSession(garden.dir, { clientName: "Window Agent" });
  await callListBoards(agent);
  const pill = page
    .getByRole("list", { name: "Agents viewing this board" })
    .getByRole("listitem", { name: "Window Agent", exact: true });
  await expect(pill).toBeVisible();
  await expect(pill).toBeHidden({ timeout: 5000 });
});

test("highlights Cards created or updated by an MCP agent, clears highlights and ignores person edits", async ({
  page,
}) => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const listed = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${open.gardenId}/boards`,
  );
  const map = listed.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const seeded = await ws.api<{ cards: Array<{ id: string; rev: number }> }>(
    open,
    `/api/boards/${map.id}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          {
            kind: "sticky",
            body: { text: "Server start" },
            x: 100,
            y: 160,
            w: 240,
            h: 170,
          },
        ],
      },
    },
  );
  const card = seeded.body.cards[0];
  if (!card) throw new Error("Expected seeded card");

  await page.goto(open.url.toString());
  const original = page.getByRole("article", { name: /Sticky note card: Server start/ });
  await expect(original).toBeVisible();
  await expect(original).not.toHaveAttribute("data-agent-changed", "true");

  const agent = await openSession(garden.dir, { clientName: "Claude Code" });
  const updated = await callTool<{ ok: boolean; cards: Array<{ id: string }> }>(
    agent,
    "update_nodes",
    {
      nodes: [{ id: card.id, patch: { body: { text: "Agent edit" } }, expected_rev: 1 }],
    },
  );
  expect(updated.isError).toBe(false);
  const changed = page.getByRole("article", { name: /Sticky note card: Agent edit/ });
  await expect(changed).toBeVisible();
  await expect(changed).toHaveAttribute("data-agent-changed", "true");
  await expect(changed).not.toHaveAttribute("data-agent-changed", "true", { timeout: 5000 });

  const created = await callTool<{ ok: boolean; cards: Array<{ id: string }> }>(
    agent,
    "create_nodes",
    {
      board_id: map.id,
      nodes: [{ kind: "sticky", body: { text: "Agent created" } }],
    },
  );
  expect(created.isError).toBe(false);
  const createdCard = page.getByRole("article", { name: /Sticky note card: Agent created/ });
  await expect(createdCard).toBeVisible();
  await expect(createdCard).toHaveAttribute("data-agent-changed", "true");

  await changed.dblclick();
  const editor = page.getByRole("textbox", { name: "Edit sticky note text" });
  await expect(editor).toBeVisible();
  await editor.fill("Person edit");
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/cards/${card.id}` &&
      response.ok(),
  );
  await editor.press("Enter");
  await saved;
  const personCard = page.getByRole("article", { name: /Sticky note card: Person edit/ });
  await expect(personCard).toBeVisible();
  expect(await personCard.getAttribute("data-agent-changed")).toBeNull();
});
