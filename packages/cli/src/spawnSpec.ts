import type { SpawnSpec } from "@atrium/server";

/**
 * True for both Bun embedded runtime layouts: POSIX `/$bunfs/root` and Windows
 * `B:\~BUN\root`. Compiled binaries must spawn themselves with `daemon`; source
 * runs spawn the Bun executable with the script path.
 */
export function isEmbeddedBunPath(modulePath: string): boolean {
  const normalized = modulePath.replace(/\\/g, "/");
  return (
    normalized.startsWith("/$bunfs/") ||
    normalized.includes("/~BUN/") ||
    /^[A-Za-z]:\/~BUN\//i.test(normalized)
  );
}

export function daemonSpawnSpecFor(execPath: string, modulePath: string): SpawnSpec {
  if (isEmbeddedBunPath(modulePath)) {
    return { cmd: execPath, args: ["daemon"] };
  }
  return { cmd: execPath, args: [modulePath, "daemon"] };
}
