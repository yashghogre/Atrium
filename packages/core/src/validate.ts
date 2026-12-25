import type { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { NODE_SHAPES, type NodeShape, parseStoredGraph } from "./diagrams";
import { iconDataForNames } from "./icons";

/**
 * Deterministic, read-only Board validation.
 *
 * Rules (all findings are stable for an unchanged Garden; nothing is auto-fixed):
 * - broken_edge: a Card edge whose from_id or to_id Card is missing or on another Board.
 * - broken_diagram_edge: a diagram edge with a missing/non-connectable endpoint, a self-loop,
 *   or malformed from/to references.
 * - missing_icon: an icon node with no icon name, or an Iconify/custom icon not resolvable in
 *   the local icon catalog or this Garden's custom icons.
 * - missing_shape: a shape node with a missing or unknown shape name. Legacy rows whose kind
 *   is a canonical shape (or `cyl`/`doc`) are accepted; canonical NODE_SHAPES are box, diamond,
 *   pill, cylinder, document, cloud.
 * - dangling_source_path: a Card source path that does not exist relative to the Garden folder.
 *   Absolute paths are checked as given; symlinks are followed. Findings report a POSIX relative
 *   path when the target is inside the Garden, otherwise the stored reference.
 * - stale_verified_commit: a Card with a verified_commit where the Garden is not inside a git
 *   repository, the commit cannot be resolved, or an existing source path differs from its
 *   content at that commit (working tree vs commit, so unrelated newer commits are not flagged).
 *   Dangling paths are reported only as dangling_source_path. Changed paths produce one finding
 *   per path; invalid/missing commits produce one card-level finding.
 * - layout_overlap (warning): two sibling diagram nodes (neither is an ancestor of the other,
 *   so containers are ignored against their own children/descendants) whose axis-aligned
 *   bounding boxes overlap with positive width and height. Touching edges do not count.
 */

export const VALIDATION_CODES = [
  "broken_edge",
  "broken_diagram_edge",
  "missing_icon",
  "missing_shape",
  "dangling_source_path",
  "stale_verified_commit",
  "layout_overlap",
] as const;
export type ValidationCode = (typeof VALIDATION_CODES)[number];

export type ValidationSeverity = "error" | "warning";

export interface ValidationFinding {
  code: ValidationCode;
  severity: ValidationSeverity;
  message: string;
  board_id: string;
  card_id?: string;
  path?: string;
  edge_id?: string;
  diagram_id?: string;
  element_id?: string;
  commit?: string;
  details?: Record<string, unknown>;
}

export interface ValidationSummary {
  total: number;
  errors: number;
  warnings: number;
  by_code: Record<ValidationCode, number>;
}

export interface ValidationResult {
  ok: boolean;
  board_id: string;
  findings: ValidationFinding[];
  summary: ValidationSummary;
}

export type ValidationErrorCode = "invalid" | "not_found";

export class ValidationError extends Error {
  readonly code: ValidationErrorCode;

  constructor(code: ValidationErrorCode, message: string) {
    super(message);
    this.name = "ValidationError";
    this.code = code;
  }
}

function parseJsonObject(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Malformed stored JSON is treated as an empty object for validation.
  }
  return {};
}

function parseStringList(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // Malformed stored JSON is treated as an empty list.
  }
  return [];
}

interface RawGraphNode {
  id: string;
  raw: Record<string, unknown>;
}

interface RawGraphEdge {
  index: number;
  id: string | null;
  from: string | null;
  to: string | null;
}

function rawGraph(json: string): { nodes: RawGraphNode[]; edges: RawGraphEdge[] } {
  const graph = parseJsonObject(json);
  const rawNodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const rawEdges = Array.isArray(graph.edges) ? graph.edges : [];
  const nodes: RawGraphNode[] = [];
  for (const item of rawNodes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.id !== "string" || raw.id.length === 0) continue;
    nodes.push({ id: raw.id, raw });
  }
  const edges: RawGraphEdge[] = [];
  rawEdges.forEach((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      edges.push({ index, id: null, from: null, to: null });
      return;
    }
    const raw = item as Record<string, unknown>;
    edges.push({
      index,
      id: typeof raw.id === "string" && raw.id.length > 0 ? raw.id : null,
      from: typeof raw.from === "string" && raw.from.length > 0 ? raw.from : null,
      to: typeof raw.to === "string" && raw.to.length > 0 ? raw.to : null,
    });
  });
  return { nodes, edges };
}

