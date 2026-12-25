import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  callListBoards,
  callRevertChange,
  callTool,
  type ChangesResult,
  connectMcp,
  type McpSession,
  type RevertDryRunResult,
  type RevertResult,
} from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

interface CardResult {
  id: string;
  body: { text: string };
  rev: number;
}

interface WriteNodesResult {
  ok: boolean;
  ids: string[];
  cards: CardResult[];
  rev?: number;
  change_rev?: number;
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;
let session: McpSession | null = null;

beforeEach(() => {
  ws = new TestWorkspace();
  session = null;
});

afterEach(async () => {
  if (session) await session.close().catch(() => {});
  session = null;
  await ws.dispose();
});

test("MCP writes record the handshake agent label and require expected_rev", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Claude Code Test" });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "sticky", body: { text: "Agent start" } }],
  });
  expect(created.isError).toBe(false);
  const card = created.result?.cards[0];
  if (!card) throw new Error("Expected created card");
  expect(typeof created.result?.change_rev).toBe("number");

  const updated = await callTool<WriteNodesResult>(session, "update_nodes", {
    nodes: [{ id: card.id, patch: { body: { text: "Agent edit" } }, expected_rev: 1 }],
  });
  expect(updated.isError).toBe(false);
  expect(updated.result?.cards[0]).toMatchObject({ body: { text: "Agent edit" }, rev: 2 });

  const log = await callTool<ChangesResult>(session, "changes_since", {});
  expect(log.isError).toBe(false);
  const changes = log.result?.changes ?? [];
  expect(changes.map((change) => change.op)).toEqual(["cards.create", "cards.update"]);
  for (const change of changes) {
    expect(change.actor).toBe("Claude Code Test");
    expect(change.actor_kind).toBe("agent");
  }
  expect(log.result?.latest_rev).toBe(changes[1]?.rev ?? 0);
  const since = await callTool<ChangesResult>(session, "changes_since", {
    rev: changes[0]?.rev,
  });
  expect(since.result?.changes.map((change) => change.rev)).toEqual([changes[1]?.rev]);

  const missingUpdateRev = await callTool(session, "update_nodes", {
    nodes: [{ id: card.id, patch: { x: 10 } }],
  });
  expect(missingUpdateRev.isError).toBe(true);
  expect(missingUpdateRev.error?.code).toBe("invalid");
  const missingBoardRev = await callTool(session, "update_board", {
    board_id: map.id,
    patch: { title: "Nope" },
  });
  expect(missingBoardRev.isError).toBe(true);
  expect(missingBoardRev.error?.code).toBe("invalid");
  expect((await callTool<CardResult>(session, "get_node", { id: card.id })).result).toMatchObject({
    body: { text: "Agent edit" },
    rev: 2,
  });

  await session.close();
  session = await connectMcp(ws, {
    cwd: garden.dir,
    clientName: "Ignored Client",
    extraEnv: { ATRIUM_AGENT_LABEL: "Override Bot" },
  });
  const overridden = await callTool<WriteNodesResult>(session, "update_nodes", {
    nodes: [{ id: card.id, patch: { body: { text: "Override edit" } }, expected_rev: 2 }],
  });
  expect(overridden.isError).toBe(false);
  const latest = await callTool<ChangesResult>(session, "changes_since", {
    rev: changes[1]?.rev,
  });
  expect(latest.result?.changes[0]).toMatchObject({
    actor: "Override Bot",
    actor_kind: "agent",
    op: "cards.update",
  });
});

