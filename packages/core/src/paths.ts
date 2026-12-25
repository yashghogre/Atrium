import { homedir } from "node:os";
import path from "node:path";

/** Resolve HOME the same way on every platform so tests can isolate it. */
export function homeDir(): string {
  return process.env.HOME || homedir();
}

/** Machine-wide Atrium directory: registry, daemon runtime file and lock. */
export function atriumHome(): string {
  return path.join(homeDir(), ".atrium");
}

export function registryFile(): string {
  return path.join(atriumHome(), "registry.json");
}

export function runtimeFile(): string {
  return path.join(atriumHome(), "daemon.json");
}

/** Machine-wide user settings (GIF provider key and pack opt-in), stored owner-only. */
export function settingsFile(): string {
  return path.join(atriumHome(), "settings.json");
}

export function daemonLockFile(): string {
  return path.join(atriumHome(), "daemon.lock");
}

/** Default location of a personal Garden: ~/Atrium/<name>. */
export function personalGardenDir(name: string): string {
  return path.join(homeDir(), "Atrium", name);
}

export function gardenDatabasePath(gardenDir: string): string {
  return path.join(gardenDir, ".atrium", "atrium.sqlite");
}
