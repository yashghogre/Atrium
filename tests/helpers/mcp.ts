import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { BUN_BIN, CLI_ENTRY, type TestWorkspace } from "./workspace";

export interface McpSession {
  client: Client;
  transport: StdioClientTransport;
  close: () => Promise<void>;
}

/** Drive the real `atrium mcp` stdio entry with a real MCP client. */
export async function connectMcp(
  workspace: TestWorkspace,
  options: { cwd: string; extraEnv?: Record<string, string> },
): Promise<McpSession> {
  const transport = new StdioClientTransport({
    command: BUN_BIN,
    args: [CLI_ENTRY, "mcp"],
    cwd: options.cwd,
    env: workspace.env(options.extraEnv),
    stderr: "pipe",
  });
  const client = new Client({ name: "atrium-seam-test", version: "0.1.0" });
  await client.connect(transport);
  return {
    client,
    transport,
    close: async () => {
      await client.close();
    },
  };
}

export interface ListBoardsResult {
  garden: { id: string; name: string; path: string };
  boards: Array<{
    id: string;
    space: string;
    type: string;
    title: string;
    card_count: number;
  }>;
}

export interface ToolCallOutcome<T = unknown> {
  isError: boolean;
  result?: T;
  error?: { code: string; message: string };
}

/** Call any MCP tool and parse its structured result or structured error payload. */
export async function callTool<T = unknown>(
  session: McpSession,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCallOutcome<T>> {
  const response = await session.client.callTool({ name, arguments: args });
  const textBlock = Array.isArray(response.content)
    ? (response.content as Array<{ type: string; text?: string }>).find(
        (block) => block.type === "text",
      )
    : undefined;
  const text = textBlock?.text ?? "";
  const parsed = text ? JSON.parse(text) : null;
  if (response.isError) {
    return { isError: true, error: parsed?.error };
  }
  const result = (response.structuredContent ?? parsed) as T;
  return { isError: false, result };
}

/** Call list_boards and read its structured result, or its structured error payload. */
export async function callListBoards(
  session: McpSession,
  args: { garden_id?: string } = {},
): Promise<{
  isError: boolean;
  result?: ListBoardsResult;
  error?: { code: string; message: string };
}> {
  const response = await session.client.callTool({ name: "list_boards", arguments: args });
  const textBlock = Array.isArray(response.content)
    ? (response.content as Array<{ type: string; text?: string }>).find(
        (block) => block.type === "text",
      )
    : undefined;
  const text = textBlock?.text ?? "";
  const parsed = text ? JSON.parse(text) : null;
  if (response.isError) {
    return { isError: true, error: parsed?.error };
  }
  const result = (response.structuredContent ?? parsed) as ListBoardsResult;
  return { isError: false, result };
}
