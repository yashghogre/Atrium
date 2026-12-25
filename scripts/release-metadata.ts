#!/usr/bin/env bun
/**
 * Write SHA256SUMS and provenance.json for the files collected in a release
 * assets directory. Deterministic: no timestamps, sorted artifact names.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { normalizeVersion, requireRepo, requireTag } from "./lib/release-config";

const EXCLUDED = new Set(["SHA256SUMS", "provenance.json", "RELEASE_NOTES.md"]);
const USAGE =
  "Usage: bun run scripts/release-metadata.ts --tag <vX.Y.Z> [--version <X.Y.Z>] [--dir dist/release] [--commit <sha>] [--repo <owner/repo>] [--run-id <id>] [--run-url <url>]";

interface Args {
  dir: string;
  tag: string;
  version: string;
  commit?: string;
  repo?: string;
  runId?: string;
  runUrl?: string;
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
    if (!["dir", "tag", "version", "commit", "repo", "run-id", "run-url"].includes(key)) {
      throw new Error(`Unknown option --${key}. ${USAGE}`);
    }
  }
  if (!values.tag) throw new Error(`--tag is required. ${USAGE}`);
  const tag = requireTag(values.tag);
  const version = normalizeVersion(values.version ?? tag);
  if (`v${version}` !== tag) {
    throw new Error(`--version ${values.version} does not match --tag ${tag}.`);
  }
  return {
    dir: values.dir ?? path.join("dist", "release"),
    tag,
    version,
    commit: values.commit,
    repo: values.repo ? requireRepo(values.repo) : undefined,
    runId: values["run-id"],
    runUrl: values["run-url"],
  };
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dir = path.resolve(process.cwd(), args.dir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`Release directory not found: ${dir}`);
  }
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && !EXCLUDED.has(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (names.length === 0) throw new Error(`No release artifacts found in ${dir}.`);

  const artifacts: Array<{ name: string; sha256: string; bytes: number }> = [];
  for (const name of names) {
    const file = path.join(dir, name);
    artifacts.push({
      name,
      sha256: await sha256File(file),
      bytes: statSync(file).size,
    });
  }

  const sums = `${artifacts.map((artifact) => `${artifact.sha256}  ${artifact.name}`).join("\n")}\n`;
  writeFileSync(path.join(dir, "SHA256SUMS"), sums, "utf8");

  const verify = args.repo
    ? `gh attestation verify <artifact> --repo ${args.repo}`
    : "gh attestation verify <artifact> --repo <owner/repo>";
  const provenance = {
    schema: "atrium.release.provenance/v1",
    repository: args.repo ?? null,
    tag: args.tag,
    version: args.version,
    commit: args.commit ?? null,
    workflow: "release.yml",
    run_id: args.runId ?? null,
    run_url: args.runUrl ?? null,
    artifacts,
    attestation: {
      action: "actions/attest-build-provenance",
      storage: "GitHub artifact attestations",
      verify,
    },
  };
  writeFileSync(
    path.join(dir, "provenance.json"),
    `${JSON.stringify(provenance, null, 2)}\n`,
    "utf8",
  );

  console.log(`Wrote ${path.join(args.dir, "SHA256SUMS")} (${artifacts.length} files)`);
  console.log(`Wrote ${path.join(args.dir, "provenance.json")}`);
}

main().catch((error) => {
  console.error(`release-metadata: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
