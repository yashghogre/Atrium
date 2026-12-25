#!/usr/bin/env bun
import { spawn } from "node:child_process";
import {
  ATRIUM_VERSION,
  findGardenByDir,
  findGardenDirFor,
  initGarden,
  initPersonalGarden,
  listGardens,
  resolveGarden,
  touchGarden,
} from "@atrium/core";
import { ensureDaemon, runDaemon, runMcpServer, type SpawnSpec } from "@atrium/server";

const VERSION = ATRIUM_VERSION;

const HELP = `atrium ${VERSION} — local-first visual workspace for you and your coding agents

Usage:
  atrium init [dir] [--name <name>]      Create a Garden in dir (default: current folder)
  atrium init --personal <name>          Create a personal Garden at ~/Atrium/<name>
  atrium list                            List registered Gardens
  atrium open [garden] [--no-browser]    Open a Garden in the Web UI (name, id or folder)
  atrium mcp                             Run the stdio MCP server for coding agents
  atrium --version                       Print the version
  atrium --help                          Show this help

Options for open:
  --no-browser, --print-url              Start the daemon and print the URL without opening a browser

Environment:
  ATRIUM_IDLE_TIMEOUT_MS                 Daemon idle timeout in milliseconds (default 1800000)
`;

/** How to launch a detached copy of this CLI as the daemon, from source or a compiled binary. */
function daemonSpawnSpec(): SpawnSpec {
  if (import.meta.path.startsWith("/$bunfs/")) {
    return { cmd: process.execPath, args: ["daemon"] };
  }
  return { cmd: process.execPath, args: [import.meta.path, "daemon"] };
}

function fail(message: string): never {
  console.error(`atrium: ${message}`);
  process.exit(1);
}

function parseInitArgs(args: string[]): { dir?: string; personal?: string; name?: string } {
  const result: { dir?: string; personal?: string; name?: string } = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === "--personal" || arg === "-p") {
      const value = args[i + 1];
      if (!value) fail("--personal needs a Garden name.");
      result.personal = value;
      i += 1;
    } else if (arg === "--name") {
      const value = args[i + 1];
      if (!value) fail("--name needs a value.");
      result.name = value;
      i += 1;
    } else if (arg.startsWith("-")) {
      fail(`Unknown option for init: ${arg}`);
    } else if (result.dir === undefined) {
      result.dir = arg;
    } else {
      fail("init accepts only one folder.");
    }
  }
  return result;
}

function cmdInit(args: string[]): void {
  const parsed = parseInitArgs(args);
  if (parsed.personal !== undefined && parsed.dir !== undefined) {
    fail("Use either a folder or --personal <name>, not both.");
  }
  let result: ReturnType<typeof initGarden>;
  try {
    result = parsed.personal
      ? initPersonalGarden(parsed.personal)
      : initGarden(parsed.dir ?? process.cwd(), { name: parsed.name });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const { garden, created } = result;
  const verb = created ? "Created" : "Garden already initialized:";
  console.log(`${verb} ${garden.name} (${garden.id})`);
  console.log(`  folder: ${garden.path}`);
  console.log(`  file:   ${garden.db_path}`);
  console.log("Next: atrium open");
}

function cmdList(): void {
  const gardens = listGardens();
  if (gardens.length === 0) {
    console.log("No Gardens registered yet. Run `atrium init` in a project folder.");
    return;
  }
  for (const garden of gardens) {
    console.log(`${garden.id}  ${garden.name}  ${garden.path}`);
  }
}

function launchBrowser(url: string): void {
  const command =
    process.platform === "darwin"
      ? { cmd: "open", args: [url] }
      : process.platform === "win32"
        ? { cmd: "cmd", args: ["/c", "start", "", url] }
        : { cmd: "xdg-open", args: [url] };
  try {
    const child = spawn(command.cmd, command.args, { detached: true, stdio: "ignore" });
    child.on("error", () => {
      console.error(`atrium: could not launch a browser; open this URL: ${url}`);
    });
    child.unref();
  } catch {
    console.error(`atrium: could not launch a browser; open this URL: ${url}`);
  }
}

async function cmdOpen(args: string[]): Promise<void> {
  let query: string | undefined;
  let noBrowser = false;
  for (const arg of args) {
    if (arg === "--no-browser" || arg === "--print-url") noBrowser = true;
    else if (arg.startsWith("-")) fail(`Unknown option for open: ${arg}`);
    else if (query === undefined) query = arg;
    else fail("open accepts only one Garden.");
  }

  let garden = query ? resolveGarden(query) : null;
  if (!garden && !query) {
    const dir = findGardenDirFor(process.cwd());
    garden = dir ? findGardenByDir(dir) : null;
  }
  if (!garden) {
    fail(
      query
        ? `No registered Garden matches "${query}". Run \`atrium list\` to see Gardens.`
        : "No Garden here. Run `atrium init` first, or `atrium open <garden>`.",
    );
  }

  let runtime: Awaited<ReturnType<typeof ensureDaemon>>;
  try {
    runtime = await ensureDaemon(daemonSpawnSpec());
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  touchGarden(garden.id);
  const url = `http://127.0.0.1:${runtime.port}/?token=${encodeURIComponent(runtime.token)}&garden=${encodeURIComponent(garden.id)}`;
  console.log(url);
  if (!noBrowser) launchBrowser(url);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(HELP);
    return;
  }
  if (command === "--version" || command === "-v") {
    console.log(VERSION);
    return;
  }
  switch (command) {
    case "init":
      cmdInit(rest);
      return;
    case "list":
      cmdList();
      return;
    case "open":
      await cmdOpen(rest);
      return;
    case "mcp":
      await runMcpServer({ spawnSpec: daemonSpawnSpec() });
      return;
    case "daemon":
      await runDaemon();
      return;
    default:
      console.error(`atrium: unknown command "${command}"\n`);
      console.log(HELP);
      process.exit(1);
  }
}

await main();
