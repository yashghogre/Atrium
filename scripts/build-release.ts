#!/usr/bin/env bun
/**
 * Build one platform's release artifact: compile the CLI binary, place the
 * web assets next to it, and create the versioned archive.
 *
 * Output layout inside `dist/release/`:
 *   atrium-v0.1.0-<platform>/atrium[.exe]
 *   atrium-v0.1.0-<platform>/web/...
 *   atrium-v0.1.0-<platform>.tar.gz (or .zip for windows-x64)
 */
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import {
  archiveName,
  findPlatform,
  normalizeVersion,
  PLATFORMS,
  type PlatformSpec,
} from "./lib/release-config";
import { run } from "./lib/run";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

function usage(): string {
  return `Usage: bun run scripts/build-release.ts --platform <${PLATFORMS.map((item) => item.name).join("|")}> --version <X.Y.Z|vX.Y.Z> [--out-dir dist/release]`;
}

function parseArgs(argv: string[]): { platform: string; version: string; outDir: string } {
  let platform = "";
  let version = "";
  let outDir = path.join("dist", "release");
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }
    const next = argv[index + 1];
    if (arg === "--platform") {
      if (!next) throw new Error("Missing value for --platform.");
      platform = next;
      index += 1;
    } else if (arg === "--version") {
      if (!next) throw new Error("Missing value for --version.");
      version = next;
      index += 1;
    } else if (arg === "--out-dir") {
      if (!next) throw new Error("Missing value for --out-dir.");
      outDir = next;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}. ${usage()}`);
    }
  }
  if (!platform) throw new Error(`--platform is required. ${usage()}`);
  if (!version) throw new Error(`--version is required. ${usage()}`);
  return { platform, version, outDir };
}

function archiveStage(
  spec: PlatformSpec,
  outDir: string,
  stageName: string,
  archivePath: string,
): void {
  rmSync(archivePath, { force: true });
  if (spec.archiveExt === "tar.gz") {
    run("tar", ["-czf", archivePath, "-C", outDir, stageName]);
    return;
  }
  if (process.platform === "win32") {
    // Windows runners ship PowerShell on .NET; includeBaseDirectory keeps the
    // top-level folder so archives extract to atrium-vX.Y.Z-windows-x64/.
    const stagePath = path.join(outDir, stageName);
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    run("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      [
        "Add-Type -AssemblyName System.IO.Compression.FileSystem;",
        `[System.IO.Compression.ZipFile]::CreateFromDirectory(${quote(stagePath)}, ${quote(archivePath)},`,
        "[System.IO.Compression.CompressionLevel]::Optimal, $true)",
      ].join(" "),
    ]);
    return;
  }
  run("zip", ["-qr", archivePath, stageName], { cwd: outDir });
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const spec = findPlatform(args.platform);
  const version = normalizeVersion(args.version);
  const tag = `v${version}`;
  const outDir = path.resolve(process.cwd(), args.outDir);
  const webDist = path.join(REPO_ROOT, "apps", "web", "dist");
  if (!existsSync(path.join(webDist, "index.html"))) {
    throw new Error(`Web bundle not found at ${webDist}. Run \`bun run build:web\` first.`);
  }

  const stageName = `atrium-${tag}-${spec.name}`;
  const stageDir = path.join(outDir, stageName);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const binaryPath = path.join(stageDir, spec.binary);
  const cliEntry = path.join(REPO_ROOT, "packages", "cli", "src", "index.ts");
  console.log(`Compiling ${spec.binary} for ${spec.name}...`);
  const buildOutput = run(process.execPath, [
    "build",
    cliEntry,
    "--compile",
    `--target=bun-${spec.name}`,
    "--outfile",
    binaryPath,
  ]);
  if (buildOutput.trim()) console.log(buildOutput.trim());
  if (!existsSync(binaryPath)) {
    throw new Error(`Compiled binary was not written to ${binaryPath}.`);
  }

  const stageWeb = path.join(stageDir, "web");
  cpSync(webDist, stageWeb, { recursive: true });
  if (!existsSync(path.join(stageWeb, "index.html"))) {
    throw new Error(`Web assets were not copied to ${stageWeb}.`);
  }

  const archivePath = path.join(outDir, archiveName(tag, spec));
  archiveStage(spec, outDir, stageName, archivePath);
  if (!existsSync(archivePath)) {
    throw new Error(`Archive was not created at ${archivePath}.`);
  }

  const binaryMb = (statSync(binaryPath).size / (1024 * 1024)).toFixed(1);
  const archiveMb = (statSync(archivePath).size / (1024 * 1024)).toFixed(1);
  console.log(`Built ${path.relative(process.cwd(), archivePath) || archivePath}`);
  console.log(`  stage:  ${path.relative(process.cwd(), stageDir) || stageDir}`);
  console.log(`  binary: ${spec.binary} (${binaryMb} MB), archive ${archiveMb} MB`);
}

try {
  main();
} catch (error) {
  console.error(`build-release: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
