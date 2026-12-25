import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  callCreateBoard,
  callCreateEdges,
  callCreateGarden,
  callDeleteEdges,
  callDeleteNodes,
  callListBoards,
  callPatchBoard,
  callTool,
  connectMcp,
  type ChangesResult,
  type McpSession,
  type RevertResult,
} from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

interface CardResult {
  id: string;
  board_id: string;
  kind: string;
  body: { text?: string; chartType?: string };
  parent_id: string | null;
  rev: number;
  edges?: Array<{ id: string }>;
  backlinks?: Array<{ id: string }>;
}

interface WriteNodesResult {
  ok: boolean;
  ids: string[];
  cards: CardResult[];
  rev?: number;
  change_rev?: number;
}

setDefaultTimeout(30_000);

let ws: TestWorkspace;
let session: McpSession | null = null;
const extraSessions: McpSession[] = [];

beforeEach(() => {
  ws = new TestWorkspace();
  session = null;
  extraSessions.length = 0;
});

afterEach(async () => {
  if (session) await session.close().catch(() => {});
  for (const extra of extraSessions) await extra.close().catch(() => {});
  session = null;
  await ws.dispose();
});

test("patch_board over MCP applies a mixed batch with one change row and revert_change restores it all", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "Patch Agent" });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const createdBoard = await callCreateBoard(session, {
    type: "plan",
    space: "work",
    title: "Patch target",
  });
  const board = createdBoard.result?.board;
  if (!board) throw new Error("Expected target board");

  const seeded = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: board.id,
    nodes: [
      { kind: "sticky", body: { text: "Original" } },
      { kind: "sticky", body: { text: "Remove me" } },
    ],
  });
  expect(seeded.isError).toBe(false);
  const initial = seeded.result?.cards[0];
  const removable = seeded.result?.cards[1];
  if (!initial || !removable) throw new Error("Expected seeded cards");

  const beforeChanges = await callTool<ChangesResult>(session, "changes_since", {});
  const beforeCount = beforeChanges.result?.changes.length ?? 0;

  const patched = await callPatchBoard(session, {
    board_id: board.id,
    expected_rev: board.rev,
    ops: [
      {
        op: "card.update",
        id: initial.id,
        patch: { body: { text: "Edited" } },
        expected_rev: 1,
      },
      { op: "card.delete", id: removable.id, expected_rev: 1 },
      { op: "card.create", ref: "frame", card: { kind: "frame", body: { text: "Group" } } },
      {
        op: "card.create",
        ref: "child",
        card: { kind: "sticky", body: { text: "Child" }, parent_id: "frame" },
      },
      { op: "edge.create", edge: { from_id: "child", to_id: initial.id, label: "links" } },
      { op: "board.update", patch: { title: "Patched title" }, expected_rev: 1 },
    ],
  });
  expect(patched.isError).toBe(false);
  expect(patched.result?.ok).toBe(true);
  expect(typeof patched.result?.change_rev).toBe("number");
  expect(patched.result?.rev).toBe(patched.result?.change_rev);
  expect(patched.result?.summary).toContain("Updated 1 card");
  expect(patched.result?.ids).toContain(board.id);
  expect(patched.result?.ids).toContain(initial.id);
  expect(patched.result?.ids).toContain(removable.id);
  expect(patched.result?.ids.length).toBe(6);

  const listed = await callListBoards(session);
  expect(listed.result?.boards.find((item) => item.id === board.id)).toMatchObject({
    title: "Patched title",
    rev: 2,
    card_count: 3,
  });
  expect(
    (await callTool<CardResult>(session, "get_node", { id: initial.id })).result,
  ).toMatchObject({
    body: { text: "Edited" },
    rev: 2,
  });
  const removed = await callTool(session, "get_node", { id: removable.id });
  expect(removed.isError).toBe(true);
  expect(removed.error?.code).toBe("not_found");

  const createdUnknown = (patched.result?.ids ?? []).filter(
    (id) => id !== board.id && id !== initial.id && id !== removable.id,
  );
  const createdNodes: CardResult[] = [];
  for (const id of createdUnknown) {
    const found = await callTool<CardResult>(session, "get_node", { id });
    if (!found.isError && found.result) createdNodes.push(found.result);
  }
  const frame = createdNodes.find((card) => card.kind === "frame");
  const child = createdNodes.find((card) => card.body.text === "Child");
  if (!frame || !child) throw new Error("Expected frame and child cards");
  expect(child.parent_id).toBe(frame.id);
  const initialRead = await callTool<CardResult>(session, "get_node", { id: initial.id });
  expect(initialRead.result?.backlinks?.map((edge) => edge.id)).toHaveLength(1);

  const log = await callTool<ChangesResult>(session, "changes_since", {});
  expect(log.result?.latest_rev).toBe(patched.result?.change_rev);
  expect(log.result?.changes.length).toBe(beforeCount + 1);
  const change = log.result?.changes[log.result?.changes.length - 1];
  expect(change).toMatchObject({
    rev: patched.result?.change_rev,
    actor: "Patch Agent",
    actor_kind: "agent",
    op: "board.patch",
    board_id: board.id,
  });
  expect(change?.patch.items.some((item) => item.type === "board")).toBe(true);
  expect(change?.patch.items.some((item) => item.type === "edge")).toBe(true);

  const revertDry = await callTool<{
    dry_run: boolean;
    operation: string;
    confirmation_token: string;
  }>(session, "revert_change", {
    rev: patched.result?.change_rev ?? 0,
    dry_run: true,
  });
  expect(revertDry.isError).toBe(false);
  expect(revertDry.result).toMatchObject({
    dry_run: true,
    operation: "revert_change",
  });
  expect(typeof revertDry.result?.confirmation_token).toBe("string");
  const reverted = await callTool<RevertResult>(session, "revert_change", {
    rev: patched.result?.change_rev ?? 0,
    confirmation_token: revertDry.result?.confirmation_token,
  });
  expect(reverted.isError).toBe(false);
  expect(reverted.result).toMatchObject({
    ok: true,
    reverted_rev: patched.result?.change_rev,
    change: { op: "revert", actor: "Patch Agent" },
  });
  const boardAfterRevert = (await callListBoards(session)).result?.boards.find(
    (item) => item.id === board.id,
  );
  expect(boardAfterRevert).toMatchObject({ title: "Patch target", rev: 3, card_count: 2 });
  expect(
    (await callTool<CardResult>(session, "get_node", { id: initial.id })).result,
  ).toMatchObject({
    body: { text: "Original" },
    rev: 3,
  });
  expect(
    (await callTool<CardResult>(session, "get_node", { id: removable.id })).result,
  ).toMatchObject({
    body: { text: "Remove me" },
  });
  expect((await callTool(session, "get_node", { id: frame.id })).error?.code).toBe("not_found");
  expect((await callTool(session, "get_node", { id: child.id })).error?.code).toBe("not_found");

  const beforeRollback = await callTool<ChangesResult>(session, "changes_since", {});
  const stale = await callPatchBoard(session, {
    board_id: board.id,
    ops: [
      { op: "card.create", card: { kind: "sticky", body: { text: "Never lands" } } },
      {
        op: "card.update",
        id: initial.id,
        patch: { x: 50 },
        expected_rev: 99,
      },
    ],
  });
  expect(stale.isError).toBe(true);
  expect(stale.error?.code).toBe("stale_rev");
  const invalid = await callPatchBoard(session, {
    board_id: board.id,
    ops: [{ op: "bogus" }],
  });
  expect(invalid.isError).toBe(true);
  expect(invalid.error?.code).toBe("invalid");
  const afterRollback = await callTool<ChangesResult>(session, "changes_since", {});
  expect(afterRollback.result?.latest_rev).toBe(beforeRollback.result?.latest_rev);
  const searchRolledBack = await callTool<{ counts: { total: number } }>(session, "search", {
    query: "Never lands",
  });
  expect(searchRolledBack.result?.counts.total).toBe(0);
});