type NodeCategory = "icon" | "shape" | "other";

function isKnownShapeName(value: string): value is NodeShape {
  return (NODE_SHAPES as readonly string[]).includes(value);
}

function isShapeAlias(value: string): boolean {
  return value === "cyl" || value === "doc";
}

function rawNodeCategory(raw: Record<string, unknown>): NodeCategory {
  const kind = typeof raw.kind === "string" ? raw.kind : undefined;
  if (kind === "group" || kind === "legend" || kind === "note") return "other";
  if (kind === "icon") return "icon";
  if (kind === "shape" || (kind !== undefined && (isKnownShapeName(kind) || isShapeAlias(kind)))) {
    return "shape";
  }
  const shape = typeof raw.shape === "string" ? raw.shape.trim() : "";
  if (shape.length > 0) return "shape";
  const icon = typeof raw.icon === "string" ? raw.icon.trim() : "";
  if (icon.length > 0) return "icon";
  return "shape";
}

function shapeIssue(
  raw: Record<string, unknown>,
): { reason: "missing" } | { reason: "unknown"; shape: string } | null {
  const kind = typeof raw.kind === "string" ? raw.kind : undefined;
  const shape = typeof raw.shape === "string" ? raw.shape.trim() : "";
  if (shape.length > 0) {
    if (isKnownShapeName(shape)) return null;
    return { reason: "unknown", shape };
  }
  if (kind !== undefined) {
    if (isKnownShapeName(kind) || isShapeAlias(kind)) return null;
    if (kind !== "shape") return { reason: "unknown", shape: kind };
  }
  return { reason: "missing" };
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function findingSortKey(finding: ValidationFinding): string {
  return JSON.stringify([
    finding.code,
    finding.board_id,
    finding.card_id ?? "",
    finding.diagram_id ?? "",
    finding.edge_id ?? "",
    finding.element_id ?? "",
    finding.path ?? "",
    finding.commit ?? "",
    finding.message,
    finding.details ?? null,
  ]);
}

function compareFindings(left: ValidationFinding, right: ValidationFinding): number {
  return compareText(findingSortKey(left), findingSortKey(right));
}

interface CardRow {
  id: string;
  source_paths_json: string;
  verified_commit: string | null;
}

interface CardEdgeRow {
  id: string;
  from_id: string | null;
  to_id: string | null;
  from_node_id: string | null;
  from_node_board: string | null;
  to_node_id: string | null;
  to_node_board: string | null;
}

interface DiagramRow {
  id: string;
  node_id: string;
  graph_json: string;
}

interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runGit(cwd: string, args: string[]): GitResult {
  const result = spawnSync("git", ["-C", cwd, "--no-optional-locks", ...args], {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });
  return {
    status: result.error ? null : result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
}

function safeCommitRef(commit: string): boolean {
  if (commit.length === 0 || commit.startsWith("-")) return false;
  for (let index = 0; index < commit.length; index += 1) {
    const code = commit.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function isInside(root: string, resolved: string): boolean {
  const relative = path.relative(root, resolved);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function relativeDisplay(root: string, resolved: string, stored: string): string {
  if (!isInside(root, resolved)) return stored;
  const relative = path.relative(root, resolved);
  if (relative === "") return ".";
  return relative.split(path.sep).join("/");
}

function ancestorSets(
  nodes: ReadonlyArray<{ id: string; parentId?: string }>,
): Map<string, Set<string>> {
  const parentById = new Map(nodes.map((node) => [node.id, node.parentId]));
  const cache = new Map<string, Set<string>>();
  const resolve = (id: string): Set<string> => {
    const cached = cache.get(id);
    if (cached) return cached;
    const ancestors = new Set<string>();
    const seen = new Set<string>([id]);
    let cursor = parentById.get(id);
    while (cursor && !seen.has(cursor)) {
      ancestors.add(cursor);
      seen.add(cursor);
      cursor = parentById.get(cursor);
    }
    cache.set(id, ancestors);
    return ancestors;
  };
  for (const node of nodes) resolve(node.id);
  return cache;
}

/** Validate one Board without modifying the Garden or any files. */
export function validateBoard(db: Database, gardenDir: string, boardId: string): ValidationResult {
  const board = db
    .query<{ id: string }, [string]>("SELECT id FROM boards WHERE id = ?")
    .get(boardId);
  if (!board) {
    throw new ValidationError("not_found", `Board ${boardId} was not found in this Garden.`);
  }
  const findings: ValidationFinding[] = [];
  const gardenRoot = existsSync(gardenDir) ? realpathSync(gardenDir) : path.resolve(gardenDir);
  const gitCache = new Map<string, GitResult>();
  const git = (cwd: string, args: string[]): GitResult => {
    const key = `${cwd}\u0000${args.join("\u0000")}`;
    const cached = gitCache.get(key);
    if (cached) return cached;
    const result = runGit(cwd, args);
    gitCache.set(key, result);
    return result;
  };

  const cards = db
    .query<CardRow, [string]>(
      "SELECT id, source_paths_json, verified_commit FROM nodes WHERE board_id = ? ORDER BY id ASC",
    )
    .all(boardId);

  const cardEdges = db
    .query<CardEdgeRow, [string]>(
      `SELECT e.id AS id, e.from_id AS from_id, e.to_id AS to_id,
              f.id AS from_node_id, f.board_id AS from_node_board,
              t.id AS to_node_id, t.board_id AS to_node_board
         FROM edges e
         LEFT JOIN nodes f ON f.id = e.from_id
         LEFT JOIN nodes t ON t.id = e.to_id
        WHERE e.board_id = ?
        ORDER BY e.id ASC`,
    )
    .all(boardId);

  for (const edge of cardEdges) {
    const problems: string[] = [];
    if (edge.from_node_id === null) problems.push("missing_from_endpoint");
    else if (edge.from_node_board !== boardId) problems.push("cross_board_from_endpoint");
    if (edge.to_node_id === null) problems.push("missing_to_endpoint");
    else if (edge.to_node_board !== boardId) problems.push("cross_board_to_endpoint");
    if (problems.length === 0) continue;
    findings.push({
      code: "broken_edge",
      severity: "error",
      message: `Card edge ${edge.id} has invalid endpoints (${problems.join(", ")}).`,
      board_id: boardId,
      edge_id: edge.id,
      details: { from_id: edge.from_id, to_id: edge.to_id, problems },
    });
  }

  const diagrams = db
    .query<DiagramRow, [string]>(
      `SELECT d.id AS id, d.node_id AS node_id, d.graph_json AS graph_json
         FROM diagrams d
         JOIN nodes n ON n.id = d.node_id
        WHERE n.board_id = ?
        ORDER BY d.id ASC`,
    )
    .all(boardId);

  for (const diagram of diagrams) {
    const raw = rawGraph(diagram.graph_json);
    const categories = new Map<string, NodeCategory>();
    for (const node of raw.nodes) {
      if (!categories.has(node.id)) categories.set(node.id, rawNodeCategory(node.raw));
    }

    const iconNodes: Array<{ id: string; icon: string }> = [];
    for (const node of raw.nodes) {
      const category = rawNodeCategory(node.raw);
      if (category === "icon") {
        const icon = typeof node.raw.icon === "string" ? node.raw.icon.trim() : "";
        iconNodes.push({ id: node.id, icon });
      } else if (category === "shape") {
        const issue = shapeIssue(node.raw);
        if (!issue) continue;
        findings.push({
          code: "missing_shape",
          severity: "error",
          message:
            issue.reason === "missing"
              ? `Shape node ${node.id} has no shape name.`
              : `Shape node ${node.id} uses unknown shape "${issue.shape}".`,
          board_id: boardId,
          card_id: diagram.node_id,
          diagram_id: diagram.id,
          element_id: node.id,
          details:
            issue.reason === "missing"
              ? { reason: "missing" }
              : { reason: "unknown", shape: issue.shape },
        });
      }
    }
    const iconNames = iconNodes.map((node) => node.icon).filter((name) => name.length > 0);
    const resolvedIcons = iconDataForNames(db, iconNames);
    for (const node of iconNodes) {
      if (node.icon.length === 0) {
        findings.push({
          code: "missing_icon",
          severity: "error",
          message: `Icon node ${node.id} has no icon name.`,
          board_id: boardId,
          card_id: diagram.node_id,
          diagram_id: diagram.id,
          element_id: node.id,
          details: { reason: "missing" },
        });
        continue;
      }
      if (Object.hasOwn(resolvedIcons, node.icon)) continue;
      findings.push({
        code: "missing_icon",
        severity: "error",
        message: `Icon "${node.icon}" on node ${node.id} is not in the local icon catalog or custom icons.`,
        board_id: boardId,
        card_id: diagram.node_id,
        diagram_id: diagram.id,
        element_id: node.id,
        details: { reason: "unknown", icon: node.icon },
      });
    }

    for (const edge of raw.edges) {
      const problems: string[] = [];
      if (edge.from === null) problems.push("missing_from");
      else if (!categories.has(edge.from)) problems.push("missing_from_node");
      else {
        const category = categories.get(edge.from);
        if (category !== "shape" && category !== "icon") problems.push("non_connectable_from");
      }
      if (edge.to === null) problems.push("missing_to");
      else if (!categories.has(edge.to)) problems.push("missing_to_node");
      else {
        const category = categories.get(edge.to);
        if (category !== "shape" && category !== "icon") problems.push("non_connectable_to");
      }
      if (edge.from !== null && edge.to !== null && edge.from === edge.to)
        problems.push("self_loop");
      if (problems.length === 0) continue;
      const label = edge.id ?? `#${edge.index}`;
      const finding: ValidationFinding = {
        code: "broken_diagram_edge",
        severity: "error",
        message: `Diagram edge ${label} has invalid references (${problems.join(", ")}).`,
        board_id: boardId,
        card_id: diagram.node_id,
        diagram_id: diagram.id,
        details: { index: edge.index, from: edge.from, to: edge.to, problems },
      };
      if (edge.id !== null) finding.edge_id = edge.id;
      findings.push(finding);
    }

    const graph = parseStoredGraph(diagram.graph_json);
    const layoutNodes = [...graph.nodes].sort(
      (left, right) => left.x - right.x || compareText(left.id, right.id),
    );
    const ancestors = ancestorSets(graph.nodes);
    for (let left = 0; left < layoutNodes.length; left += 1) {
      const a = layoutNodes[left] as (typeof layoutNodes)[number];
      const aRight = a.x + a.w;
      for (let right = left + 1; right < layoutNodes.length; right += 1) {
        const b = layoutNodes[right] as (typeof layoutNodes)[number];
        if (b.x >= aRight) break;
        if (ancestors.get(b.id)?.has(a.id) || ancestors.get(a.id)?.has(b.id)) continue;
        const overlapWidth = Math.min(aRight, b.x + b.w) - Math.max(a.x, b.x);
        const overlapHeight = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (overlapWidth <= 0 || overlapHeight <= 0) continue;
        findings.push({
          code: "layout_overlap",
          severity: "warning",
          message: `Diagram nodes ${a.id} and ${b.id} overlap.`,
          board_id: boardId,
          card_id: diagram.node_id,
          diagram_id: diagram.id,
          element_id: a.id,
          details: { node_ids: [a.id, b.id] },
        });
      }
    }
  }

  let repoRoot: string | null | undefined;
  const getRepoRoot = (): string | null => {
    if (repoRoot !== undefined) return repoRoot;
    const result = git(gardenRoot, ["rev-parse", "--show-toplevel"]);
    if (result.status !== 0 || result.stdout.trim().length === 0) {
      repoRoot = null;
      return repoRoot;
    }
    const toplevel = result.stdout.trim().split(/\r?\n/)[0] as string;
    try {
      repoRoot = realpathSync(toplevel);
    } catch {
      repoRoot = path.resolve(toplevel);
    }
    return repoRoot;
  };

  for (const card of cards) {
    const storedPaths = parseStringList(card.source_paths_json);
    const paths = [...new Set(storedPaths)];
    const resolvedPaths: Array<{
      stored: string;
      value: string;
      resolved: string;
      display: string;
      exists: boolean;
    }> = [];
    for (const stored of paths) {
      const value = stored.trim();
      if (value.length === 0) {
        resolvedPaths.push({ stored, value, resolved: gardenRoot, display: stored, exists: false });
        findings.push({
          code: "dangling_source_path",
          severity: "error",
          message: `Source path on card ${card.id} is empty.`,
          board_id: boardId,
          card_id: card.id,
          path: stored,
          details: { reason: "empty_path", source_path: stored },
        });
        continue;
      }
      const resolved = path.isAbsolute(value)
        ? path.resolve(value)
        : path.resolve(gardenRoot, value);
      const exists = existsSync(resolved);
      const display = relativeDisplay(gardenRoot, resolved, stored);
      resolvedPaths.push({ stored, value, resolved, display, exists });
      if (exists) continue;
      findings.push({
        code: "dangling_source_path",
        severity: "error",
        message: `Source path ${display} on card ${card.id} does not exist in the Garden folder.`,
        board_id: boardId,
        card_id: card.id,
        path: display,
        details: { source_path: stored },
      });
    }

    if (card.verified_commit === null) continue;
    const commit = card.verified_commit;
    if (!safeCommitRef(commit)) {
      findings.push({
        code: "stale_verified_commit",
        severity: "error",
        message: `Verified commit "${commit}" on card ${card.id} is not a valid commit reference.`,
        board_id: boardId,
        card_id: card.id,
        commit,
        details: { reason: "invalid_commit" },
      });
      continue;
    }
    const root = getRepoRoot();
    if (root === null) {
      findings.push({
        code: "stale_verified_commit",
        severity: "error",
        message: `Verified commit "${commit}" on card ${card.id} cannot be checked because the Garden folder is not inside a git repository.`,
        board_id: boardId,
        card_id: card.id,
        commit,
        details: { reason: "not_a_git_repository" },
      });
      continue;
    }
    const verify = git(root, ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
    const resolvedCommit = verify.stdout.trim();
    if (verify.status !== 0 || resolvedCommit.length === 0) {
      findings.push({
        code: "stale_verified_commit",
        severity: "error",
        message: `Verified commit "${commit}" on card ${card.id} is not a known commit in this repository.`,
        board_id: boardId,
        card_id: card.id,
        commit,
        details: { reason: "invalid_commit" },
      });
      continue;
    }
    if (paths.length === 0) {
      findings.push({
        code: "stale_verified_commit",
        severity: "error",
        message: `Verified commit "${commit}" on card ${card.id} has no source path to check.`,
        board_id: boardId,
        card_id: card.id,
        commit,
        details: { reason: "no_source_paths" },
      });
      continue;
    }
    for (const source of resolvedPaths) {
      if (!source.exists || source.value.length === 0) continue;
      if (!isInside(root, source.resolved)) {
        findings.push({
          code: "stale_verified_commit",
          severity: "error",
          message: `Source path ${source.display} on card ${card.id} is outside the git repository for verified commit "${commit}".`,
          board_id: boardId,
          card_id: card.id,
          path: source.display,
          commit,
          details: { reason: "path_outside_repository", source_path: source.stored },
        });
        continue;
      }
      const repoRelativeRaw = path.relative(root, source.resolved);
      const repoRelative = repoRelativeRaw === "" ? "" : repoRelativeRaw.split(path.sep).join("/");
      const spec = repoRelative === "" ? "." : repoRelative;
      const existsAtCommit =
        repoRelative === ""
          ? true
          : git(root, ["cat-file", "-e", `${resolvedCommit}:${repoRelative}`]).status === 0;
      if (!existsAtCommit) {
        findings.push({
          code: "stale_verified_commit",
          severity: "error",
          message: `Source path ${source.display} on card ${card.id} did not exist at verified commit "${commit}".`,
          board_id: boardId,
          card_id: card.id,
          path: source.display,
          commit,
          details: { reason: "path_changed", source_path: source.stored },
        });
        continue;
      }
      const diff = git(root, [
        "diff",
        "--quiet",
        "--no-ext-diff",
        "--no-textconv",
        resolvedCommit,
        "--",
        spec,
      ]);
      const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "--", spec]);
      const untrackedFiles = untracked.status === 0 && untracked.stdout.trim().length > 0;
      if (diff.status === 0 && !untrackedFiles) continue;
      if (diff.status !== 0 && diff.status !== 1) {
        findings.push({
          code: "stale_verified_commit",
          severity: "error",
          message: `Source path ${source.display} on card ${card.id} could not be compared with verified commit "${commit}".`,
          board_id: boardId,
          card_id: card.id,
          path: source.display,
          commit,
          details: { reason: "comparison_failed", source_path: source.stored },
        });
        continue;
      }
      findings.push({
        code: "stale_verified_commit",
        severity: "error",
        message: `Source path ${source.display} on card ${card.id} changed since verified commit "${commit}".`,
        board_id: boardId,
        card_id: card.id,
        path: source.display,
        commit,
        details: { reason: "path_changed", source_path: source.stored },
      });
    }
  }

  findings.sort(compareFindings);
  const byCode = {} as Record<ValidationCode, number>;
  for (const code of VALIDATION_CODES) byCode[code] = 0;
  let errors = 0;
  let warnings = 0;
  for (const finding of findings) {
    byCode[finding.code] += 1;
    if (finding.severity === "error") errors += 1;
    else warnings += 1;
  }
  return {
    ok: findings.length === 0,
    board_id: boardId,
    findings,
    summary: { total: findings.length, errors, warnings, by_code: byCode },
  };
}
