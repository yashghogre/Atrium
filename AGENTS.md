# Atrium repository guide

Atrium is a local-first visual workspace where a person and coding agents plan, understand, and track project work together on shared Boards. This repository holds the whole product: core domain, daemon, CLI, MCP server, and Web UI.

## Before changing behavior

- Read [GLOSSARY.md](GLOSSARY.md) for the domain vocabulary (Garden, Space, Board, Card, Frame, Portal, Template, Asset, Decoration). Use those names in code, UI, and docs.
- Read [docs/adr/](docs/adr/) for the architecture decisions: one SQLite file per Garden, own DOM/SVG board engine, Mermaid is a projection of the diagram graph, MCP is the agent interface with the CLI for setup, and the on-demand single-writer daemon.
- Read the focused notes in `docs/` when touching that area: `spaces-and-boards.md`, `card-properties.md`, `chart-cards.md`, `revisions-and-undo.md`, `gif-decorations.md`, `exports.md`.
- Agent-facing rules, templates, and recipes live in `packages/skill/`. That folder is the single source for `read_skill` and the `atrium://skill/` MCP resources; keep the files and loader in sync.
- Release and packaging setup (tag policy, npm packages, curl installer, workflow requirements) is documented in `docs/release.md`; user setup is in `README.md`.

## Layout

| Path | Contents |
|---|---|
| `packages/core` | Domain schemas, SQLite store and migrations, revisions/change log/undo, templates, diagram graph/layout/Mermaid, validation, assets, exports |
| `packages/server` | Bun daemon (HTTP + WebSocket), MCP stdio server, runtime/registry, presence, guidance |
| `packages/cli` | `atrium init`, `list`, `open`, `mcp` |
| `packages/skill` | Bundled Atrium agent skill topics |
| `apps/web` | React + Vite + Zustand Web UI, dark tokens, custom DOM/SVG board engine |
| `tests/seam1` | Real CLI process checks and daemon public HTTP + WebSocket API |
| `tests/seam2` | Real MCP stdio client against `atrium mcp` |
| `tests/seam3` | Playwright key human journeys in Chromium |

## Commands

Run these before calling work done:

```sh
bun install --frozen-lockfile
bun run typecheck
bun run lint
bun run format:check
bun run test:api
bun run test:mcp
bun run test:ui
bun run build
```

`bun run test:ui` builds `apps/web` before running Playwright. While iterating, run the narrowest file (`bun test tests/seam1/<file>.test.ts` or `bunx playwright test tests/seam3/<file>.spec.ts`), then the full checks. Format changed files with `bunx biome format --write <paths>`.

## Invariants

- All app writes go through the daemon/core transaction helpers. Board, Card, edge and Diagram updates and deletes require `expected_rev` (creates and Mermaid imports need none); a missing value returns `invalid`, a stale write returns `stale_rev`, and nothing changes. Every document mutation bumps revisions, appends one change-log row per batch, broadcasts over WebSocket, and respects the per-Garden read-only switch (writes return `forbidden`; only the switch-off call is exempt). Logging exceptions are explicit in `docs/revisions-and-undo.md`: content-addressed Asset and custom-icon caches, camera saves and Temporary Board touches.
- One MCP call or batch is one transaction, one change-log row, and one undo step. The person's undo only reverts the person's own edits; agents revert via `revert_change`.
- Migrations in `packages/core/src/migrations.ts` are append-only. Add a new version; never edit an applied migration.
- Agents act through MCP tools only; there is no raw SQL tool. The CLI is limited to setup, opening, and `mcp`. `atrium init` creates `.atrium/atrium.sqlite` and a self-ignoring `.atrium/.gitignore`; the app never edits a user's `AGENTS.md` or root `.gitignore`.
- Mermaid is generated from the typed diagram graph with stable node/edge IDs. Canvas-only data (positions, GIF decorations) never changes Mermaid semantics; decorations are at most an optional `%% gif` comment.
- Assets are content-addressed by SHA-256 and shared by reference. Structured exports reference Assets instead of inlining audio/video; static renders show one frame of GIF Decorations.
- One shared version (`0.1.0` currently) across every package and the git tag `vX.Y.Z`. v0.1.0 is dark-only and uses CSS colour tokens.

## Tests

Tests live only at the three public seams above. Add pure unit tests only for tricky pure logic where a seam test would be slow or obscure. Use a fresh temp `HOME` and Garden per test and real daemon, SQLite, MCP stdio, and Chromium. Mock only the external GIF provider and the clock. Keep one place per behaviour, no snapshots or coverage gates, and update or delete tests in the same change that changes behaviour. Do not leave skipped, commented, or future tests.