test("delete_nodes and delete_edges over MCP require dry-run tokens and reject stale, invalid, expired and reused tokens", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, {
    cwd: garden.dir,
    clientName: "Delete Agent",
    extraEnv: { ATRIUM_CONFIRM_TTL_MS: "3000" },
  });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const frameResult = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "frame", body: { text: "Group" } }],
  });
  const frame = frameResult.result?.cards[0];
  if (!frame) throw new Error("Expected frame");
  const memberResult = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "sticky", body: { text: "Member" }, parent_id: frame.id }],
  });
  const member = memberResult.result?.cards[0];
  if (!member) throw new Error("Expected member");
  const pairResult = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      { kind: "sticky", body: { text: "Alpha" } },
      { kind: "sticky", body: { text: "Beta" } },
    ],
  });
  const alpha = pairResult.result?.cards[0];
  const beta = pairResult.result?.cards[1];
  if (!alpha || !beta) throw new Error("Expected cards");
  const createdEdge = await callCreateEdges(session, {
    board_id: map.id,
    edges: [{ from_id: frame.id, to_id: member.id, label: "frame edge" }],
  });
  const frameEdge = createdEdge.result?.edges[0];
  if (!frameEdge) throw new Error("Expected edge");

  const before = await callTool<ChangesResult>(session, "changes_since", {});
  const dryFrame = await callDeleteNodes(session, {
    nodes: [{ id: frame.id, expected_rev: 1 }],
    dry_run: true,
  });
  expect(dryFrame.isError).toBe(false);
  expect(dryFrame.result).toMatchObject({
    ok: true,
    dry_run: true,
    operation: "delete_nodes",
    counts: { cards: 1, edges: 1, frame_members_detached: 1 },
  });
  expect(dryFrame.result?.summary).toContain("Would delete 1 card and 1 edge");
  expect(dryFrame.result?.summary).toContain("detach 1 Frame member");
  expect(typeof dryFrame.result?.confirmation_token).toBe("string");
  expect((await callTool<CardResult>(session, "get_node", { id: frame.id })).isError).toBe(false);
  expect((await callTool<ChangesResult>(session, "changes_since", {})).result?.latest_rev).toBe(
    before.result?.latest_rev,
  );

  const missingToken = await callDeleteNodes(session, {
    nodes: [{ id: frame.id, expected_rev: 1 }],
  });
  expect(missingToken.isError).toBe(true);
  expect(missingToken.error?.code).toBe("invalid");
  const wrongTarget = await callDeleteNodes(session, {
    nodes: [{ id: alpha.id, expected_rev: 1 }],
    confirmation_token: dryFrame.result?.confirmation_token,
  });
  expect(wrongTarget.isError).toBe(true);
  expect(wrongTarget.error?.code).toBe("forbidden");
  const unknownToken = await callDeleteNodes(session, {
    nodes: [{ id: frame.id, expected_rev: 1 }],
    confirmation_token: "unknown-token",
  });
  expect(unknownToken.error?.code).toBe("invalid");

  const deletedFrame = await callDeleteNodes(session, {
    nodes: [{ id: frame.id, expected_rev: 1 }],
    confirmation_token: dryFrame.result?.confirmation_token,
  });
  expect(deletedFrame.isError).toBe(false);
  expect(deletedFrame.result).toMatchObject({ ok: true, ids: [frame.id] });
  expect(typeof deletedFrame.result?.change_rev).toBe("number");
  expect(deletedFrame.result?.rev).toBe(deletedFrame.result?.change_rev);
  expect((await callTool(session, "get_node", { id: frame.id })).error?.code).toBe("not_found");
  expect(
    (await callTool<CardResult>(session, "get_node", { id: member.id })).result?.parent_id,
  ).toBe(null);
  const afterDelete = await callTool<ChangesResult>(session, "changes_since", {});
  expect(afterDelete.result?.changes[afterDelete.result.changes.length - 1]).toMatchObject({
    op: "cards.delete",
    actor: "Delete Agent",
    rev: deletedFrame.result?.change_rev,
  });
  const reused = await callDeleteNodes(session, {
    nodes: [{ id: frame.id, expected_rev: 1 }],
    confirmation_token: dryFrame.result?.confirmation_token,
  });
  expect(reused.isError).toBe(true);
  expect(reused.error?.code).toBe("invalid");

  const dryAlpha = await callDeleteNodes(session, {
    nodes: [{ id: alpha.id, expected_rev: 1 }],
    dry_run: true,
  });
  expect(dryAlpha.isError).toBe(false);
  const editedAlpha = await callTool<WriteNodesResult>(session, "update_nodes", {
    nodes: [{ id: alpha.id, patch: { body: { text: "Alpha edited" } }, expected_rev: 1 }],
  });
  expect(editedAlpha.isError).toBe(false);
  const staleConfirm = await callDeleteNodes(session, {
    nodes: [{ id: alpha.id, expected_rev: 1 }],
    confirmation_token: dryAlpha.result?.confirmation_token,
  });
  expect(staleConfirm.isError).toBe(true);
  expect(staleConfirm.error?.code).toBe("stale_rev");
  expect((await callTool<CardResult>(session, "get_node", { id: alpha.id })).result).toMatchObject({
    rev: 2,
    body: { text: "Alpha edited" },
  });
  const freshAlpha = await callDeleteNodes(session, {
    nodes: [{ id: alpha.id, expected_rev: 2 }],
    dry_run: true,
  });
  const deletedAlpha = await callDeleteNodes(session, {
    nodes: [{ id: alpha.id, expected_rev: 2 }],
    confirmation_token: freshAlpha.result?.confirmation_token,
  });
  expect(deletedAlpha.isError).toBe(false);
  expect(deletedAlpha.result).toMatchObject({ ok: true, ids: [alpha.id] });

  const dryBeta = await callDeleteNodes(session, {
    nodes: [{ id: beta.id, expected_rev: 1 }],
    dry_run: true,
  });
  expect(dryBeta.isError).toBe(false);
  await Bun.sleep(3200);
  const expired = await callDeleteNodes(session, {
    nodes: [{ id: beta.id, expected_rev: 1 }],
    confirmation_token: dryBeta.result?.confirmation_token,
  });
  expect(expired.isError).toBe(true);
  expect(expired.error?.code).toBe("invalid");
  expect(expired.error?.message).toContain("expired");
  expect((await callTool(session, "get_node", { id: beta.id })).isError).toBe(false);
  const freshBeta = await callDeleteNodes(session, {
    nodes: [{ id: beta.id, expected_rev: 1 }],
    dry_run: true,
  });
  const deletedBeta = await callDeleteNodes(session, {
    nodes: [{ id: beta.id, expected_rev: 1 }],
    confirmation_token: freshBeta.result?.confirmation_token,
  });
  expect(deletedBeta.isError).toBe(false);

  const pairEdges = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      { kind: "sticky", body: { text: "Gamma" } },
      { kind: "sticky", body: { text: "Delta" } },
    ],
  });
  const gamma = pairEdges.result?.cards[0];
  const delta = pairEdges.result?.cards[1];
  if (!gamma || !delta) throw new Error("Expected fresh cards");
  const newEdge = await callCreateEdges(session, {
    board_id: map.id,
    edges: [{ from_id: gamma.id, to_id: delta.id, label: "connects" }],
  });
  const edge = newEdge.result?.edges[0];
  if (!edge) throw new Error("Expected edge");
  const dryEdge = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev }],
    dry_run: true,
  });
  expect(dryEdge.isError).toBe(false);
  expect(dryEdge.result).toMatchObject({
    ok: true,
    dry_run: true,
    operation: "delete_edges",
    summary: "Would delete 1 edge.",
  });
  expect(typeof dryEdge.result?.confirmation_token).toBe("string");
  const noEdgeToken = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev }],
  });
  expect(noEdgeToken.isError).toBe(true);
  expect(noEdgeToken.error?.code).toBe("invalid");
  const mismatchedRevision = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev + 1 }],
    confirmation_token: dryEdge.result?.confirmation_token,
  });
  expect(mismatchedRevision.error?.code).toBe("forbidden");
  const deletedEdge = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev }],
    confirmation_token: dryEdge.result?.confirmation_token,
  });
  expect(deletedEdge.isError).toBe(false);
  expect(deletedEdge.result).toMatchObject({ ok: true, ids: [edge.id] });
  expect((await callTool<CardResult>(session, "get_node", { id: gamma.id })).result?.edges).toEqual(
    [],
  );
  const reusedEdge = await callDeleteEdges(session, {
    edges: [{ id: edge.id, expected_rev: edge.rev }],
    confirmation_token: dryEdge.result?.confirmation_token,
  });
  expect(reusedEdge.isError).toBe(true);
  expect(reusedEdge.error?.code).toBe("invalid");
});

