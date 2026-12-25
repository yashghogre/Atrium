# Atrium

Atrium is a local-first visual workspace where one person and their coding
agents plan, understand, and track project work together on shared Boards. Each
project has one Garden stored in `.atrium/atrium.sqlite`; the `atrium` CLI creates
and opens Gardens and provides the stdio MCP entry for coding agents.

## Install

With npm or Bun (Node.js is required, Bun is not):

```sh
npm install -g @atrium/cli
# or: bun add -g @atrium/cli
# one-off: npx @atrium/cli init
```

The npm package is scoped as `@atrium/cli` because the unscoped `atrium` name is
already taken on npm. Platform binaries are installed as optional dependencies.

On macOS and Linux without Node or Bun, use the curl installer:

```sh
curl -fsSL https://github.com/yashghogre/atrium/releases/latest/download/install.sh | sh
```

Install a specific version into a chosen directory:

```sh
curl -fsSL https://github.com/yashghogre/atrium/releases/download/v0.1.0/install.sh | sh -s -- \
  --version v0.1.0 --dir "$HOME/.local/bin"
```

The installer verifies SHA-256 before installing `atrium` and its `web/` assets.
Windows can use npm or the `atrium-vX.Y.Z-windows-x64.zip` release archive.
Replace `yashghogre/atrium` with the repository slug if it differs; the
installer also accepts `--repo OWNER/REPO` or `ATRIUM_REPO`.

## Quick start

```sh
atrium init                  # create .atrium/atrium.sqlite in the current folder
atrium open                  # start the local daemon and open the Web UI
atrium list                  # list registered Gardens
atrium mcp                   # stdio MCP server entry for coding agents
```

## MCP transports

Agents can connect over stdio with `atrium mcp`, or over the daemon's loopback HTTP
MCP endpoint. `atrium open` starts the daemon and writes its OS-assigned port and
bearer token to `~/.atrium/daemon.json` (owner-only). Every HTTP MCP request must
send the token:

```sh
curl -sS -X POST "http://127.0.0.1:<port>/mcp" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"my-client","version":"1.0.0"}}}'
```

Both transports expose the same tools, schemas, annotations, actor labels,
confirmation flows and structured errors. The HTTP endpoint is loopback-only and
requires the bearer token; unauthenticated or wrong-token requests get `401`.
MCP clients using streamable HTTP keep the `Mcp-Session-Id` response header on
later requests. The default Garden is resolved from the daemon's project folder;
pass `garden_id` for other registered Gardens.

## Development

```sh
bun install --frozen-lockfile
bun run build                # build web assets and compile dist/atrium
bun run test:api             # seam 1: daemon HTTP + WebSocket
bun run test:mcp             # seam 2: MCP stdio
bun run test:ui              # seam 3: Playwright browser journeys
bun run check:version        # all packages share one version
```

See [docs/release.md](docs/release.md) for the release pipeline, installer
details, npm trusted publishing setup, and rollback steps.
