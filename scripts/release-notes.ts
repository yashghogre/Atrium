#!/usr/bin/env bun
/**
 * Generate release notes from conventional commits between the previous v* tag
 * and the release tag. Squash-merged pull requests keep conventional titles, so
 * their subjects feed the same sections.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { defaultRepo, requireRepo, requireTag, TAG_RE } from "./lib/release-config";
import { run } from "./lib/run";

const USAGE =
  "Usage: bun run scripts/release-notes.ts --tag <vX.Y.Z> [--repo <owner/repo>] [--out <file>]";

interface Commit {
  hash: string;
  subject: string;
  type?: string;
  scope?: string;
  breaking?: boolean;
  description: string;
}

const SECTIONS: Array<{ id: string; title: string; types: string[] }> = [
  { id: "features", title: "Features", types: ["feat"] },
  { id: "fixes", title: "Bug Fixes", types: ["fix"] },
  { id: "performance", title: "Performance", types: ["perf"] },
  { id: "docs", title: "Documentation", types: ["docs"] },
  {
    id: "maintenance",
    title: "Maintenance",
    types: ["refactor", "test", "build", "ci", "chore", "style", "revert"],
  },
  { id: "other", title: "Other Changes", types: [] },
];

const KNOWN_TYPES = new Set(SECTIONS.flatMap((section) => section.types));
const CONVENTIONAL = /^([A-Za-z]+)(?:\(([^)]+)\))?(!)?:\s+(.+)$/;

interface Args {
  tag: string;
  repo: string;
  out?: string;
}

function parseArgs(argv: string[]): Args {
  const values: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    }
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}. ${USAGE}`);
    const value = argv[index + 1];
    if (value === undefined || value.trim() === "") {
      throw new Error(`Missing value for ${arg}. ${USAGE}`);
    }
    values[arg.slice(2)] = value.trim();
    index += 1;
  }
  for (const key of Object.keys(values)) {
    if (!["tag", "repo", "out"].includes(key)) {
      throw new Error(`Unknown option --${key}. ${USAGE}`);
    }
  }
  if (!values.tag) throw new Error(`--tag is required. ${USAGE}`);
  return {
    tag: requireTag(values.tag),
    repo: values.repo ? requireRepo(values.repo) : defaultRepo(),
    out: values.out,
  };
}

function parseCommit(hash: string, subject: string): Commit {
  const match = CONVENTIONAL.exec(subject);
  if (!match) return { hash, subject, description: subject };
  const type = (match[1] as string).toLowerCase();
  if (!KNOWN_TYPES.has(type)) return { hash, subject, description: subject };
  return {
    hash,
    subject,
    type,
    scope: match[2],
    breaking: Boolean(match[3]),
    description: match[4] as string,
  };
}

function commitLink(hash: string, repo: string): string {
  const short = hash.slice(0, 7);
  return `[${short}](https://github.com/${repo}/commit/${hash})`;
}

function formatCommit(commit: Commit, repo: string): string {
  if (!commit.type) {
    return `- ${commit.subject} (${commitLink(commit.hash, repo)})`;
  }
  const breaking = commit.breaking ? "**breaking:** " : "";
  const scope = commit.scope ? `**${commit.scope}:** ` : "";
  return `- ${breaking}${scope}${commit.description} (${commitLink(commit.hash, repo)})`;
}

function sectionFor(commit: Commit): string {
  return SECTIONS.find((section) => section.types.includes(commit.type ?? ""))?.id ?? "other";
}

function previousTag(tag: string): string | null {
  const merged = run("git", [
    "tag",
    "--merged",
    `${tag}^{commit}`,
    "--list",
    "v*",
    "--sort=-v:refname",
  ]);
  const tags = merged
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && line !== tag && TAG_RE.test(line));
  return tags[0] ?? null;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  run("git", ["rev-parse", "--verify", `${args.tag}^{commit}`]);
  const previous = previousTag(args.tag);
  const range = previous ? `${previous}..${args.tag}` : args.tag;
  const log = run("git", ["log", range, "--no-merges", "--format=%H%x09%s"]);
  const commits = log
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const tab = line.indexOf("\t");
      if (tab === -1) return parseCommit(line.trim(), line.trim());
      return parseCommit(line.slice(0, tab).trim(), line.slice(tab + 1).trim());
    });

  const groups = new Map<string, Commit[]>(SECTIONS.map((section) => [section.id, []]));
  for (const commit of commits) {
    groups.get(sectionFor(commit))?.push(commit);
  }

  const lines: string[] = [`# Atrium ${args.tag}`, ""];
  lines.push(previous ? `Changes since ${previous}.` : "First release.");
  lines.push("");
  for (const section of SECTIONS) {
    const items = groups.get(section.id) ?? [];
    if (items.length === 0) continue;
    lines.push(`## ${section.title}`, "");
    for (const commit of items) lines.push(formatCommit(commit, args.repo));
    lines.push("");
  }
  if (commits.length === 0) {
    lines.push("No user-facing changes.", "");
  }
  lines.push(
    previous
      ? `**Full Changelog**: https://github.com/${args.repo}/compare/${previous}...${args.tag}`
      : `**Full Changelog**: https://github.com/${args.repo}/commits/${args.tag}`,
  );
  const notes = `${lines.join("\n")}\n`;

  if (args.out) {
    const outPath = path.resolve(process.cwd(), args.out);
    writeFileSync(outPath, notes, "utf8");
    console.log(
      `Wrote ${args.out} (${commits.length} commits${previous ? ` since ${previous}` : ""})`,
    );
  } else {
    process.stdout.write(notes);
  }
}

try {
  main();
} catch (error) {
  console.error(`release-notes: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
