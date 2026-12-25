#!/usr/bin/env node

// Thin launcher for the @atrium/cli package. Resolves the platform-specific
// optional dependency and runs its compiled atrium binary with inherited stdio.

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const PLATFORMS = {
  "darwin-arm64": { pkg: "@atrium/cli-darwin-arm64", binary: "atrium" },
  "darwin-x64": { pkg: "@atrium/cli-darwin-x64", binary: "atrium" },
  "linux-x64": { pkg: "@atrium/cli-linux-x64", binary: "atrium" },
  "linux-arm64": { pkg: "@atrium/cli-linux-arm64", binary: "atrium" },
  "win32-x64": { pkg: "@atrium/cli-windows-x64", binary: "atrium.exe" },
};

function fail(message) {
  process.stderr.write(`atrium: ${message}\n`);
  process.exit(1);
}

const key = `${process.platform}-${process.arch}`;
const target = PLATFORMS[key];
if (!target) {
  fail(
    `Unsupported platform ${key}. Supported platforms: ${Object.keys(PLATFORMS).join(", ")}. ` +
      "On macOS or Linux you can also install with the curl installer.",
  );
}

let packageJsonPath;
try {
  packageJsonPath = require.resolve(`${target.pkg}/package.json`, { paths: [__dirname] });
} catch {
  fail(
    `The platform package ${target.pkg} is not installed. ` +
      "Reinstall @atrium/cli without --no-optional (for example: npm i -g @atrium/cli), " +
      "or use the curl installer on macOS or Linux.",
  );
}

const binary = path.join(path.dirname(packageJsonPath), "bin", target.binary);
if (!fs.existsSync(binary)) {
  fail(
    `The platform package ${target.pkg} is missing bin/${target.binary}. Reinstall @atrium/cli.`,
  );
}

const child = spawn(binary, process.argv.slice(2), { stdio: "inherit" });
child.on("error", (error) => {
  fail(`Could not start ${binary}: ${error.message}`);
});

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on("exit", (code, signal) => {
  if (signal) {
    try {
      process.kill(process.pid, signal);
    } catch {
      process.exit(1);
    }
    return;
  }
  process.exit(code === null ? 1 : code);
});
