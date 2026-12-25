# MCP is the agent interface; the CLI is for setup and scripts

Agents talk to Atrium through the Atrium MCP server only: domain tools for understanding, creating, editing and diagrams. The same 35 tools are exposed over stdio (`atrium mcp`, launched by the agent client) and over the daemon's loopback HTTP MCP endpoint (`POST /mcp`, authorized with the daemon bearer token). There is no raw SQL tool. The `atrium` CLI exists for people and scripts — `atrium init` creates a garden in a new project, `atrium open`, `atrium list`, and `atrium mcp`. Rules about when to make a board and how to track progress live in the agent's skill and the project's `AGENTS.md`, outside the app. Domain tools beat raw SQL because schema details stay out of prompts and unsafe operations are impossible to express.

## Consequences

- Agents never need the CLI; `create_garden` over MCP stays available for explicit, project-scoped creation.
- Every write is validated, revision-checked and audited.
