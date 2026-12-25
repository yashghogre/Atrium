import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const CLI_ENTRY = path.join(REPO_ROOT, "packages/cli/src/index.ts");
export const WEB_DIST = path.join(REPO_ROOT, "apps/web/dist");
/** Bun runs the Bun seam tests; Playwright runs under Node, where bun comes from PATH. */
export const BUN_BIN = process.versions.bun ? process.execPath : "bun";

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface GardenFixture {
  id: string;
  name: string;
  dir: string;
  dbPath: string;
}

export interface OpenResult {
  url: URL;
  port: number;
  token: string;
  gardenId: string | null;
  pid: number;
}

export interface RegistryGarden {
  id: string;
  name: string;
  path: string;
  db_path: string;
  created_at: string;
  last_opened_at: string | null;
}

interface Runtime {
  pid: number;
  port: number;
  token: string;
  startedAt: number;
}

interface CliOptions {
  cwd?: string;
  extraEnv?: Record<string, string>;
}

/**
 * Fresh temp HOME + temp folders per test. Spawns the real CLI, daemon and
 * HTTP server; never touches the machine's real ~/.atrium.
 */
export class TestWorkspace {
  readonly root: string;
  readonly home: string;

  constructor() {
    this.root = mkdtempSync(path.join(tmpdir(), "atrium-test-"));
    this.home = path.join(this.root, "home");
    mkdirSync(this.home, { recursive: true });
  }

  env(extra: Record<string, string> = {}): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith("ATRIUM_")) env[key] = value;
    }
    env.HOME = this.home;
    env.ATRIUM_WEB_DIST = WEB_DIST;
    return { ...env, ...extra };
  }

  runCli(args: string[], options: CliOptions = {}): CliResult {
    const result = spawnSync(BUN_BIN, [CLI_ENTRY, ...args], {
      cwd: options.cwd ?? this.root,
      env: this.env(options.extraEnv),
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
  }

  runCliAsync(args: string[], options: CliOptions = {}): Promise<CliResult> {
    return new Promise((resolve) => {
      const child = spawn(BUN_BIN, [CLI_ENTRY, ...args], {
        cwd: options.cwd ?? this.root,
        env: this.env(options.extraEnv),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", (error) =>
        resolve({ code: 1, stdout, stderr: `${stderr}${error.message}` }),
      );
      child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    });
  }

  initGarden(name: string, dir?: string): GardenFixture {
    const gardenDir = dir ?? path.join(this.root, "gardens", name);
    mkdirSync(gardenDir, { recursive: true });
    const result = this.runCli(["init", gardenDir, "--name", name]);
    if (result.code !== 0) throw new Error(`init failed: ${result.stderr}\n${result.stdout}`);
    const garden = this.registry().gardens.find(
      (item) => path.resolve(item.path) === path.resolve(gardenDir),
    );
    if (!garden) throw new Error(`Garden ${name} missing from registry`);
    return {
      id: garden.id,
      name: garden.name,
      dir: gardenDir,
      dbPath: path.join(gardenDir, ".atrium", "atrium.sqlite"),
    };
  }

  registry(): { version: number; gardens: RegistryGarden[] } {
    return JSON.parse(readFileSync(path.join(this.home, ".atrium", "registry.json"), "utf8"));
  }

  runtimeFile(): string {
    return path.join(this.home, ".atrium", "daemon.json");
  }

  hasRuntimeFile(): boolean {
    return existsSync(this.runtimeFile());
  }

  readRuntime(): Runtime | null {
    try {
      return JSON.parse(readFileSync(this.runtimeFile(), "utf8")) as Runtime;
    } catch {
      return null;
    }
  }

  /** Start (or reuse) the daemon through `atrium open --no-browser` and return its URL. */
  async open(gardenRef?: string, options: CliOptions = {}): Promise<OpenResult> {
    const args = ["open", ...(gardenRef ? [gardenRef] : []), "--no-browser"];
    const result = this.runCli(args, options);
    if (result.code !== 0) throw new Error(`open failed: ${result.stderr}\n${result.stdout}`);
    const line = result.stdout.trim().split("\n").pop() ?? "";
    const url = new URL(line);
    const runtime = this.readRuntime();
    if (!runtime) throw new Error("Runtime file missing after atrium open");
    return {
      url,
      port: Number(url.port),
      token: url.searchParams.get("token") ?? "",
      gardenId: url.searchParams.get("garden"),
      pid: runtime.pid,
    };
  }

  async api<T>(
    open: OpenResult,
    apiPath: string,
    options: {
      token?: string | null;
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    const token = options.token === undefined ? open.token : options.token;
    if (token) headers.authorization = `Bearer ${token}`;
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`http://127.0.0.1:${open.port}${apiPath}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const body = (await response.json().catch(() => null)) as T;
    return { status: response.status, body };
  }

  async waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  async stopDaemon(): Promise<void> {
    const runtime = this.readRuntime();
    if (!runtime) return;
    try {
      process.kill(runtime.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (!this.hasRuntimeFile() && !isAlive(runtime.pid)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    try {
      process.kill(runtime.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }

  async dispose(): Promise<void> {
    await this.stopDaemon();
    rmSync(this.root, { recursive: true, force: true });
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Real SQLite precondition for stale-revision journeys: simulate a concurrent writer whose
 * live WebSocket event a page missed, without mocking browser networking.
 */
export function mutateGardenSqlite(
  dbPath: string,
  sql: string,
  params: Array<string | number | null> = [],
): void {
  const script = `import { Database } from "bun:sqlite";
const db = new Database(${JSON.stringify(dbPath)});
db.exec("PRAGMA busy_timeout = 5000");
db.prepare(${JSON.stringify(sql)}).run(...${JSON.stringify(params)});
db.close();`;
  const result = spawnSync(BUN_BIN, ["-e", script], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    throw new Error(
      `SQLite mutation failed: ${result.error?.message ?? result.stderr ?? result.stdout}`,
    );
  }
}
