# On-demand machine-wide daemon as the single writer

One local daemon on the machine owns writes for every registered garden. The UI uses HTTP + WebSocket, the MCP server connects to it, and it starts on first use, binds an OS-assigned port on `127.0.0.1` (recorded with a token in `~/.atrium/daemon.json`), and exits after an idle timeout. This keeps SQLite writes serialized — row revision checks turn conflicts into visible errors instead of lost edits — and lets the app push live updates and agent presence. Starting it only when needed avoids a permanently running process or a fixed port; the alternative, every client opening the file directly, loses live sync and makes concurrent writers harder to reason about.

## Consequences

- First use after an idle pause pays a short cold start.
- The daemon is loopback-only and token-protected.
