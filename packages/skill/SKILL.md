---
name: atrium
description: Work in an Atrium Garden through the Atrium MCP server. Use when a project has a `.atrium/atrium.sqlite` Garden or the user asks about their Atrium Boards.
---

# Atrium

Atrium is a local-first visual workspace where a person and coding agents plan, understand and track project work on shared Boards in a Garden.
Each project Garden lives in `.atrium/atrium.sqlite`; agents reach it through the Atrium MCP server over stdio (`atrium mcp`) or the daemon's authenticated loopback HTTP endpoint (`POST http://127.0.0.1:<port>/mcp` with `Authorization: Bearer <token>` from `~/.atrium/daemon.json`).

## Start here

1. Call `list_gardens` when you need to see which Gardens are registered on this machine.
2. Call `list_boards` to see the current Garden's Boards with their IDs, Spaces, types, card counts and revisions.
3. Call `get_board_outline` for a compact map of one Board before reading any Card bodies.
4. Call `get_context` to see what the person is looking at right now: active Board, selected Cards and diagram nodes, camera and recent changes.
5. Read full Card bodies with `get_node` and connected Cards with `get_subgraph`.
6. Re-sync with `changes_since` before editing or after a pause.
7. Read the topics below with `read_skill` (or the MCP resources) before changing a Board.

## Topics

| Topic | Read it for |
|---|---|
| `board-rules` | Spaces, Board types, Frames, Portals, Card kinds, status, tags, source links, revisions |
| `templates` | Built-in Templates and user-saved Templates |
| `recipes` | Agent workflow recipes: understanding, editing safely, tagging and status, review pointer |
| `review` | Agent review recipe: read code or ADRs, record findings as Cards, and use `validate_board` for deterministic checks |
| `schema` | Tool quick reference, Card body shapes, structured errors and MCP resources |

MCP resources mirror the bundled skill files at `atrium://skill/SKILL.md` and `atrium://skill/<topic>.md`.

## Rules that always apply

- Resolve the Garden from the project folder by default. Pass `garden_id` only for an explicit cross-Garden call.
- Read tools are safe: they never create a Garden, never write domain data, never bump revisions and never append to the change log. They also never create or edit `AGENTS.md`.
- Outlines and search return compact summaries with truncated snippets. Read full Card bodies with `get_node` and diagram graphs with `get_subgraph` or `get_diagram`.
- Pass `expected_rev` on every Board, Card, edge and Diagram update or delete (creates and Mermaid imports need none); on `stale_rev`, re-read the item and retry instead of guessing.
- One `patch_board` call is one transaction, one change row and one undo step.
- The person owns their undo history. Agents revert their own batches with `revert_change`.
- Never edit `AGENTS.md` from the app or from a recipe. If repository instructions should point at this skill, the person adds that line themselves.
