#!/usr/bin/env bun
/**
 * Verify every workspace package shares one version, and when a tag is given
 * (vX.Y.Z) that the shared version matches the tag exactly.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { TAG_RE, VERSION_RE } from "./lib/release-config";

interface PackageJson {
  name?: string;
  version?: string;
  workspaces?: string[] | { packages?: string[] };
}

interface PackageVersion {
  path: string;
  name: string;
  version: string | undefined;
}

function usage(): string {
  return "Usage: bun run scripts/check-version.ts [--tag <vX.Y.Z>]";
}

function parseArgs(argv: string[]): { tag?: string } {
  let tag: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }
    if (arg === "--tag") {
      const value = argv[index + 1];
      if (value === undefined || value.trim() === "" || value.startsWith("--")) {
        throw new Error("Missing value for --tag (expected vX.Y.Z).");
      }
      if (tag !== undefined) throw new Error("Pass at most one tag.");
      tag = value.trim();
      index += 1;
    } else if (arg.startsWith("--tag=")) {
      const value = arg.slice("--tag=".length).trim();
      if (!value) throw new Error("Missing value for --tag (expected vX.Y.Z).");
      if (tag !== undefined) throw new Error("Pass at most one tag.");
      tag = value;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}. ${usage()}`);
    } else {
      if (tag !== undefined) throw new Error(`Unexpected argument: ${arg}. ${usage()}`);
      tag = arg;
    }
  }
  return { tag };
}

function readPackageJson(file: string): PackageJson {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(
      `Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return JSON.parse(text) as PackageJson;
  } catch {
    throw new Error(`Invalid JSON in ${file}.`);
  }
}

function workspaceDirs(root: string, workspaces: string[]): string[] {
  const dirs: string[] = [];
  for (const pattern of workspaces) {
    if (pattern.endsWith("/*")) {
      const parent = path.join(root, pattern.slice(0, -2));
      if (!existsSync(parent) || !statSync(parent).isDirectory()) {
        throw new Error(`Workspace pattern "${pattern}" does not match a directory.`);
      }
      const children = readdirSync(parent, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(parent, entry.name))
        .filter((dir) => existsSync(path.join(dir, "package.json")))
        .sort();
      if (children.length === 0) {
        throw new Error(`Workspace pattern "${pattern}" matched no packages.`);
      }
      dirs.push(...children);
    } else {
      const dir = path.join(root, pattern);
      if (!existsSync(path.join(dir, "package.json"))) {
        throw new Error(`Workspace "${pattern}" has no package.json.`);
      }
      dirs.push(dir);
    }
  }
  return dirs;
}

const VERSION_CONSTANT_FILE = "packages/core/src/version.ts";

function readSharedVersionConstant(root: string): string {
  const file = path.join(root, VERSION_CONSTANT_FILE);
  if (!existsSync(file)) {
    throw new Error(
      `Cannot read ${VERSION_CONSTANT_FILE}: shared ATRIUM_VERSION constant is missing.`,
    );
  }
  const text = readFileSync(file, "utf8");
  const match = /export\s+const\s+ATRIUM_VERSION\s*=\s*["']([^"']+)["']\s*;?/.exec(text);
  if (!match?.[1]) {
    throw new Error(`${VERSION_CONSTANT_FILE} must export const ATRIUM_VERSION = "X.Y.Z".`);
  }
  return match[1];
}

function checkVersions(
  root: string,
  tag?: string,
): { version: string; packages: PackageVersion[] } {
  const rootPackageFile = path.join(root, "package.json");
  const rootPackage = readPackageJson(rootPackageFile);

  if (tag !== undefined && !TAG_RE.test(tag)) {
    throw new Error(`Tag "${tag}" is malformed: expected vX.Y.Z (for example v0.1.0).`);
  }

  const workspaces = Array.isArray(rootPackage.workspaces)
    ? rootPackage.workspaces
    : rootPackage.workspaces?.packages;
  if (!Array.isArray(workspaces) || workspaces.length === 0) {
    throw new Error("Root package.json has no workspaces list to check.");
  }

  const packages: PackageVersion[] = [
    {
      path: "package.json",
      name: rootPackage.name ?? "(root)",
      version: rootPackage.version,
    },
  ];
  for (const dir of workspaceDirs(root, workspaces)) {
    const relative = path.relative(root, path.join(dir, "package.json")).split(path.sep).join("/");
    const pkg = readPackageJson(path.join(dir, "package.json"));
    packages.push({ path: relative, name: pkg.name ?? "(unnamed)", version: pkg.version });
  }

  const problems: string[] = [];
  for (const pkg of packages) {
    if (typeof pkg.version !== "string" || !VERSION_RE.test(pkg.version)) {
      problems.push(
        `${pkg.path}: missing or malformed version ${JSON.stringify(pkg.version)} (expected X.Y.Z).`,
      );
    }
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));

  const versions = [...new Set(packages.map((pkg) => pkg.version as string))];
  if (versions.length > 1) {
    const detail = packages.map((pkg) => `  ${pkg.path} (${pkg.name}): ${pkg.version}`).join("\n");
    throw new Error(`Package versions do not match:\n${detail}`);
  }
  const shared = versions[0] as string;

  const constant = readSharedVersionConstant(root);
  if (!VERSION_RE.test(constant)) {
    problems.push(
      `${VERSION_CONSTANT_FILE}: ATRIUM_VERSION ${JSON.stringify(constant)} is malformed (expected X.Y.Z).`,
    );
  } else if (constant !== shared) {
    problems.push(
      `${VERSION_CONSTANT_FILE}: ATRIUM_VERSION is ${constant}, but every package is at ${shared}.`,
    );
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));

  if (tag !== undefined) {
    const tagVersion = tag.slice(1);
    if (tagVersion !== shared) {
      throw new Error(
        `Tag ${tag} expects version ${tagVersion}, but every package is at ${shared}. ` +
          "Bump the shared version in all package.json files or tag the matching version.",
      );
    }
  }

  return { version: shared, packages };
}

function main(): void {
  const root = process.cwd();
  try {
    const { tag } = parseArgs(process.argv.slice(2));
    const { version } = checkVersions(root, tag);
    console.log(
      tag ? `Versions match: ${version} (tag ${tag})` : `All package versions match: ${version}`,
    );
  } catch (error) {
    console.error(`check-version: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

main();
