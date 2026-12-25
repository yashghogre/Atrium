---
name: atrium
description: Work in an Atrium Garden through the Atrium MCP server. Use when a project has a `.atrium/atrium.sqlite` Garden or the user asks about their Atrium Boards.
---

# Atrium

Atrium is a local-first visual workspace where a person and coding agents share Boards in a Garden.
Each project Garden lives in `.atrium/atrium.sqlite`; agents reach it through the Atrium MCP server.

## Start here

- Call `list_boards` to see the Garden's Boards with their IDs, Spaces, types and card counts.
- The Map Board is the Garden's pinned overview. The Inbox Board holds quick captures and unfiled findings.
- Pass `garden_id` to target a Garden other than the one for the current project folder.
- Reads never create a Garden. Run `atrium init` in a project folder to create one.
