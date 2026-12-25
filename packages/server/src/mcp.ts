import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAtriumMcpServer, resolveGardenForCall } from "./mcpServer";
import { ensureDaemon, type SpawnSpec } from "./runtime";

export { resolveGardenForCall };

/** Run the stdio MCP server entry (`atrium mcp`) against the machine-wide daemon. */
export async function runMcpServer(options: { spawnSpec: SpawnSpec }): Promise<void> {
  const handle = createAtriumMcpServer({
    connectDaemon: () => ensureDaemon(options.spawnSpec),
    keepalive: true,
    onClose: () => process.exit(0),
  });
  const transport = new StdioServerTransport();
  const exitCleanly = () => {
    handle.closeKeepalive();
    process.exit(0);
  };
  process.stdin.on("end", exitCleanly);
  process.once("SIGTERM", exitCleanly);
  process.once("SIGINT", exitCleanly);
  await handle.server.connect(transport);

  try {
    await handle.connectDaemon();
  } catch (error) {
    // Tool calls retry; keep the stdio server alive even if the daemon is slow to start.
    console.error(
      `[atrium mcp] daemon not ready yet: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