test("the read-only switch blocks MCP write tools with forbidden and turning it off restores them", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  session = await connectMcp(ws, { cwd: garden.dir, clientName: "ReadOnly Agent" });
  const map = (await callListBoards(session)).result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  const target = await callCreateBoard(session, {
    type: "plan",
    space: "work",
    title: "Writable target",
  });
  const targetBoard = target.result?.board;
  if (!targetBoard) throw new Error("Expected target board");
  const seeded = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: map.id,
    nodes: [
      { kind: "sticky", body: { text: "One" } },
      { kind: "sticky", body: { text: "Two" } },
    ],
  });
  const one = seeded.result?.cards[0];
  const two = seeded.result?.cards[1];
  if (!one || !two) throw new Error("Expected cards");
  const edgeResult = await callCreateEdges(session, {
    board_id: map.id,
    edges: [{ from_id: one.id, to_id: two.id }],
  });
  const edge = edgeResult.result?.edges[0];
  if (!edge) throw new Error("Expected edge");
  const baseline = await callTool<ChangesResult>(session, "changes_since", {});
  const baselineLatest = baseline.result?.latest_rev ?? 0;
  const lastAgentRev = baseline.result?.changes[baseline.result.changes.length - 1]?.rev ?? 0;

  const on = await ws.api<{ settings: { read_only: boolean }; change_rev: number }>(
    open,
    `/api/gardens/${garden.id}/settings`,
    { method: "PUT", body: { read_only: true } },
  );
  expect(on.status).toBe(200);
  expect(on.body.settings.read_only).toBe(true);
  const baselineAfterToggle = await callTool<ChangesResult>(session, "changes_since", {});
  expect(baselineAfterToggle.result?.latest_rev).toBe(baselineLatest + 1);
  expect(
    baselineAfterToggle.result?.changes.find((change) => change.rev === on.body.change_rev),
  ).toMatchObject({ op: "garden.settings.update", actor_kind: "person" });

  const checks: Array<[string, Promise<{ isError: boolean; error?: { code?: string } }>]> = [
    ["create_board", callCreateBoard(session, { type: "plan", space: "work", title: "Blocked" })],
    [
      "create_nodes",
      callTool(session, "create_nodes", {
        board_id: map.id,
        nodes: [{ kind: "sticky", body: { text: "Blocked" } }],
      }),
    ],
    [
      "update_nodes",
      callTool(session, "update_nodes", {
        nodes: [{ id: one.id, patch: { body: { text: "Blocked" } }, expected_rev: 1 }],
      }),
    ],
    [
      "update_board",
      callTool(session, "update_board", {
        board_id: targetBoard.id,
        patch: { title: "Blocked" },
        expected_rev: 1,
      }),
    ],
    [
      "create_edges",
      callCreateEdges(session, {
        board_id: map.id,
        edges: [{ from_id: one.id, to_id: two.id, label: "Blocked" }],
      }),
    ],
    [
      "delete_edges",
      callDeleteEdges(session, {
        edges: [{ id: edge.id, expected_rev: edge.rev }],
        dry_run: true,
      }),
    ],
    [
      "delete_nodes",
      callDeleteNodes(session, {
        nodes: [{ id: one.id, expected_rev: 1 }],
        dry_run: true,
      }),
    ],
    [
      "patch_board",
      callPatchBoard(session, {
        board_id: map.id,
        ops: [{ op: "card.create", card: { kind: "sticky", body: { text: "Blocked" } } }],
      }),
    ],
    ["cache_gif", callTool(session, "cache_gif", { source: "https://example.com/blocked.gif" })],
    ["revert_change", callTool<RevertResult>(session, "revert_change", { rev: lastAgentRev })],
  ];
  for (const [label, pending] of checks) {
    const outcome = await pending;
    expect(outcome.isError, `${label}: isError`).toBe(true);
    expect(outcome.error?.code, `${label}: code`).toBe("forbidden");
  }

  const afterChanges = await callTool<ChangesResult>(session, "changes_since", {});
  expect(afterChanges.result?.latest_rev).toBe(baselineAfterToggle.result?.latest_rev);
  expect((await callTool<CardResult>(session, "get_node", { id: one.id })).result).toMatchObject({
    body: { text: "One" },
    rev: 1,
  });
  expect((await callListBoards(session)).result?.boards.map((board) => board.title)).toContain(
    "Writable target",
  );

  const off = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${garden.id}/settings`,
    { method: "PUT", body: { read_only: false } },
  );
  expect(off.status).toBe(200);
  expect(off.body.settings.read_only).toBe(false);
  const writeAfterOff = await callTool<WriteNodesResult>(session, "create_nodes", {
    board_id: map.id,
    nodes: [{ kind: "sticky", body: { text: "After off" } }],
  });
  expect(writeAfterOff.isError).toBe(false);
  const updateAfterOff = await callTool<WriteNodesResult>(session, "update_nodes", {
    nodes: [{ id: one.id, patch: { body: { text: "Editable" } }, expected_rev: 1 }],
  });
  expect(updateAfterOff.isError).toBe(false);
  expect(updateAfterOff.result?.cards[0]).toMatchObject({ body: { text: "Editable" }, rev: 2 });
});

test("create_garden creates only inside the MCP project scope and reads never create Gardens", async () => {
  const projectDir = path.join(ws.root, "project");
  const siblingDir = path.join(ws.root, "sibling");
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(siblingDir, { recursive: true });
  session = await connectMcp(ws, { cwd: projectDir });

  const readBefore = await callListBoards(session);
  expect(readBefore.isError).toBe(true);
  expect(readBefore.error?.code).toBe("not_found");
  expect(existsSync(path.join(projectDir, ".atrium"))).toBe(false);

  const created = await callCreateGarden(session, { path: "app", name: "App Garden" });
  expect(created.isError).toBe(false);
  expect(created.result).toMatchObject({
    ok: true,
    created: true,
    garden: {
      name: "App Garden",
      path: path.join(realpathSync(projectDir), "app"),
    },
  });
  const garden = created.result?.garden;
  if (!garden) throw new Error("Expected created garden");
  expect(created.result?.boards.map((board) => board.space).sort()).toEqual(["inbox", "map"]);
  expect(ws.registry().gardens.some((item) => item.id === garden.id)).toBe(true);
  expect(existsSync(path.join(garden.path, ".atrium", "atrium.sqlite"))).toBe(true);
  expect(readFileSync(path.join(garden.path, ".atrium", ".gitignore"), "utf8")).toBe("*\n");
  expect(existsSync(path.join(garden.path, "AGENTS.md"))).toBe(false);
  expect(existsSync(path.join(garden.path, ".gitignore"))).toBe(false);
  expect(existsSync(path.join(projectDir, ".atrium"))).toBe(false);

  const listedAfter = await callListBoards(session, { garden_id: garden.id });
  expect(listedAfter.isError).toBe(false);
  expect(listedAfter.result?.garden.id).toBe(garden.id);
  expect(listedAfter.result?.boards).toHaveLength(2);
  const stillNoReadCreate = await callListBoards(session);
  expect(stillNoReadCreate.isError).toBe(true);
  expect(existsSync(path.join(projectDir, ".atrium"))).toBe(false);

  symlinkSync(siblingDir, path.join(projectDir, "link"));
  const escapedTarget = path.join(ws.root, "escaped-target");
  symlinkSync(escapedTarget, path.join(projectDir, "dangling"));
  writeFileSync(path.join(projectDir, "note.txt"), "not a folder");
  const forbiddenPaths = [
    "../sibling",
    path.join(ws.root, "sibling"),
    "link",
    "dangling",
    "app/../../sibling",
  ];
  for (const rawPath of forbiddenPaths) {
    const response = await callCreateGarden(session, { path: rawPath });
    expect(response.isError, `${rawPath}: isError`).toBe(true);
    expect(response.error?.code, `${rawPath}: code`).toBe("forbidden");
  }
  expect(existsSync(path.join(siblingDir, ".atrium"))).toBe(false);
  expect(existsSync(escapedTarget)).toBe(false);
  const filePath = await callCreateGarden(session, { path: "note.txt" });
  expect(filePath.isError).toBe(true);
  expect(filePath.error?.code).toBe("invalid");
  const blankPath = await callCreateGarden(session, { path: "  " });
  expect(blankPath.isError).toBe(true);
  expect(blankPath.error?.code).toBe("invalid");

  const alpha = ws.initGarden("alpha");
  const nested = path.join(alpha.dir, "src", "deep");
  mkdirSync(nested, { recursive: true });
  const nestedSession = await connectMcp(ws, { cwd: nested });
  extraSessions.push(nestedSession);
  const outsideGarden = await callCreateGarden(nestedSession, { path: "../../.." });
  expect(outsideGarden.isError).toBe(true);
  expect(outsideGarden.error?.code).toBe("forbidden");
  const insideGarden = await callCreateGarden(nestedSession, {
    path: "../../tools",
    name: "Tools",
  });
  expect(insideGarden.isError).toBe(false);
  expect(insideGarden.result?.created).toBe(true);
  expect(insideGarden.result?.garden.path).toBe(path.join(realpathSync(alpha.dir), "tools"));
});
