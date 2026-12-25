#!/usr/bin/env bun
/**
 * Stage publishable npm package directories from the built release archives:
 *   @atrium/cli-darwin-arm64, ...-darwin-x64, ...-linux-x64, ...-linux-arm64, ...-windows-x64
 *   @atrium/cli (launcher with the platform packages pinned as optionalDependencies)
 *
 * Platform packages carry the compiled binary and web/ next to it under bin/.
 * Nothing is published here; the release workflow runs `npm publish` on each
 * staged directory.
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  archiveName,
  defaultRepo,
  LAUNCHER_PACKAGE,
  normalizeVersion,
  PLATFORMS,
  platformPackageName,
  requireRepo,
} from "./lib/release-config";
import { run } from "./lib/run";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const LAUNCHER_SOURCE = path.join(REPO_ROOT, "packages", "cli", "launcher", "atrium.js");
const LICENSE_FILE = path.join(REPO_ROOT, "LICENSE");
const USAGE =
  "Usage: bun run scripts/prepare-npm-packages.ts --version <X.Y.Z|vX.Y.Z> [--release-dir dist/release] [--out-dir dist/npm] [--repository <owner/repo>]";

interface Args {
  version: string;
  releaseDir: string;
  outDir: string;
  repository: string;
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
    if (!["version", "release-dir", "out-dir", "repository"].includes(key)) {
      throw new Error(`Unknown option --${key}. ${USAGE}`);
    }
  }
  if (!values.version) throw new Error(`--version is required. ${USAGE}`);
  return {
    version: normalizeVersion(values.version),
    releaseDir: values["release-dir"] ?? path.join("dist", "release"),
    outDir: values["out-dir"] ?? path.join("dist", "npm"),
    repository: values.repository ? requireRepo(values.repository) : defaultRepo(),
  };
}

function repositoryField(repository: string) {
  return { type: "git", url: `https://github.com/${repository}` };
}

function extractArchive(archive: string, workDir: string, ext: string): void {
  if (ext === "tar.gz") {
    run("tar", ["-xzf", archive, "-C", workDir]);
  } else {
    run("unzip", ["-q", "-o", archive, "-d", workDir]);
  }
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const releaseDir = path.resolve(process.cwd(), args.releaseDir);
  const outDir = path.resolve(process.cwd(), args.outDir);
  const tag = `v${args.version}`;
  if (!existsSync(releaseDir) || !statSync(releaseDir).isDirectory()) {
    throw new Error(`Release directory not found: ${releaseDir}`);
  }
  if (!existsSync(LAUNCHER_SOURCE)) {
    throw new Error(`Launcher source not found: ${LAUNCHER_SOURCE}`);
  }
  if (!existsSync(LICENSE_FILE)) {
    throw new Error(`License file not found: ${LICENSE_FILE}`);
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const workDir = mkdtempSync(path.join(tmpdir(), "atrium-npm-stage-"));

  try {
    for (const platform of PLATFORMS) {
      const archive = path.join(releaseDir, archiveName(tag, platform));
      if (!existsSync(archive)) {
        throw new Error(`Missing release archive: ${archive}`);
      }
      const extractDir = path.join(workDir, platform.name);
      mkdirSync(extractDir, { recursive: true });
      extractArchive(archive, extractDir, platform.archiveExt);

      const extracted = path.join(extractDir, `atrium-${tag}-${platform.name}`);
      const binary = path.join(extracted, platform.binary);
      const web = path.join(extracted, "web");
      if (!existsSync(binary)) {
        throw new Error(`${path.basename(archive)} is missing ${platform.binary}.`);
      }
      if (!existsSync(path.join(web, "index.html"))) {
        throw new Error(`${path.basename(archive)} is missing web/index.html.`);
      }

      const pkgDir = path.join(outDir, `atrium-cli-${platform.name}`);
      const binDir = path.join(pkgDir, "bin");
      mkdirSync(binDir, { recursive: true });
      cpSync(binary, path.join(binDir, platform.binary));
      chmodSync(path.join(binDir, platform.binary), 0o755);
      cpSync(web, path.join(binDir, "web"), { recursive: true });
      cpSync(LICENSE_FILE, path.join(pkgDir, "LICENSE"));

      const manifest = {
        name: platformPackageName(platform.name),
        version: args.version,
        license: "MIT",
        description: `Atrium CLI binary and web assets for ${platform.name}. Installed as an optional dependency of ${LAUNCHER_PACKAGE}.`,
        repository: repositoryField(args.repository),
        os: [platform.npmOs],
        cpu: [platform.npmCpu],
        files: ["bin"],
        publishConfig: { access: "public" },
      };
      writeFileSync(
        path.join(pkgDir, "package.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8",
      );
      console.log(
        `Staged ${manifest.name}@${args.version} -> ${path.relative(process.cwd(), pkgDir) || pkgDir}`,
      );
    }

    const launcherDir = path.join(outDir, "atrium-cli");
    mkdirSync(path.join(launcherDir, "bin"), { recursive: true });
    cpSync(LAUNCHER_SOURCE, path.join(launcherDir, "bin", "atrium.js"));
    chmodSync(path.join(launcherDir, "bin", "atrium.js"), 0o755);
    cpSync(LICENSE_FILE, path.join(launcherDir, "LICENSE"));
    const optionalDependencies: Record<string, string> = {};
    for (const platform of PLATFORMS) {
      optionalDependencies[platformPackageName(platform.name)] = args.version;
    }
    const launcherManifest = {
      name: LAUNCHER_PACKAGE,
      version: args.version,
      license: "MIT",
      description:
        "Atrium CLI, daemon, MCP stdio entry and web assets for you and your coding agents.",
      repository: repositoryField(args.repository),
      bin: { atrium: "bin/atrium.js" },
      files: ["bin/atrium.js"],
      engines: { node: ">=18" },
      optionalDependencies,
      publishConfig: { access: "public" },
    };
    writeFileSync(
      path.join(launcherDir, "package.json"),
      `${JSON.stringify(launcherManifest, null, 2)}\n`,
      "utf8",
    );
    console.log(
      `Staged ${LAUNCHER_PACKAGE}@${args.version} -> ${path.relative(process.cwd(), launcherDir) || launcherDir}`,
    );
    console.log(`Prepared ${PLATFORMS.length + 1} npm packages in ${args.outDir}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

try {
  main();
} catch (error) {
  console.error(`prepare-npm-packages: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
