import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUN_BIN, REPO_ROOT } from "../helpers/workspace";
import { daemonSpawnSpecFor, isEmbeddedBunPath } from "../../packages/cli/src/spawnSpec";

setDefaultTimeout(60_000);

const SCRIPTS = path.join(REPO_ROOT, "scripts");
const INSTALL_SH = path.join(REPO_ROOT, "install.sh");
const tempDirs: string[] = [];
const openServers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  for (const server of openServers.splice(0)) {
    await server.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `atrium-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw new Error(`Could not run ${command}: ${result.error.message}`);
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Async runner for tests whose mock HTTP server lives in this process. */
function runAsync(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, options.timeoutMs ?? 45_000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run ${command}: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("ATRIUM_")) env[key] = value;
  }
  return { ...env, ...extra };
}

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

interface PlatformSpec {
  name: string;
  binary: string;
  ext: "tar.gz" | "zip";
  npmOs: string;
  npmCpu: string;
}

const PLATFORM_SPECS: PlatformSpec[] = [
  { name: "darwin-arm64", binary: "atrium", ext: "tar.gz", npmOs: "darwin", npmCpu: "arm64" },
  { name: "darwin-x64", binary: "atrium", ext: "tar.gz", npmOs: "darwin", npmCpu: "x64" },
  { name: "linux-x64", binary: "atrium", ext: "tar.gz", npmOs: "linux", npmCpu: "x64" },
  { name: "linux-arm64", binary: "atrium", ext: "tar.gz", npmOs: "linux", npmCpu: "arm64" },
  { name: "windows-x64", binary: "atrium.exe", ext: "zip", npmOs: "win32", npmCpu: "x64" },
];

function currentPlatformSpec(): PlatformSpec {
  const osName =
    process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "linux" : null;
  const cpu = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : null;
  const spec = PLATFORM_SPECS.find((item) => item.name === `${osName}-${cpu}`);
  if (!spec) throw new Error(`Unsupported test platform ${process.platform}-${process.arch}`);
  return spec;
}

function runnableFakeBinary(version: string): string {
  return `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo "${version}"\n  exit 0\nfi\necho "fake-atrium $*"\n`;
}

interface FakeArchive {
  folderName: string;
  archiveName: string;
  archivePath: string;
}

function createFakeArchive(root: string, spec: PlatformSpec, binaryContent: string): FakeArchive {
  const folderName = `atrium-v0.1.0-${spec.name}`;
  const archiveName = `${folderName}.${spec.ext}`;
  const staging = path.join(root, "staging");
  const folder = path.join(staging, folderName);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(path.join(folder, "web", "assets"), { recursive: true });
  writeFileSync(path.join(folder, spec.binary), binaryContent);
  chmodSync(path.join(folder, spec.binary), 0o755);
  writeFileSync(path.join(folder, "web", "index.html"), '<!doctype html><div id="root"></div>');
  writeFileSync(path.join(folder, "web", "assets", "app.js"), "console.log('atrium');\n");
  mkdirSync(root, { recursive: true });
  const archivePath = path.join(root, archiveName);
  rmSync(archivePath, { force: true });
  if (spec.ext === "tar.gz") {
    const result = spawnSync("tar", ["-czf", archivePath, "-C", staging, folderName], {
      encoding: "utf8",
    });
    if (result.error || result.status !== 0) {
      throw new Error(`tar failed: ${result.stderr ?? result.error?.message}`);
    }
  } else {
    const zip = spawnSync("zip", ["-qr", archivePath, folderName], {
      cwd: staging,
      encoding: "utf8",
    });
    if (zip.error || zip.status !== 0) {
      const py = spawnSync("python3", ["-m", "zipfile", "-c", archivePath, folderName], {
        cwd: staging,
        encoding: "utf8",
      });
      if (py.error || py.status !== 0) {
        throw new Error(`zip failed: ${zip.stderr ?? zip.error?.message}`);
      }
    }
  }
  return { folderName, archiveName, archivePath };
}

interface TestServer {
  url: string;
  requests: string[];
  close: () => Promise<void>;
}

async function startStaticServer(routes: Record<string, string | Uint8Array>): Promise<TestServer> {
  const requests: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    requests.push(pathname);
    const body = routes[pathname];
    if (body === undefined) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("not found");
      return;
    }
    response.writeHead(200, {
      "content-type":
        typeof body === "string" ? "text/plain; charset=utf-8" : "application/octet-stream",
    });
    response.end(body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server did not bind");
  const handle: TestServer = {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  openServers.push(handle);
  return handle;
}

describe("version check", () => {
  const script = path.join(SCRIPTS, "check-version.ts");

  test("passes when every package shares the version and the tag matches", () => {
    const bare = run(BUN_BIN, [script], { cwd: REPO_ROOT });
    expect(bare.code).toBe(0);
    expect(bare.stdout).toContain("All package versions match: 0.1.0");

    const tagged = run(BUN_BIN, [script, "--tag", "v0.1.0"], { cwd: REPO_ROOT });
    expect(tagged.code).toBe(0);
    expect(tagged.stdout).toContain("0.1.0");
    expect(tagged.stdout).toContain("v0.1.0");

    const positional = run(BUN_BIN, [script, "v0.1.0"], { cwd: REPO_ROOT });
    expect(positional.code).toBe(0);
  });

  test("fails clearly for missing, malformed, and mismatched tags", () => {
    const cases: Array<{ args: string[]; expected: string }> = [
      { args: ["--tag"], expected: "tag" },
      { args: ["--tag="], expected: "tag" },
      { args: ["--tag", "0.1.0"], expected: "malformed" },
      { args: ["--tag", "v0.1"], expected: "malformed" },
      { args: ["--tag", "v0.1.0.1"], expected: "malformed" },
      { args: ["--tag", "v0.1.0-rc.1"], expected: "malformed" },
      { args: ["--tag", "latest"], expected: "malformed" },
      { args: ["--tag", "v0.2.0"], expected: "0.1.0" },
      { args: ["--tag", "v0.2.0"], expected: "v0.2.0" },
      { args: ["--bogus"], expected: "Unknown option" },
    ];
    for (const item of cases) {
      const result = run(BUN_BIN, [script, ...item.args], { cwd: REPO_ROOT });
      expect(result.code).not.toBe(0);
      expect(result.stderr.toLowerCase()).toContain(item.expected.toLowerCase());
    }
  });

  test("fails when workspace packages drift and passes once they agree", () => {
    const fixture = tempDir("version");
    mkdirSync(path.join(fixture, "packages", "a"), { recursive: true });
    mkdirSync(path.join(fixture, "packages", "b"), { recursive: true });
    mkdirSync(path.join(fixture, "packages", "core", "src"), { recursive: true });
    const versionConstant = path.join(fixture, "packages", "core", "src", "version.ts");
    writeFileSync(versionConstant, 'export const ATRIUM_VERSION = "1.2.0";\n');
    writeFileSync(
      path.join(fixture, "package.json"),
      JSON.stringify({
        name: "fixture",
        version: "1.2.0",
        private: true,
        workspaces: ["packages/*"],
      }),
    );
    writeFileSync(
      path.join(fixture, "packages", "a", "package.json"),
      JSON.stringify({ name: "@fixture/a", version: "1.2.0" }),
    );
    writeFileSync(
      path.join(fixture, "packages", "b", "package.json"),
      JSON.stringify({ name: "@fixture/b", version: "1.2.1" }),
    );

    const drifted = run(BUN_BIN, [script], { cwd: fixture });
    expect(drifted.code).not.toBe(0);
    expect(drifted.stderr).toContain("packages/a/package.json");
    expect(drifted.stderr).toContain("1.2.0");
    expect(drifted.stderr).toContain("packages/b/package.json");
    expect(drifted.stderr).toContain("1.2.1");

    writeFileSync(
      path.join(fixture, "packages", "b", "package.json"),
      JSON.stringify({ name: "@fixture/b", version: "1.2.0" }),
    );
    const matched = run(BUN_BIN, [script, "--tag", "v1.2.0"], { cwd: fixture });
    expect(matched.code).toBe(0);
    expect(matched.stdout).toContain("1.2.0");

    writeFileSync(versionConstant, 'export const ATRIUM_VERSION = "9.9.9";\n');
    const driftedConstant = run(BUN_BIN, [script], { cwd: fixture });
    expect(driftedConstant.code).not.toBe(0);
    expect(driftedConstant.stderr).toContain("packages/core/src/version.ts");
    expect(driftedConstant.stderr).toContain("9.9.9");
  });
});

describe("release metadata", () => {
  test("writes SHA256SUMS and provenance.json for the release assets", () => {
    const dir = tempDir("metadata");
    const archive = "atrium-v0.1.0-test.tar.gz";
    writeFileSync(path.join(dir, archive), "archive-bytes");
    writeFileSync(path.join(dir, "install.sh"), "#!/bin/sh\necho install\n");
    writeFileSync(path.join(dir, "RELEASE_NOTES.md"), "# notes\n");

    const result = run(
      BUN_BIN,
      [
        path.join(SCRIPTS, "release-metadata.ts"),
        "--dir",
        dir,
        "--tag",
        "v0.1.0",
        "--commit",
        "abc123",
        "--repo",
        "acme/atrium",
        "--run-id",
        "42",
      ],
      { cwd: REPO_ROOT },
    );
    expect(result.code).toBe(0);

    const sums = readFileSync(path.join(dir, "SHA256SUMS"), "utf8").trim().split("\n");
    expect(sums).toEqual([
      `${sha256Hex("archive-bytes")}  ${archive}`,
      `${sha256Hex("#!/bin/sh\necho install\n")}  install.sh`,
    ]);

    const provenance = JSON.parse(readFileSync(path.join(dir, "provenance.json"), "utf8"));
    expect(provenance.tag).toBe("v0.1.0");
    expect(provenance.version).toBe("0.1.0");
    expect(provenance.commit).toBe("abc123");
    expect(provenance.repository).toBe("acme/atrium");
    expect(provenance.run_id).toBe("42");
    expect(provenance.artifacts).toHaveLength(2);
    expect(provenance.artifacts[0]).toMatchObject({
      name: archive,
      sha256: sha256Hex("archive-bytes"),
      bytes: "archive-bytes".length,
    });
    expect(provenance.attestation.verify).toContain("gh attestation verify");
  });
});

describe("curl installer", () => {
  const installScript = readFileSync(INSTALL_SH, "utf8");

  test("installs a staged artifact through curl | bash into the default ~/.local/bin", async () => {
    const spec = currentPlatformSpec();
    const root = tempDir("installer");
    const archive = createFakeArchive(
      path.join(root, "release"),
      spec,
      runnableFakeBinary("0.1.0"),
    );
    const archiveBytes = readFileSync(archive.archivePath);
    const sums = `${sha256Hex(archiveBytes)}  ${archive.archiveName}\n`;
    const server = await startStaticServer({
      [`/${archive.archiveName}`]: new Uint8Array(archiveBytes),
      "/SHA256SUMS": sums,
      "/install.sh": installScript,
    });
    const home = path.join(root, "home");
    mkdirSync(home, { recursive: true });

    const command = `set -o pipefail; curl -fsSL "${server.url}/install.sh" | HOME="${home}" bash -s -- --version v0.1.0 --base-url "${server.url}"`;
    const result = await runAsync("bash", ["-c", command], { cwd: root, env: cleanEnv() });
    expect(result.stderr).not.toContain("atrium-install:");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Installed Atrium v0.1.0");

    const installedBinary = path.join(home, ".local", "bin", "atrium");
    expect(existsSync(installedBinary)).toBe(true);
    expect(statSync(installedBinary).mode & 0o111).not.toBe(0);
    expect(readFileSync(path.join(home, ".local", "bin", "web", "index.html"), "utf8")).toContain(
      'id="root"',
    );
    const version = run(installedBinary, ["--version"], { env: cleanEnv({ HOME: home }) });
    expect(version.code).toBe(0);
    expect(version.stdout.trim()).toBe("0.1.0");
  });

  test("resolves latest through the API and honours ATRIUM_INSTALL_DIR", async () => {
    const spec = currentPlatformSpec();
    const root = tempDir("installer-latest");
    const archive = createFakeArchive(
      path.join(root, "release"),
      spec,
      runnableFakeBinary("0.1.0"),
    );
    const archiveBytes = readFileSync(archive.archivePath);
    const server = await startStaticServer({
      [`/${archive.archiveName}`]: new Uint8Array(archiveBytes),
      "/SHA256SUMS": `${sha256Hex(archiveBytes)}  ${archive.archiveName}\n`,
      "/repos/acme/atrium/releases/latest": JSON.stringify({ tag_name: "v0.1.0" }),
    });
    const home = path.join(root, "home");
    const installDir = path.join(root, "custom-bin");
    mkdirSync(home, { recursive: true });

    const result = await runAsync(
      "bash",
      [INSTALL_SH, "--repo", "acme/atrium", "--base-url", server.url, "--api-url", server.url],
      { cwd: root, env: cleanEnv({ HOME: home, ATRIUM_INSTALL_DIR: installDir }) },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Installed Atrium v0.1.0");
    expect(server.requests).toContain("/repos/acme/atrium/releases/latest");
    expect(existsSync(path.join(installDir, "atrium"))).toBe(true);
    expect(existsSync(path.join(installDir, "web", "index.html"))).toBe(true);
    const version = run(path.join(installDir, "atrium"), ["--version"], {
      env: cleanEnv({ HOME: home }),
    });
    expect(version.code).toBe(0);
    expect(version.stdout.trim()).toBe("0.1.0");
  });

  test("fails cleanly on checksum mismatch or missing entry without touching an existing install", async () => {
    const spec = currentPlatformSpec();
    const root = tempDir("installer-bad");
    const archive = createFakeArchive(
      path.join(root, "release"),
      spec,
      runnableFakeBinary("0.1.0"),
    );
    const archiveBytes = readFileSync(archive.archivePath);
    const home = path.join(root, "home");
    const installDir = path.join(home, ".local", "bin");
    mkdirSync(path.join(installDir, "web"), { recursive: true });
    writeFileSync(path.join(installDir, "atrium"), "old-binary");
    chmodSync(path.join(installDir, "atrium"), 0o755);
    writeFileSync(path.join(installDir, "web", "index.html"), "old-web");
    const baseFiles = {
      [`/${archive.archiveName}`]: new Uint8Array(archiveBytes),
      "/install.sh": installScript,
    };

    const mismatchServer = await startStaticServer({
      ...baseFiles,
      "/SHA256SUMS": `${"0".repeat(64)}  ${archive.archiveName}\n`,
    });
    const mismatch = await runAsync(
      "bash",
      [INSTALL_SH, "--version", "v0.1.0", "--base-url", mismatchServer.url, "--dir", installDir],
      { cwd: root, env: cleanEnv({ HOME: home }) },
    );
    expect(mismatch.code).not.toBe(0);
    expect(mismatch.stderr).toContain("Checksum mismatch");
    expect(readFileSync(path.join(installDir, "atrium"), "utf8")).toBe("old-binary");
    expect(readFileSync(path.join(installDir, "web", "index.html"), "utf8")).toBe("old-web");
    expect(readdirSync(installDir).sort()).toEqual(["atrium", "web"]);

    const missingServer = await startStaticServer({
      ...baseFiles,
      "/SHA256SUMS": `${"a".repeat(64)}  another-file.tar.gz\n`,
    });
    const missing = await runAsync(
      "bash",
      [INSTALL_SH, "--version", "v0.1.0", "--base-url", missingServer.url, "--dir", installDir],
      { cwd: root, env: cleanEnv({ HOME: home }) },
    );
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toContain("No checksum entry");
    expect(readFileSync(path.join(installDir, "atrium"), "utf8")).toBe("old-binary");
    expect(readFileSync(path.join(installDir, "web", "index.html"), "utf8")).toBe("old-web");
    expect(readdirSync(installDir).sort()).toEqual(["atrium", "web"]);

    const malformed = await runAsync(
      "bash",
      [INSTALL_SH, "--version", "banana", "--base-url", "http://127.0.0.1:9", "--dir", installDir],
      { cwd: root, env: cleanEnv({ HOME: home }) },
    );
    expect(malformed.code).not.toBe(0);
    expect(malformed.stderr).toContain("Invalid version");
    expect(readFileSync(path.join(installDir, "atrium"), "utf8")).toBe("old-binary");
  });
});

interface StagedPackages {
  root: string;
  outDir: string;
  releaseDir: string;
}

function stageFakeReleasePackages(): StagedPackages {
  const root = tempDir("npm-stage");
  const releaseDir = path.join(root, "release");
  const outDir = path.join(root, "npm");
  const current = currentPlatformSpec();
  for (const spec of PLATFORM_SPECS) {
    const content =
      spec.name === current.name ? runnableFakeBinary("0.1.0") : `binary-for-${spec.name}`;
    createFakeArchive(releaseDir, spec, content);
  }
  const result = run(
    BUN_BIN,
    [
      path.join(SCRIPTS, "prepare-npm-packages.ts"),
      "--release-dir",
      releaseDir,
      "--out-dir",
      outDir,
      "--version",
      "v0.1.0",
      "--repository",
      "acme/atrium",
    ],
    { cwd: REPO_ROOT },
  );
  if (result.code !== 0) {
    throw new Error(`prepare-npm-packages failed: ${result.stderr}\n${result.stdout}`);
  }
  return { root, outDir, releaseDir };
}

describe("npm package staging and launcher", () => {
  test("stages five platform packages and a launcher with exact optionalDependencies", () => {
    const { outDir } = stageFakeReleasePackages();
    expect(readdirSync(outDir).sort()).toEqual([
      "atrium-cli",
      "atrium-cli-darwin-arm64",
      "atrium-cli-darwin-x64",
      "atrium-cli-linux-arm64",
      "atrium-cli-linux-x64",
      "atrium-cli-windows-x64",
    ]);

    const launcherDir = path.join(outDir, "atrium-cli");
    const launcher = JSON.parse(readFileSync(path.join(launcherDir, "package.json"), "utf8"));
    expect(launcher.name).toBe("atrium-cli");
    expect(launcher.version).toBe("0.1.0");
    expect(launcher.license).toBe("MIT");
    expect(existsSync(path.join(launcherDir, "LICENSE"))).toBe(true);
    expect(launcher.bin).toEqual({ atrium: "bin/atrium.js" });
    expect(launcher.dependencies).toBeUndefined();
    expect(launcher.optionalDependencies).toEqual({
      "atrium-cli-darwin-arm64": "0.1.0",
      "atrium-cli-darwin-x64": "0.1.0",
      "atrium-cli-linux-x64": "0.1.0",
      "atrium-cli-linux-arm64": "0.1.0",
      "atrium-cli-windows-x64": "0.1.0",
    });
    expect(launcher.repository.url).toBe("https://github.com/acme/atrium");
    expect(launcher.publishConfig).toEqual({ access: "public" });
    expect(existsSync(path.join(launcherDir, "bin", "atrium.js"))).toBe(true);
    expect(readFileSync(path.join(launcherDir, "bin", "atrium.js"), "utf8")).toBe(
      readFileSync(path.join(REPO_ROOT, "packages", "cli", "launcher", "atrium.js"), "utf8"),
    );

    for (const spec of PLATFORM_SPECS) {
      const pkgDir = path.join(outDir, `atrium-cli-${spec.name}`);
      const manifest = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
      expect(manifest.name).toBe(`atrium-cli-${spec.name}`);
      expect(manifest.version).toBe("0.1.0");
      expect(manifest.license).toBe("MIT");
      expect(existsSync(path.join(pkgDir, "LICENSE"))).toBe(true);
      expect(manifest.os).toEqual([spec.npmOs]);
      expect(manifest.cpu).toEqual([spec.npmCpu]);
      expect(manifest.files).toEqual(["bin"]);
      expect(manifest.optionalDependencies).toBeUndefined();
      expect(manifest.repository.url).toBe("https://github.com/acme/atrium");
      const binaryPath = path.join(pkgDir, "bin", spec.binary);
      expect(existsSync(binaryPath)).toBe(true);
      expect(existsSync(path.join(pkgDir, "bin", "web", "index.html"))).toBe(true);
      expect(existsSync(path.join(pkgDir, "bin", "web", "assets", "app.js"))).toBe(true);
    }
  });

  test("launcher spawns the matching platform binary and fails clearly when the package is missing", () => {
    const { outDir } = stageFakeReleasePackages();
    const spec = currentPlatformSpec();
    const app = tempDir("launcher-app");
    const modulesDir = path.join(app, "node_modules");
    mkdirSync(modulesDir, { recursive: true });
    cpSync(path.join(outDir, "atrium-cli"), path.join(modulesDir, "atrium-cli"), {
      recursive: true,
    });
    cpSync(
      path.join(outDir, `atrium-cli-${spec.name}`),
      path.join(modulesDir, `atrium-cli-${spec.name}`),
      { recursive: true },
    );
    const launcher = path.join(modulesDir, "atrium-cli", "bin", "atrium.js");

    const version = run("node", [launcher, "--version"], { cwd: app, env: cleanEnv() });
    expect(version.code).toBe(0);
    expect(version.stdout.trim()).toBe("0.1.0");

    const passthrough = run("node", [launcher, "hello", "world"], { cwd: app, env: cleanEnv() });
    expect(passthrough.code).toBe(0);
    expect(passthrough.stdout.trim()).toBe("fake-atrium hello world");

    const missingApp = tempDir("launcher-missing");
    const missingModules = path.join(missingApp, "node_modules");
    mkdirSync(missingModules, { recursive: true });
    cpSync(path.join(outDir, "atrium-cli"), path.join(missingModules, "atrium-cli"), {
      recursive: true,
    });
    const missing = run(
      "node",
      [path.join(missingModules, "atrium-cli", "bin", "atrium.js"), "--version"],
      {
        cwd: missingApp,
        env: cleanEnv(),
      },
    );
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toContain(`atrium-cli-${spec.name}`);
    expect(missing.stderr).toContain("not installed");
  });
});

describe("release notes", () => {
  test("groups conventional commits since the previous tag and handles a first release", () => {
    const repo = tempDir("notes");
    run("git", ["init", "-q"], { cwd: repo });
    run("git", ["config", "user.email", "release-test@example.com"], { cwd: repo });
    run("git", ["config", "user.name", "Release Test"], { cwd: repo });
    writeFileSync(path.join(repo, "diagram.ts"), "export const diagram = 1;\n");
    run("git", ["add", "."], { cwd: repo });
    run("git", ["commit", "-q", "-m", "feat(diagram): add diagram editor"], { cwd: repo });
    run("git", ["tag", "v0.0.1"], { cwd: repo });
    writeFileSync(path.join(repo, "apply.ts"), "export const apply = 1;\n");
    run("git", ["add", "."], { cwd: repo });
    run("git", ["commit", "-q", "-m", "fix: keep untouched positions on apply"], { cwd: repo });
    run("git", ["commit", "-q", "--allow-empty", "-m", "Update readme wording"], { cwd: repo });
    run("git", ["tag", "v0.1.0"], { cwd: repo });

    const notes = run(
      BUN_BIN,
      [path.join(SCRIPTS, "release-notes.ts"), "--tag", "v0.1.0", "--repo", "acme/atrium"],
      { cwd: repo },
    );
    expect(notes.code).toBe(0);
    expect(notes.stdout).toContain("# Atrium v0.1.0");
    expect(notes.stdout).toContain("Changes since v0.0.1.");
    expect(notes.stdout).toContain("## Bug Fixes");
    expect(notes.stdout).toContain("keep untouched positions on apply");
    expect(notes.stdout).toContain("https://github.com/acme/atrium/commit/");
    expect(notes.stdout).toContain("## Other Changes");
    expect(notes.stdout).toContain("Update readme wording");
    expect(notes.stdout).not.toContain("add diagram editor");
    expect(notes.stdout).toContain(
      "**Full Changelog**: https://github.com/acme/atrium/compare/v0.0.1...v0.1.0",
    );

    const first = run(
      BUN_BIN,
      [path.join(SCRIPTS, "release-notes.ts"), "--tag", "v0.0.1", "--repo", "acme/atrium"],
      { cwd: repo },
    );
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("First release.");
    expect(first.stdout).toContain("## Features");
    expect(first.stdout).toContain("**diagram:** add diagram editor");
  });
});

test("compiled daemon spawn detects POSIX and Windows Bun embedded paths", () => {
  expect(isEmbeddedBunPath("/$bunfs/root/atrium")).toBe(true);
  expect(isEmbeddedBunPath("B:\\~BUN\\root\\atrium.exe")).toBe(true);
  expect(isEmbeddedBunPath("B:\\~BUN\\root")).toBe(true);
  expect(isEmbeddedBunPath("/Users/dev/atrium/packages/cli/src/index.ts")).toBe(false);
  expect(daemonSpawnSpecFor("B:\\temp\\atrium.exe", "B:\\~BUN\\root\\atrium.exe")).toEqual({
    cmd: "B:\\temp\\atrium.exe",
    args: ["daemon"],
  });
  expect(daemonSpawnSpecFor("/usr/local/bin/bun", "/repo/packages/cli/src/index.ts")).toEqual({
    cmd: "/usr/local/bin/bun",
    args: ["/repo/packages/cli/src/index.ts", "daemon"],
  });
});