test("revert_change reverts an agent batch and rejects person, double, missing and stale reverts", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Revert Agent" });
  const open = await ws.open("alpha");
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "note", body: { text: "Agent original" } }],
  });
  const card = created.result?.cards[0];
  if (!card) throw new Error("Expected created card");

  const edited = await callTool<WriteNodesResult>(session, "update_nodes", {
    nodes: [{ id: card.id, patch: { body: { text: "Agent edited" } }, expected_rev: 1 }],
  });
  expect(edited.isError).toBe(false);
  const agentEditRev = edited.result?.change_rev;
  if (typeof agentEditRev !== "number") throw new Error("Expected change_rev");

  const dryRun = await callRevertChange(session, { rev: agentEditRev, dry_run: true });
  expect(dryRun.isError).toBe(false);
  expect(dryRun.result).toMatchObject({
    ok: true,
    dry_run: true,
    operation: "revert_change",
    change_rev: agentEditRev,
    would_revert: { rev: agentEditRev, actor: "Revert Agent", actor_kind: "agent" },
  });
  const token = (dryRun.result as RevertDryRunResult | undefined)?.confirmation_token;
  expect(typeof token).toBe("string");
  expect(Number.isNaN(Date.parse((dryRun.result as RevertDryRunResult).expires_at))).toBe(false);
  const missingToken = await callRevertChange(session, { rev: agentEditRev });
  expect(missingToken.isError).toBe(true);
  expect(missingToken.error?.code).toBe("invalid");
  const unknownToken = await callRevertChange(session, {
    rev: agentEditRev,
    confirmation_token: "unknown-token",
  });
  expect(unknownToken.isError).toBe(true);
  expect(unknownToken.error?.code).toBe("invalid");
  const reverted = await callRevertChange(session, {
    rev: agentEditRev,
    confirmation_token: token,
  });
  expect(reverted.isError).toBe(false);
  const revertedResult = reverted.result as RevertResult | undefined;
  expect(revertedResult).toMatchObject({
    ok: true,
    reverted_rev: agentEditRev,
    change: { actor: "Revert Agent", actor_kind: "agent", op: "revert" },
  });
  const restored = await callTool<CardResult>(session, "get_node", { id: card.id });
  expect(restored.result).toMatchObject({ body: { text: "Agent original" }, rev: 3 });

  const log = await callTool<ChangesResult>(session, "changes_since", {
    rev: agentEditRev - 1,
  });
  const editedRow = log.result?.changes.find((change) => change.rev === agentEditRev);
  expect(editedRow?.reverted_by_rev).toBe(revertedResult?.rev);
  expect(log.result?.changes.some((change) => change.op === "revert")).toBe(true);

  const twice = await callRevertChange(session, {
    rev: agentEditRev,
    confirmation_token: token,
  });
  expect(twice.isError).toBe(true);
  expect(twice.error?.code).toBe("invalid");

  const missingRev = await callTool<RevertResult>(session, "revert_change", {});
  expect(missingRev.isError).toBe(true);
  expect(missingRev.error?.code).toBe("invalid");

  const unknownRev = await callTool<RevertResult>(session, "revert_change", { rev: 99999 });
  expect(unknownRev.isError).toBe(true);
  expect(unknownRev.error?.code).toBe("not_found");

  const personPatch = await ws.api<{ card: CardResult; change_rev: number }>(
    open,
    `/api/cards/${card.id}`,
    {
      method: "PATCH",
      body: { patch: { body: { text: "Person edit" } }, expected_rev: 3 },
    },
  );
  expect(personPatch.status).toBe(200);
  const revertPerson = await callRevertChange(session, {
    rev: personPatch.body.change_rev,
    dry_run: true,
  });
  expect(revertPerson.isError).toBe(true);
  expect(revertPerson.error?.code).toBe("forbidden");
  expect((await callTool<CardResult>(session, "get_node", { id: card.id })).result).toMatchObject({
    body: { text: "Person edit" },
    rev: 4,
  });

  const agentLater = await callTool<WriteNodesResult>(session, "update_nodes", {
    nodes: [{ id: card.id, patch: { body: { text: "Agent later" } }, expected_rev: 4 }],
  });
  const agentLaterRev = agentLater.result?.change_rev;
  if (typeof agentLaterRev !== "number") throw new Error("Expected change_rev");
  const personLater = await ws.api<{ card: CardResult }>(open, `/api/cards/${card.id}`, {
    method: "PATCH",
    body: { patch: { body: { text: "Person newer" } }, expected_rev: 5 },
  });
  expect(personLater.status).toBe(200);
  const staleRevert = await callRevertChange(session, {
    rev: agentLaterRev,
    dry_run: true,
  });
  expect(staleRevert.isError).toBe(true);
  expect(staleRevert.error?.code).toBe("stale_rev");
  expect((await callTool<CardResult>(session, "get_node", { id: card.id })).result).toMatchObject({
    body: { text: "Person newer" },
  });
});
