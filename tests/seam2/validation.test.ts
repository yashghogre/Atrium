import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type ChangesResult,
  callAddDiagramNodes,
  callCreateBoard,
  callCreateDiagram,
  callCreateEdges,
  callListBoards,
  callTool,
  callValidateBoard,
  connectMcp,
  type McpSession,
  type ValidationResultView,
} from "../helpers/mcp";
import { type GardenFixture, TestWorkspace } from "../helpers/workspace";

setDefaultTimeout(25_000);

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

function listFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full));
    else files.push(full);
  }
  return files.sort();
}

function withDb<T>(garden: GardenFixture, fn: (db: Database) => T): T {
  const db = new Database(garden.dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function runGit(
  cwd: string,
  args: string[],
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function initGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const args of [
    ["init", "--quiet"],
    ["config", "user.email", "atrium@example.com"],
    ["config", "user.name", "Atrium Test"],
    ["config", "commit.gpgsign", "false"],
  ]) {
    const result = runGit(dir, args as string[]);
    if (result.status !== 0) throw new Error(result.stderr);
  }
}

function gitCommit(dir: string, message: string): string {
  const add = runGit(dir, ["add", "-A"]);
  if (add.status !== 0) throw new Error(add.stderr);
  const commit = runGit(dir, ["commit", "--quiet", "-m", message]);
  if (commit.status !== 0) throw new Error(commit.stderr);
  const sha = runGit(dir, ["rev-parse", "HEAD"]);
  if (sha.status !== 0) throw new Error(sha.stderr);
  return sha.stdout.trim();
}

interface BoardRef {
  id: string;
  space: string;
  type: string;
  title: string;
}

async function mapBoard(session: McpSession, gardenId?: string): Promise<BoardRef> {
  const args = gardenId === undefined ? {} : { garden_id: gardenId };
  const boards = await callListBoards(session, args);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map;
}

async function createCards(
  session: McpSession,
  boardId: string,
  cards: Array<Record<string, unknown>>,
  gardenId?: string,
): Promise<Array<{ id: string; rev: number }>> {
  const args: Record<string, unknown> = { board_id: boardId, nodes: cards };
  if (gardenId !== undefined) args.garden_id = gardenId;
  const outcome = await callTool<{ cards: Array<{ id: string; rev: number }> }>(
    session,
    "create_nodes",
    args,
  );
  if (outcome.isError) throw new Error(`create_nodes failed: ${JSON.stringify(outcome.error)}`);
  return outcome.result?.cards ?? [];
}

async function boardState(session: McpSession, garden: GardenFixture) {
  const boards = await callListBoards(session);
  const changes = await callTool<ChangesResult>(session, "changes_since", {});
  return {
    registry: ws.registry(),
    files: listFiles(garden.dir),
    boards: boards.result?.boards.map((board) => [board.id, board.rev, board.card_count]),
    latest_rev: changes.result?.latest_rev,
    change_count: changes.result?.changes.length,
  };
}

test("validate_board is clean, stable, read-only and works in read-only Gardens", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  mkdirSync(path.join(garden.dir, "docs"), { recursive: true });
  writeFileSync(path.join(garden.dir, "docs", "spec.md"), "# Spec\n");
  const map = await mapBoard(session);

  const cards = await createCards(session, map.id, [
    { kind: "note", body: { text: "Spec" }, source_paths: ["docs/spec.md"] },
    { kind: "note", body: { text: "Other" } },
  ]);
  const a = cards[0];
  const b = cards[1];
  if (!a || !b) throw new Error("Expected cards");
  const edge = await callCreateEdges(session, {
    board_id: map.id,
    edges: [{ from_id: a.id, to_id: b.id, label: "relates" }],
  });
  expect(edge.isError).toBe(false);

  const diagram = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "architecture",
    title: "Clean",
  });
  const diagramId = diagram.result?.diagram_id;
  if (!diagramId) throw new Error("Expected diagram id");
  const added = await callAddDiagramNodes(session, {
    diagram_id: diagramId,
    expected_rev: 1,
    nodes: [
      { id: "g1", kind: "group", label: "Group", x: 20, y: 20, w: 460, h: 260 },
      { id: "a", kind: "shape", shape: "box", label: "A", x: 50, y: 60, parentId: "g1" },
      { id: "b", kind: "shape", shape: "box", label: "B", x: 250, y: 60, parentId: "g1" },
      { id: "icon", kind: "icon", icon: "logos:postgres", label: "DB", x: 520, y: 60 },
    ],
  });
  expect(added.isError).toBe(false);

  // Warm the read path, then switch the Garden read-only and snapshot state.
  const warm = await callValidateBoard(session, { board_id: map.id });
  expect(warm.isError).toBe(false);
  const readOnly = await ws.api<{ settings: { read_only: boolean } }>(
    open,
    `/api/gardens/${garden.id}/settings`,
    { method: "PUT", body: { read_only: true } },
  );
  expect(readOnly.status).toBe(200);
  expect(readOnly.body.settings.read_only).toBe(true);
  const before = await boardState(session, garden);
  const cardBefore = await callTool<{ rev: number; updated_at: string }>(session, "get_node", {
    id: a.id,
  });

  const first = await callValidateBoard(session, { board_id: map.id });
  expect(first.isError).toBe(false);
  const second = await callValidateBoard(session, { board_id: map.id });
  expect(second.isError).toBe(false);
  expect(second.result).toEqual(first.result);
  expect(first.result).toMatchObject({
    garden: { id: garden.id, name: garden.name, path: garden.dir },
    board_id: map.id,
    ok: true,
    findings: [],
    summary: {
      total: 0,
      errors: 0,
      warnings: 0,
      by_code: {
        broken_edge: 0,
        broken_diagram_edge: 0,
        missing_icon: 0,
        missing_shape: 0,
        dangling_source_path: 0,
        stale_verified_commit: 0,
        layout_overlap: 0,
      },
    },
  });

  expect(await boardState(session, garden)).toEqual(before);
  const cardAfter = await callTool<{ rev: number; updated_at: string }>(session, "get_node", {
    id: a.id,
  });
  expect(cardAfter.result).toMatchObject({
    rev: cardBefore.result?.rev,
    updated_at: cardBefore.result?.updated_at,
  });
});

