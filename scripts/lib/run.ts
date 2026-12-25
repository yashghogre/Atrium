import { spawnSync } from "node:child_process";

/** Run a command synchronously and throw with its output when it exits nonzero. */
export function run(command: string, args: string[], options: { cwd?: string } = {}): string {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: process.env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`Failed to run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const output = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
    throw new Error(
      `${command} ${args.join(" ")} exited with ${result.status ?? "no status"}${output ? `:\n${output}` : ""}`,
    );
  }
  return result.stdout ?? "";
}
