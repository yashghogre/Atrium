/** Shared release layout: one version, five native platforms and two npm package layers. */

export const VERSION_RE = /^\d+\.\d+\.\d+$/;
export const TAG_RE = /^v\d+\.\d+\.\d+$/;
export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Repository slug assumed when no git remote or GITHUB_REPOSITORY is available. */
export const DEFAULT_REPO = "yashghogre/atrium";

export const LAUNCHER_PACKAGE = "@atrium/cli";

export interface PlatformSpec {
  /** Platform key used in archive names, e.g. "darwin-arm64". */
  name: string;
  /** Node/Bun process.platform value. */
  os: string;
  /** Node/Bun process.arch value. */
  cpu: string;
  /** npm package.json "os" value. */
  npmOs: string;
  /** npm package.json "cpu" value. */
  npmCpu: string;
  /** Executable file name on that platform. */
  binary: string;
  /** Release archive extension. */
  archiveExt: "tar.gz" | "zip";
}

export const PLATFORMS: readonly PlatformSpec[] = [
  {
    name: "darwin-arm64",
    os: "darwin",
    cpu: "arm64",
    npmOs: "darwin",
    npmCpu: "arm64",
    binary: "atrium",
    archiveExt: "tar.gz",
  },
  {
    name: "darwin-x64",
    os: "darwin",
    cpu: "x64",
    npmOs: "darwin",
    npmCpu: "x64",
    binary: "atrium",
    archiveExt: "tar.gz",
  },
  {
    name: "linux-x64",
    os: "linux",
    cpu: "x64",
    npmOs: "linux",
    npmCpu: "x64",
    binary: "atrium",
    archiveExt: "tar.gz",
  },
  {
    name: "linux-arm64",
    os: "linux",
    cpu: "arm64",
    npmOs: "linux",
    npmCpu: "arm64",
    binary: "atrium",
    archiveExt: "tar.gz",
  },
  {
    name: "windows-x64",
    os: "windows",
    cpu: "x64",
    npmOs: "win32",
    npmCpu: "x64",
    binary: "atrium.exe",
    archiveExt: "zip",
  },
];

export function findPlatform(name: string): PlatformSpec {
  const spec = PLATFORMS.find((platform) => platform.name === name);
  if (!spec) {
    throw new Error(
      `Unsupported platform "${name}". Expected one of: ${PLATFORMS.map((item) => item.name).join(", ")}.`,
    );
  }
  return spec;
}

/** Map the current runtime to one of the five release platforms, or null when unsupported. */
export function hostPlatform(
  os: string = process.platform,
  cpu: string = process.arch,
): PlatformSpec | null {
  const npmOs = os === "win32" ? "windows" : os;
  return PLATFORMS.find((platform) => platform.os === npmOs && platform.cpu === cpu) ?? null;
}

export function platformPackageName(platform: string): string {
  return `${LAUNCHER_PACKAGE}-${platform}`;
}

export function archiveName(tag: string, platform: PlatformSpec): string {
  return `atrium-${tag}-${platform.name}.${platform.archiveExt}`;
}

/** Accept "0.1.0" or "v0.1.0" and return the bare shared version. */
export function normalizeVersion(value: string): string {
  const version = value.trim().startsWith("v") ? value.trim().slice(1) : value.trim();
  if (!VERSION_RE.test(version)) {
    throw new Error(
      `Version "${value}" is malformed: expected X.Y.Z or vX.Y.Z (for example v0.1.0).`,
    );
  }
  return version;
}

/** Accept only the exact tag form vX.Y.Z. */
export function requireTag(value: string): string {
  if (!TAG_RE.test(value)) {
    throw new Error(`Tag "${value}" is malformed: expected vX.Y.Z (for example v0.1.0).`);
  }
  return value;
}

export function requireRepo(value: string): string {
  if (!REPO_RE.test(value)) {
    throw new Error(`Repository "${value}" is malformed: expected owner/repo.`);
  }
  return value;
}

export function defaultRepo(): string {
  const fromEnv = process.env.GITHUB_REPOSITORY?.trim();
  return fromEnv ? requireRepo(fromEnv) : DEFAULT_REPO;
}