test("validate_board reports broken Card edges and broken diagram edges deterministically", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = await mapBoard(session);
  const cards = await createCards(session, map.id, [
    { kind: "sticky", body: { text: "One" } },
    { kind: "sticky", body: { text: "Two" } },
  ]);
  const a = cards[0];
  if (!a) throw new Error("Expected card");
  const other = await callCreateBoard(session, {
    type: "plan",
    space: "work",
    title: "Other",
  });
  const otherBoard = other.result?.board;
  if (!otherBoard) throw new Error("Expected other board");
  const otherCards = await createCards(session, otherBoard.id, [
    { kind: "sticky", body: { text: "Other card" } },
  ]);
  const crossCard = otherCards[0];
  if (!crossCard) throw new Error("Expected other card");
  const diagram = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "flowchart",
    title: "Broken edges",
  });
  const diagramId = diagram.result?.diagram_id;
  const diagramCardId = diagram.result?.card_id;
  if (!diagramId || !diagramCardId) throw new Error("Expected diagram");

  withDb(garden, (db) => {
    db.exec("PRAGMA foreign_keys = OFF");
    const insertEdge = db.query(
      `INSERT INTO edges (id, board_id, from_id, to_id, label, style_json, meta_json, rev)
       VALUES (?, ?, ?, ?, NULL, '{}', '{}', 1)`,
    );
    insertEdge.run("edge-dangling", map.id, a.id, "missing-card");
    insertEdge.run("edge-cross", map.id, a.id, crossCard.id);
    const graph = {
      nodes: [
        { id: "n1", kind: "shape", shape: "box", label: "A", x: 40, y: 40, w: 140, h: 52 },
        { id: "g1", kind: "group", label: "G", x: 240, y: 40, w: 200, h: 120 },
      ],
      edges: [
        {
          id: "e-missing",
          from: "n1",
          to: "ghost",
          label: "",
          style: "solid",
          arrow: "forward",
          routing: "elbow",
        },
        {
          id: "e-group",
          from: "n1",
          to: "g1",
          label: "",
          style: "solid",
          arrow: "forward",
          routing: "elbow",
        },
        {
          id: "e-self",
          from: "n1",
          to: "n1",
          label: "",
          style: "solid",
          arrow: "forward",
          routing: "elbow",
        },
      ],
    };
    db.query("UPDATE diagrams SET graph_json = ? WHERE id = ?").run(
      JSON.stringify(graph),
      diagramId,
    );
  });

  const before = await boardState(session, garden);
  const graphBefore = withDb(garden, (db) => {
    const row = db
      .query<{ graph_json: string }, [string]>("SELECT graph_json FROM diagrams WHERE id = ?")
      .get(diagramId);
    return row?.graph_json;
  });

  const first = await callValidateBoard(session, { board_id: map.id });
  expect(first.isError).toBe(false);
  const second = await callValidateBoard(session, { board_id: map.id });
  expect(second.result).toEqual(first.result);
  const result = first.result as ValidationResultView;
  expect(result.ok).toBe(false);
  expect(result.findings.map((finding) => finding.code)).toEqual([
    "broken_diagram_edge",
    "broken_diagram_edge",
    "broken_diagram_edge",
    "broken_edge",
    "broken_edge",
  ]);
  expect(result.findings.map((finding) => finding.edge_id)).toEqual([
    "e-group",
    "e-missing",
    "e-self",
    "edge-cross",
    "edge-dangling",
  ]);
  expect(result.findings[0]).toMatchObject({
    code: "broken_diagram_edge",
    severity: "error",
    board_id: map.id,
    card_id: diagramCardId,
    diagram_id: diagramId,
    edge_id: "e-group",
    details: {
      from: "n1",
      to: "g1",
      problems: ["non_connectable_to"],
    },
  });
  expect(result.findings[1]).toMatchObject({
    code: "broken_diagram_edge",
    edge_id: "e-missing",
    details: { from: "n1", to: "ghost", problems: ["missing_to_node"] },
  });
  expect(result.findings[2]).toMatchObject({
    code: "broken_diagram_edge",
    edge_id: "e-self",
    details: { from: "n1", to: "n1", problems: ["self_loop"] },
  });
  expect(result.findings[3]).toMatchObject({
    code: "broken_edge",
    severity: "error",
    board_id: map.id,
    edge_id: "edge-cross",
    details: { from_id: a.id, to_id: crossCard.id, problems: ["cross_board_to_endpoint"] },
  });
  expect(result.findings[4]).toMatchObject({
    code: "broken_edge",
    edge_id: "edge-dangling",
    details: { from_id: a.id, to_id: "missing-card", problems: ["missing_to_endpoint"] },
  });
  expect(result.summary).toEqual({
    total: 5,
    errors: 5,
    warnings: 0,
    by_code: {
      broken_edge: 2,
      broken_diagram_edge: 3,
      missing_icon: 0,
      missing_shape: 0,
      dangling_source_path: 0,
      stale_verified_commit: 0,
      layout_overlap: 0,
    },
  });

  expect(await boardState(session, garden)).toEqual(before);
  const graphAfter = withDb(garden, (db) => {
    const row = db
      .query<{ graph_json: string }, [string]>("SELECT graph_json FROM diagrams WHERE id = ?")
      .get(diagramId);
    return row?.graph_json;
  });
  expect(graphAfter).toBe(graphBefore);
});

