import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { daemonLockFile, ensureAtriumHome, runtimeFile } from "@atrium/core";

export interface DaemonRuntime {
  pid: number;
  port: number;
  token: string;
  startedAt: number;
}

export interface SpawnSpec {
  cmd: string;
  args: string[];
}

export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

export function idleTimeoutMs(): number {
  const raw = process.env.ATRIUM_IDLE_TIMEOUT_MS;
  if (!raw) return DEFAULT_IDLE_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_IDLE_TIMEOUT_MS;
}

export function newToken(): string {
  return randomBytes(32).toString("hex");
}

export function readRuntime(): DaemonRuntime | null {
  let text: string;
  try {
    text = readFileSync(runtimeFile(), "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as Partial<DaemonRuntime>;
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.port === "number" &&
      typeof parsed.token === "string" &&
      typeof parsed.startedAt === "number"
    ) {
      return parsed as DaemonRuntime;
    }
  } catch {
    // Corrupt or half-written runtime file counts as stale.
  }
  return null;
}

/** Write the runtime file owner-only and atomically so readers never see partial JSON. */
export function writeRuntimeFile(runtime: DaemonRuntime): void {
  ensureAtriumHome();
  const file = runtimeFile();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort where chmod is unsupported.
  }
}

/** Remove the runtime file only when it still describes this daemon instance. */
export function removeRuntimeFileOwnedBy(token: string): void {
  const current = readRuntime();
  if (current && current.token !== token) return;
  rmSync(runtimeFile(), { force: true });
}

export async function checkHealth(runtime: DaemonRuntime, timeoutMs = 1000): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/api/health`, {
      headers: { authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { ok?: boolean; pid?: number };
    return body.ok === true && body.pid === runtime.pid;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Return a healthy daemon runtime, starting one detached when none answers.
 * Concurrent callers may each spawn a daemon; the lock in the daemon lets only one win.
 */
export async function ensureDaemon(
  spawnSpec: SpawnSpec,
  options: { timeoutMs?: number } = {},
): Promise<DaemonRuntime> {
  const existing = readRuntime();
  if (existing && (await checkHealth(existing))) return existing;

  const child = spawn(spawnSpec.cmd, spawnSpec.args, {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();

  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  let delay = 25;
  while (Date.now() < deadline) {
    await sleep(delay);
    const runtime = readRuntime();
    if (runtime && (await checkHealth(runtime))) return runtime;
    delay = Math.min(Math.round(delay * 1.5), 150);
  }
  throw new Error("Atrium daemon did not start in time.");
}

const LOCK_STALE_MS = 15_000;

interface LockInfo {
  pid: number;
  startedAt: number;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readLock(): LockInfo | null {
  try {
    const parsed = JSON.parse(readFileSync(daemonLockFile(), "utf8")) as Partial<LockInfo>;
    if (typeof parsed.pid === "number" && typeof parsed.startedAt === "number") {
      return parsed as LockInfo;
    }
  } catch {
    // Invalid lock file is stale.
  }
  return null;
}

/**
 * Try to become the machine-wide daemon. Returns false when another live daemon holds the lock.
 * A lock left behind by a dead process is removed once.
 */
export function acquireDaemonLock(): boolean {
  ensureAtriumHome();
  const lockFile = daemonLockFile();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockFile, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
      } finally {
        closeSync(fd);
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = readLock();
      if (info) {
        if (processAlive(info.pid)) return false;
      } else {
        // Unparseable lock: only steal it once it is clearly old.
        try {
          if (Date.now() - statSync(lockFile).mtimeMs < LOCK_STALE_MS) return false;
        } catch {
          continue;
        }
      }
      rmSync(lockFile, { force: true });
    }
  }
  return false;
}

export function releaseDaemonLock(): void {
  const info = readLock();
  if (info && info.pid !== process.pid) return;
  rmSync(daemonLockFile(), { force: true });
}

export function runtimeFileExists(): boolean {
  return existsSync(runtimeFile());
}
