#!/usr/bin/env bun
/**
 * Smoke test a compiled Atrium artifact on the current OS:
 *   atrium --version, atrium init, atrium list, atrium open --no-browser,
 *   authenticated HTTP reads (health, gardens, boards) and the web UI shell,
 *   then `atrium mcp` -> list_boards through a real MCP stdio client.
 *
 * Runs in a fresh temporary HOME and project folder and always tries to stop
 * the daemon and remove the temporary folders before exiting.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { hostPlatform, normalizeVersion, PLATFORMS } from "./lib/release-config";

const USAGE = `Usage: bun run scripts/smoke-release.ts (--stage <dir> | --binary <path>) [--version <X.Y.Z|vX.Y.Z>] [--platform <name>]`;

interface Args {
  stage?: string;
  binary?: string;
  version?: string;
  platform?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    }
    const value = argv[index + 1];
    if (arg === "--stage" || arg === "--binary" || arg === "--version" || arg === "--platform") {
      if (!value) throw new Error(`Missing value for ${arg}.`);
      const key = arg.slice(2) as keyof Args;
      args[key] = value;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}. ${USAGE}`);
    }
  }
  if (!args.stage && !args.binary) throw new Error(USAGE);
  return args;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isolatedEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith("ATRIUM_")) continue;
    if (/^(home|userprofile)$/i.test(key)) continue;
    env[key] = value;
  }
  env.HOME = home;
  env.USERPROFILE = home;
  env.ATRIUM_IDLE_TIMEOUT_MS = "60000";
  return env;
}

async function stopDaemon(home: string): Promise<void> {
  let pid: number | null = null;
  try {
    const runtime = JSON.parse(readFileSync(path.join(home, ".atrium", "daemon.json"), "utf8")) as {
      pid?: unknown;
    };
    if (typeof runtime.pid === "number") pid = runtime.pid;
  } catch {
    // No runtime file: the daemon never started or already exited.
  }
  if (pid === null) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && isAlive(pid)) {
    await sleep(50);
  }
  if (isAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(
  binary: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
): CliResult {
  const result = spawnSync(binary, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: 45_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`Could not run atrium ${args.join(" ")}: ${result.error.message}`);
  }
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function expectSuccess(label: string, result: CliResult): string {
  if (result.status !== 0) {
    throw new Error(
      `${label} failed (exit ${result.status}).\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
  return result.stdout;
}

function parseBoardList(response: unknown): {
  garden: { id?: string };
  boards: Array<{ space?: string; type?: string }>;
} {
  const result = response as {
    isError?: boolean;
    content?: unknown;
    structuredContent?: unknown;
  };
  const textBlock = Array.isArray(result.content)
    ? (result.content as Array<{ type?: string; text?: string }>).find(
        (block) => block.type === "text",
      )
    : undefined;
  if (result.isError) {
    throw new Error(`list_boards returned an error: ${textBlock?.text ?? "unknown error"}`);
  }
  const payload = result.structuredContent ?? (textBlock?.text ? JSON.parse(textBlock.text) : null);
  if (!payload || typeof payload !== "object") {
    throw new Error("list_boards returned no structured result.");
  }
  return payload as { garden: { id?: string }; boards: Array<{ space?: string; type?: string }> };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const host = hostPlatform();
  if (args.platform) {
    if (!PLATFORMS.some((platform) => platform.name === args.platform)) {
      throw new Error(`Unknown platform "${args.platform}".`);
    }
    if (!host || host.name !== args.platform) {
      throw new Error(
        `Smoke test for ${args.platform} must run on a native ${args.platform} host; this host is ${host?.name ?? `${process.platform}-${process.arch}`}.`,
      );
    }
  }

  const spec = host;
  let binary: string;
  if (args.stage) {
    if (!spec && args.platform) throw new Error(`Unsupported host platform for ${args.platform}.`);
    const stageDir = path.resolve(args.stage);
    if (!existsSync(stageDir)) throw new Error(`Stage directory not found: ${stageDir}`);
    binary = path.join(
      stageDir,
      spec?.binary ?? (process.platform === "win32" ? "atrium.exe" : "atrium"),
    );
    if (!existsSync(binary)) throw new Error(`Compiled binary not found: ${binary}`);
    const webIndex = path.join(stageDir, "web", "index.html");
    if (!existsSync(webIndex)) throw new Error(`Web assets not found next to binary: ${webIndex}`);
  } else {
    binary = path.resolve(args.binary as string);
    if (!existsSync(binary)) throw new Error(`Binary not found: ${binary}`);
  }
  if (!spec) {
    throw new Error(
      `Unsupported host platform ${process.platform}-${process.arch}; supported: ${PLATFORMS.map((item) => item.name).join(", ")}.`,
    );
  }

  const expectedVersion = args.version ? normalizeVersion(args.version) : null;
  const root = mkdtempSync(path.join(tmpdir(), "atrium-smoke-"));
  const home = path.join(root, "home");
  const projectDir = path.join(root, "project");
  mkdirSync(home, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  const env = isolatedEnv(home);
  let passed = false;

  try {
    const version = expectSuccess(
      "atrium --version",
      runCli(binary, ["--version"], projectDir, env),
    ).trim();
    if (expectedVersion !== null && version !== expectedVersion) {
      throw new Error(`atrium --version printed "${version}", expected "${expectedVersion}".`);
    }
    console.log(`[smoke] version: ${version} (${spec.name})`);

    const initOutput = expectSuccess(
      "atrium init",
      runCli(binary, ["init", "--name", "smoke-garden"], projectDir, env),
    );
    if (!initOutput.includes("Created smoke-garden")) {
      throw new Error(`atrium init did not report creating the Garden:\n${initOutput}`);
    }
    const gardenDb = path.join(projectDir, ".atrium", "atrium.sqlite");
    if (!existsSync(gardenDb)) throw new Error(`Garden database missing at ${gardenDb}`);
    const registry = JSON.parse(
      readFileSync(path.join(home, ".atrium", "registry.json"), "utf8"),
    ) as { gardens?: Array<{ id: string; name: string; path: string }> };
    const garden = registry.gardens?.find((item) => item.name === "smoke-garden");
    if (!garden) throw new Error("Garden was not registered in the temporary HOME.");
    console.log(`[smoke] init + registry: ${garden.id}`);

    const listOutput = expectSuccess("atrium list", runCli(binary, ["list"], projectDir, env));
    if (!listOutput.includes(garden.id) || !listOutput.includes("smoke-garden")) {
      throw new Error(`atrium list did not show the Garden:\n${listOutput}`);
    }
    console.log("[smoke] list: Garden listed");

    const openOutput = expectSuccess(
      "atrium open --no-browser",
      runCli(binary, ["open", "--no-browser"], projectDir, env),
    );
    const urlLine = openOutput
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "")
      .pop();
    if (!urlLine) throw new Error("atrium open printed no URL.");
    const openUrl = new URL(urlLine.trim());
    const token = openUrl.searchParams.get("token");
    if (!token) throw new Error(`atrium open URL has no token: ${urlLine}`);
    const base = openUrl.origin;

    const unauthorized = await fetch(`${base}/api/health`);
    if (unauthorized.status !== 401) {
      throw new Error(`Unauthenticated /api/health returned ${unauthorized.status}, expected 401.`);
    }

    async function apiGet(apiPath: string): Promise<Response> {
      return fetch(`${base}${apiPath}`, {
        headers: { authorization: `Bearer ${token}` },
      });
    }

    const healthResponse = await apiGet("/api/health");
    if (healthResponse.status !== 200) {
      throw new Error(`GET /api/health returned ${healthResponse.status}.`);
    }
    const health = (await healthResponse.json()) as { ok?: boolean; version?: string };
    if (health.ok !== true) throw new Error("GET /api/health did not return ok: true.");
    if (health.version !== version) {
      throw new Error(
        `GET /api/health returned version ${health.version ?? "(none)"}, expected ${version}.`,
      );
    }

    const gardensResponse = await apiGet("/api/gardens");
    if (gardensResponse.status !== 200) {
      throw new Error(`GET /api/gardens returned ${gardensResponse.status}.`);
    }
    const gardensPayload = (await gardensResponse.json()) as {
      gardens?: Array<{ id?: string }>;
    };
    if (!gardensPayload.gardens?.some((item) => item.id === garden.id)) {
      throw new Error("GET /api/gardens did not include the initialized Garden.");
    }

    const boardsResponse = await apiGet(`/api/gardens/${encodeURIComponent(garden.id)}/boards`);
    if (boardsResponse.status !== 200) {
      throw new Error(`GET boards returned ${boardsResponse.status}.`);
    }
    const boardsPayload = (await boardsResponse.json()) as {
      boards?: Array<{ space?: string; type?: string }>;
    };
    const boards = boardsPayload.boards ?? [];
    if (
      !boards.some((board) => board.space === "map") ||
      !boards.some((board) => board.space === "inbox")
    ) {
      throw new Error("Boards response is missing the Map or Inbox board.");
    }
    console.log("[smoke] HTTP: health, gardens and boards read with token");

    const uiResponse = await fetch(`${base}/`);
    if (uiResponse.status !== 200) {
      throw new Error(`GET / returned ${uiResponse.status}; web assets are missing.`);
    }
    const uiHtml = await uiResponse.text();
    if (!uiHtml.includes('id="root"')) {
      throw new Error("GET / did not serve the Atrium web UI shell.");
    }
    const assetMatch = /src="([^"]+\.js)"/.exec(uiHtml);
    if (!assetMatch) throw new Error("Web UI shell does not reference a JavaScript asset.");
    const assetUrl = new URL(assetMatch[1] as string, `${base}/`);
    const assetResponse = await fetch(assetUrl);
    if (assetResponse.status !== 200 || (await assetResponse.arrayBuffer()).byteLength < 100) {
      throw new Error(`Web UI asset ${assetUrl.pathname} was not served correctly.`);
    }
    console.log("[smoke] web: UI shell and JS asset served from packaged web/");

    const transport = new StdioClientTransport({
      command: binary,
      args: ["mcp"],
      cwd: projectDir,
      env,
      stderr: "pipe",
    });
    let mcpStderr = "";
    transport.stderr?.on("data", (chunk) => {
      mcpStderr += String(chunk);
    });
    const client = new Client({ name: "atrium-release-smoke", version: version });
    try {
      await client.connect(transport);
      const serverInfo = client.getServerVersion();
      if (!serverInfo || serverInfo.name !== "atrium" || serverInfo.version !== version) {
        throw new Error(
          `MCP serverInfo reported ${serverInfo?.name ?? "(none)"} ${serverInfo?.version ?? "(none)"}, expected atrium ${version}.`,
        );
      }
      const response = await client.callTool({ name: "list_boards", arguments: {} });
      const payload = parseBoardList(response);
      if (payload.garden.id !== garden.id) {
        throw new Error(
          `MCP list_boards resolved Garden ${payload.garden.id ?? "(none)"}, expected ${garden.id}.`,
        );
      }
      if (!payload.boards.some((board) => board.space === "map")) {
        throw new Error("MCP list_boards did not include the Map board.");
      }
    } catch (error) {
      const detail = mcpStderr.trim();
      throw new Error(
        `MCP list_boards smoke failed: ${error instanceof Error ? error.message : String(error)}${detail ? `\nMCP stderr:\n${detail}` : ""}`,
      );
    } finally {
      await client.close().catch(() => {});
    }
    console.log("[smoke] MCP: list_boards returned the Garden's boards through atrium mcp");
    console.log(`[smoke] passed: ${spec.name} (${version})`);
    passed = true;
  } finally {
    await stopDaemon(home);
    if (!passed) {
      // Keep nothing behind even when a step failed.
      console.error("[smoke] failed; cleaning up temporary HOME and project");
    }
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      console.error(
        `[smoke] warning: could not remove ${root}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

main().catch((error) => {
  console.error(`smoke-release: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