test("validate_board reports missing icons and missing or unknown shapes", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = await mapBoard(session);
  const diagram = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "architecture",
    title: "Vocabulary problems",
  });
  const diagramId = diagram.result?.diagram_id;
  const diagramCardId = diagram.result?.card_id;
  if (!diagramId || !diagramCardId) throw new Error("Expected diagram");

  withDb(garden, (db) => {
    db.query(
      `INSERT INTO custom_icons (id, name, svg, view_box, created_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(
      "mine",
      "Mine",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>',
      "0 0 24 24",
      "2026-01-01T00:00:00.000Z",
    );
    const graph = {
      nodes: [
        { id: "icon-missing", kind: "icon", label: "No icon", x: 40, y: 40, w: 124, h: 104 },
        {
          id: "icon-unknown",
          kind: "icon",
          icon: "logos:not-in-catalog",
          label: "Unknown",
          x: 200,
          y: 40,
          w: 124,
          h: 104,
        },
        {
          id: "icon-custom-missing",
          kind: "icon",
          icon: "custom:absent",
          label: "Gone",
          x: 360,
          y: 40,
          w: 124,
          h: 104,
        },
        {
          id: "icon-ok",
          kind: "icon",
          icon: "logos:postgres",
          label: "PG",
          x: 520,
          y: 40,
          w: 124,
          h: 104,
        },
        {
          id: "icon-custom-ok",
          kind: "icon",
          icon: "custom:mine",
          label: "Mine",
          x: 680,
          y: 40,
          w: 124,
          h: 104,
        },
        { id: "shape-missing", kind: "shape", label: "No shape", x: 40, y: 200, w: 140, h: 52 },
        {
          id: "shape-unknown",
          kind: "shape",
          shape: "hexagon",
          label: "Hex",
          x: 200,
          y: 200,
          w: 140,
          h: 52,
        },
        {
          id: "shape-ok",
          kind: "shape",
          shape: "cylinder",
          label: "DB",
          x: 360,
          y: 200,
          w: 132,
          h: 68,
        },
      ],
      edges: [],
    };
    db.query("UPDATE diagrams SET graph_json = ? WHERE id = ?").run(
      JSON.stringify(graph),
      diagramId,
    );
  });

  const first = await callValidateBoard(session, { board_id: map.id });
  expect(first.isError).toBe(false);
  const second = await callValidateBoard(session, { board_id: map.id });
  expect(second.result).toEqual(first.result);
  const result = first.result as ValidationResultView;
  expect(result.findings.map((finding) => [finding.code, finding.element_id])).toEqual([
    ["missing_icon", "icon-custom-missing"],
    ["missing_icon", "icon-missing"],
    ["missing_icon", "icon-unknown"],
    ["missing_shape", "shape-missing"],
    ["missing_shape", "shape-unknown"],
  ]);
  for (const finding of result.findings) {
    expect(finding).toMatchObject({
      severity: "error",
      board_id: map.id,
      card_id: diagramCardId,
      diagram_id: diagramId,
    });
  }
  expect(result.findings[0]).toMatchObject({
    details: { reason: "unknown", icon: "custom:absent" },
  });
  expect(result.findings[1]).toMatchObject({ details: { reason: "missing" } });
  expect(result.findings[2]).toMatchObject({
    details: { reason: "unknown", icon: "logos:not-in-catalog" },
  });
  expect(result.findings[3]).toMatchObject({ details: { reason: "missing" } });
  expect(result.findings[4]).toMatchObject({
    details: { reason: "unknown", shape: "hexagon" },
  });
  expect(result.summary).toMatchObject({
    total: 5,
    errors: 5,
    warnings: 0,
    by_code: { missing_icon: 3, missing_shape: 2 },
  });
});

test("validate_board reports dangling source paths relative to the Garden folder", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = await mapBoard(session);
  mkdirSync(path.join(garden.dir, "docs"), { recursive: true });
  writeFileSync(path.join(garden.dir, "docs", "guide.md"), "# Guide\n");
  symlinkSync("guide.md", path.join(garden.dir, "docs", "ok-link.md"));
  symlinkSync("nowhere.md", path.join(garden.dir, "docs", "broken-link.md"));
  const absoluteExisting = path.join(garden.dir, "docs", "guide.md");
  const absoluteMissing = path.join(ws.root, "outside-missing.md");

  const cards = await createCards(session, map.id, [
    { kind: "source", body: { text: "Real" }, source_paths: ["docs/guide.md"] },
    {
      kind: "source",
      body: { text: "Normalized missing" },
      source_paths: ["./docs/../docs/missing.md"],
    },
    { kind: "source", body: { text: "Absolute real" }, source_paths: [absoluteExisting] },
    { kind: "source", body: { text: "Symlink real" }, source_paths: ["docs/ok-link.md"] },
    { kind: "source", body: { text: "Symlink broken" }, source_paths: ["docs/broken-link.md"] },
    { kind: "source", body: { text: "Nested missing" }, source_paths: ["src/missing.ts"] },
    { kind: "source", body: { text: "Absolute missing" }, source_paths: [absoluteMissing] },
  ]);
  const [real, normalized, absoluteReal, symlinkOk, symlinkBroken, nested, absoluteOut] = cards;
  if (
    !real ||
    !normalized ||
    !absoluteReal ||
    !symlinkOk ||
    !symlinkBroken ||
    !nested ||
    !absoluteOut
  ) {
    throw new Error("Expected cards");
  }

  const first = await callValidateBoard(session, { board_id: map.id });
  expect(first.isError).toBe(false);
  const second = await callValidateBoard(session, { board_id: map.id });
  expect(second.result).toEqual(first.result);
  const result = first.result as ValidationResultView;
  expect(result.findings.map((finding) => finding.code)).toEqual([
    "dangling_source_path",
    "dangling_source_path",
    "dangling_source_path",
    "dangling_source_path",
  ]);
  expect(result.findings.every((finding) => finding.severity === "error")).toBe(true);
  expect(result.findings.every((finding) => finding.board_id === map.id)).toBe(true);
  const byCard = new Map(result.findings.map((finding) => [finding.card_id, finding]));
  for (const clean of [real, absoluteReal, symlinkOk]) {
    expect(byCard.has(clean.id), `card ${clean.id} is clean`).toBe(false);
  }
  expect(byCard.get(normalized.id)).toMatchObject({
    code: "dangling_source_path",
    card_id: normalized.id,
    path: "docs/missing.md",
    details: { source_path: "./docs/../docs/missing.md" },
  });
  expect(byCard.get(symlinkBroken.id)).toMatchObject({
    path: "docs/broken-link.md",
    details: { source_path: "docs/broken-link.md" },
  });
  expect(byCard.get(nested.id)).toMatchObject({
    path: "src/missing.ts",
    details: { source_path: "src/missing.ts" },
  });
  expect(byCard.get(absoluteOut.id)).toMatchObject({
    path: absoluteMissing,
    details: { source_path: absoluteMissing },
  });
  expect(result.ok).toBe(false);
  expect(result.summary).toMatchObject({
    total: 4,
    errors: 4,
    warnings: 0,
    by_code: { dangling_source_path: 4 },
  });
});

test("validate_board reports stale verified commits for changed paths and invalid commits", async () => {
  const repoDir = path.join(ws.root, "project");
  initGitRepo(repoDir);
  const garden = ws.initGarden("alpha", repoDir);
  mkdirSync(path.join(repoDir, "src"), { recursive: true });
  mkdirSync(path.join(repoDir, "docs"), { recursive: true });
  writeFileSync(path.join(repoDir, "src", "feature.ts"), "export const feature = 1;\n");
  writeFileSync(path.join(repoDir, "docs", "adr.md"), "# ADR\nStatus: accepted\n");
  writeFileSync(path.join(repoDir, "stable.txt"), "stable\n");
  writeFileSync(path.join(repoDir, "unrelated.txt"), "one\n");
  const firstCommit = gitCommit(repoDir, "initial commit");

  session = await connectMcp(ws, { cwd: garden.dir });
  const map = await mapBoard(session);
  const cards = await createCards(session, map.id, [
    {
      kind: "source",
      body: { text: "Feature" },
      source_paths: ["src/feature.ts"],
      verified_commit: firstCommit,
    },
    {
      kind: "source",
      body: { text: "ADR" },
      source_paths: ["docs/adr.md"],
      verified_commit: firstCommit,
    },
    {
      kind: "source",
      body: { text: "Stable" },
      source_paths: ["stable.txt"],
      verified_commit: firstCommit,
    },
    {
      kind: "source",
      body: { text: "Dangling" },
      source_paths: ["docs/missing.md"],
      verified_commit: firstCommit,
    },
    {
      kind: "source",
      body: { text: "Invalid" },
      source_paths: ["stable.txt"],
      verified_commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    },
    {
      kind: "source",
      body: { text: "Dash" },
      source_paths: ["stable.txt"],
      verified_commit: "-not-a-commit",
    },
  ]);
  const [featureCard, adrCard, stableCard, danglingCard, invalidCard, dashCard] = cards;
  if (!featureCard || !adrCard || !stableCard || !danglingCard || !invalidCard || !dashCard) {
    throw new Error("Expected cards");
  }

  const staleFor = (result: ValidationResultView | undefined, cardId: string) =>
    (result?.findings ?? []).filter(
      (finding) => finding.code === "stale_verified_commit" && finding.card_id === cardId,
    );

  const first = await callValidateBoard(session, { board_id: map.id });
  expect(first.isError).toBe(false);
  const firstResult = first.result as ValidationResultView;
  for (const clean of [featureCard, adrCard, stableCard, danglingCard]) {
    expect(staleFor(firstResult, clean.id)).toEqual([]);
  }
  expect(firstResult.findings.filter((f) => f.code === "dangling_source_path")).toEqual([
    expect.objectContaining({
      card_id: danglingCard.id,
      path: "docs/missing.md",
    }),
  ]);
  expect(staleFor(firstResult, invalidCard.id)).toEqual([
    expect.objectContaining({
      code: "stale_verified_commit",
      severity: "error",
      board_id: map.id,
      card_id: invalidCard.id,
      commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      details: { reason: "invalid_commit" },
    }),
  ]);
  expect(staleFor(firstResult, invalidCard.id)[0]?.path).toBeUndefined();
  expect(staleFor(firstResult, dashCard.id)).toEqual([
    expect.objectContaining({
      card_id: dashCard.id,
      commit: "-not-a-commit",
      details: { reason: "invalid_commit" },
    }),
  ]);

  writeFileSync(path.join(repoDir, "unrelated.txt"), "two\n");
  gitCommit(repoDir, "unrelated change");
  const afterUnrelated = await callValidateBoard(session, { board_id: map.id });
  expect(afterUnrelated.isError).toBe(false);
  for (const clean of [featureCard, adrCard, stableCard]) {
    expect(staleFor(afterUnrelated.result, clean.id)).toEqual([]);
  }

  writeFileSync(path.join(repoDir, "src", "feature.ts"), "export const feature = 2;\n");
  const afterWorkingChange = await callValidateBoard(session, { board_id: map.id });
  expect(afterWorkingChange.isError).toBe(false);
  expect(staleFor(afterWorkingChange.result, featureCard.id)).toEqual([
    expect.objectContaining({
      code: "stale_verified_commit",
      severity: "error",
      board_id: map.id,
      card_id: featureCard.id,
      path: "src/feature.ts",
      commit: firstCommit,
      details: { reason: "path_changed", source_path: "src/feature.ts" },
    }),
  ]);
  expect(staleFor(afterWorkingChange.result, adrCard.id)).toEqual([]);
  expect(staleFor(afterWorkingChange.result, stableCard.id)).toEqual([]);

  writeFileSync(path.join(repoDir, "docs", "adr.md"), "# ADR\nStatus: superseded\n");
  const adrAdd = runGit(repoDir, ["add", "docs/adr.md"]);
  expect(adrAdd.status).toBe(0);
  const adrCommit = runGit(repoDir, ["commit", "--quiet", "-m", "update adr"]);
  expect(adrCommit.status).toBe(0);
  const final = await callValidateBoard(session, { board_id: map.id });
  expect(final.isError).toBe(false);
  expect(staleFor(final.result, adrCard.id)).toEqual([
    expect.objectContaining({
      card_id: adrCard.id,
      path: "docs/adr.md",
      commit: firstCommit,
      details: { reason: "path_changed", source_path: "docs/adr.md" },
    }),
  ]);
  expect(staleFor(final.result, featureCard.id)).toHaveLength(1);
  expect(staleFor(final.result, stableCard.id)).toEqual([]);
  expect(staleFor(final.result, danglingCard.id)).toEqual([]);
  expect(staleFor(final.result, invalidCard.id)).toHaveLength(1);
  expect(staleFor(final.result, dashCard.id)).toHaveLength(1);
  const rerun = await callValidateBoard(session, { board_id: map.id });
  expect(rerun.result).toEqual(final.result);

  // A Garden outside any git repository reports stale rather than guessing.
  const beta = ws.initGarden("beta");
  writeFileSync(path.join(beta.dir, "wiki.md"), "# Wiki\n");
  const betaMap = await mapBoard(session, beta.id);
  const betaCards = await createCards(
    session,
    betaMap.id,
    [
      {
        kind: "source",
        body: { text: "Wiki" },
        source_paths: ["wiki.md"],
        verified_commit: firstCommit,
      },
    ],
    beta.id,
  );
  const betaCard = betaCards[0];
  if (!betaCard) throw new Error("Expected beta card");
  const betaResult = await callValidateBoard(session, {
    board_id: betaMap.id,
    garden_id: beta.id,
  });
  expect(betaResult.isError).toBe(false);
  expect(betaResult.result).toMatchObject({
    garden: { id: beta.id, name: beta.name, path: beta.dir },
    board_id: betaMap.id,
    ok: false,
    findings: [
      {
        code: "stale_verified_commit",
        severity: "error",
        board_id: betaMap.id,
        card_id: betaCard.id,
        commit: firstCommit,
        details: { reason: "not_a_git_repository" },
      },
    ],
  });
  expect(betaResult.result?.findings[0]?.path).toBeUndefined();
});

test("validate_board reports layout overlap warnings only for overlapping siblings", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, { cwd: garden.dir });
  const map = await mapBoard(session);
  const diagram = await callCreateDiagram(session, {
    board_id: map.id,
    diagram_type: "architecture",
    title: "Overlaps",
  });
  const diagramId = diagram.result?.diagram_id;
  const diagramCardId = diagram.result?.card_id;
  if (!diagramId || !diagramCardId) throw new Error("Expected diagram");
  const added = await callAddDiagramNodes(session, {
    diagram_id: diagramId,
    expected_rev: 1,
    nodes: [
      { id: "g1", kind: "group", label: "Group", x: 20, y: 20, w: 500, h: 320 },
      {
        id: "a",
        kind: "shape",
        shape: "box",
        label: "A",
        x: 40,
        y: 40,
        w: 140,
        h: 52,
        parentId: "g1",
      },
      {
        id: "b",
        kind: "shape",
        shape: "box",
        label: "B",
        x: 100,
        y: 60,
        w: 140,
        h: 52,
        parentId: "g1",
      },
      {
        id: "c",
        kind: "shape",
        shape: "box",
        label: "C",
        x: 300,
        y: 60,
        w: 140,
        h: 52,
        parentId: "g1",
      },
      {
        id: "f",
        kind: "shape",
        shape: "box",
        label: "F",
        x: 440,
        y: 60,
        w: 140,
        h: 52,
        parentId: "g1",
      },
      { id: "e", kind: "shape", shape: "box", label: "E", x: 20, y: 340, w: 140, h: 52 },
      { id: "g2", kind: "group", label: "Right", x: 660, y: 20, w: 300, h: 200 },
      {
        id: "d",
        kind: "shape",
        shape: "box",
        label: "D",
        x: 680,
        y: 40,
        w: 140,
        h: 52,
        parentId: "g2",
      },
    ],
  });
  expect(added.isError).toBe(false);

  const first = await callValidateBoard(session, { board_id: map.id });
  expect(first.isError).toBe(false);
  const second = await callValidateBoard(session, { board_id: map.id });
  expect(second.result).toEqual(first.result);
  const result = first.result as ValidationResultView;
  expect(result.findings).toEqual([
    expect.objectContaining({
      code: "layout_overlap",
      severity: "warning",
      board_id: map.id,
      card_id: diagramCardId,
      diagram_id: diagramId,
      element_id: "a",
      details: { node_ids: ["a", "b"] },
    }),
  ]);
  expect(result.ok).toBe(false);
  expect(result.summary).toEqual({
    total: 1,
    errors: 0,
    warnings: 1,
    by_code: {
      broken_edge: 0,
      broken_diagram_edge: 0,
      missing_icon: 0,
      missing_shape: 0,
      dangling_source_path: 0,
      stale_verified_commit: 0,
      layout_overlap: 1,
    },
  });
});

test("validate_board enforces Garden scope and returns structured errors", async () => {
  const alpha = ws.initGarden("alpha");
  const beta = ws.initGarden("beta");
  session = await connectMcp(ws, { cwd: alpha.dir });
  const alphaMap = await mapBoard(session);
  const betaMap = await mapBoard(session, beta.id);

  const own = await callValidateBoard(session, { board_id: alphaMap.id });
  expect(own.isError).toBe(false);
  expect(own.result).toMatchObject({
    garden: { id: alpha.id, name: alpha.name, path: alpha.dir },
    board_id: alphaMap.id,
    ok: true,
    findings: [],
  });

  const scoped = await callValidateBoard(session, { board_id: betaMap.id, garden_id: beta.id });
  expect(scoped.isError).toBe(false);
  expect(scoped.result).toMatchObject({
    garden: { id: beta.id, name: beta.name, path: beta.dir },
    board_id: betaMap.id,
    ok: true,
    findings: [],
  });

  const wrongGarden = await callValidateBoard(session, { board_id: betaMap.id });
  expect(wrongGarden.isError).toBe(true);
  expect(wrongGarden.error?.code).toBe("not_found");

  const unknownGarden = await callValidateBoard(session, {
    board_id: betaMap.id,
    garden_id: "not-a-garden",
  });
  expect(unknownGarden.isError).toBe(true);
  expect(unknownGarden.error?.code).toBe("not_found");

  const unknownBoard = await callValidateBoard(session, { board_id: "missing-board" });
  expect(unknownBoard.isError).toBe(true);
  expect(unknownBoard.error?.code).toBe("not_found");
  expect(unknownBoard.error?.message).toContain("missing-board");
});
