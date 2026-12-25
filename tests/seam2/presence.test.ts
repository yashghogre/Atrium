import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { callListBoards, connectMcp, type McpSession } from "../helpers/mcp";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

interface PresenceSessionDto {
  session_id: string;
  label: string;
  client_name: string | null;
  client_version: string | null;
  garden_id: string | null;
  tool: string | null;
  last_tool_call: string | null;
  connected_at: string;
}

interface PresenceResponse {
  sessions: PresenceSessionDto[];
  count: number;
  window_ms: number;
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readPresence(open: OpenResult): Promise<PresenceResponse> {
  const response = await ws.api<PresenceResponse>(open, "/api/presence");
  expect(response.status).toBe(200);
  return response.body;
}

async function waitForPresence(
  open: OpenResult,
  predicate: (presence: PresenceResponse) => boolean,
  label: string,
  timeoutMs = 4000,
): Promise<PresenceResponse> {
  const deadline = Date.now() + timeoutMs;
  let last = await readPresence(open);
  while (Date.now() < deadline) {
    if (predicate(last)) return last;
    await sleep(50);
    last = await readPresence(open);
  }
  throw new Error(`Timed out waiting for presence (${label}): ${JSON.stringify(last)}`);
}

test("presence lists viewing MCP sessions by handshake label, fallback, override, duplicates and disconnect", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const sessions: McpSession[] = [];
  try {
    expect((await ws.api(open, "/api/presence", { token: null })).status).toBe(401);

    const first = await connectMcp(ws, { cwd: garden.dir, clientName: "Claude Code Test" });
    sessions.push(first);
    // Connecting alone is not viewing until the session makes a tool call.
    expect((await readPresence(open)).count).toBe(0);
    expect((await callListBoards(first)).isError).toBe(false);

    let presence = await waitForPresence(
      open,
      (body) => body.sessions.some((session) => session.client_name === "Claude Code Test"),
      "first session",
    );
    expect(presence.count).toBe(1);
    expect(presence.window_ms).toBe(120_000);
    expect(presence.sessions[0]).toMatchObject({
      label: "Claude Code Test",
      client_name: "Claude Code Test",
      client_version: "0.1.0",
      garden_id: garden.id,
      tool: "list_boards",
    });
    expect(typeof presence.sessions[0]?.session_id).toBe("string");
    expect(typeof presence.sessions[0]?.last_tool_call).toBe("string");

    const second = await connectMcp(ws, { cwd: garden.dir, clientName: "Claude Code Test" });
    sessions.push(second);
    expect((await callListBoards(second)).isError).toBe(false);
    presence = await waitForPresence(
      open,
      (body) =>
        body.sessions.filter((session) => session.label === "Claude Code Test").length === 2,
      "duplicate labelled sessions",
    );
    expect(presence.count).toBe(2);
    expect(new Set(presence.sessions.map((session) => session.session_id)).size).toBe(2);

    const fallback = await connectMcp(ws, { cwd: garden.dir, clientName: " " });
    sessions.push(fallback);
    expect((await callListBoards(fallback)).isError).toBe(false);
    presence = await waitForPresence(
      open,
      (body) => body.sessions.some((session) => session.label === "Agent"),
      "fallback Agent label",
    );
    expect(presence.sessions.find((session) => session.label === "Agent")).toMatchObject({
      client_name: null,
      garden_id: garden.id,
    });

    const override = await connectMcp(ws, {
      cwd: garden.dir,
      clientName: "Ignored Client",
      extraEnv: { ATRIUM_AGENT_LABEL: "Override Bot" },
    });
    sessions.push(override);
    expect((await callListBoards(override)).isError).toBe(false);
    presence = await waitForPresence(
      open,
      (body) => body.sessions.some((session) => session.label === "Override Bot"),
      "override label",
    );
    expect(presence.sessions.find((session) => session.label === "Override Bot")).toMatchObject({
      client_name: "Ignored Client",
    });
    expect(presence.count).toBe(4);

    const beta = ws.initGarden("beta");
    expect((await callListBoards(override, { garden_id: beta.id })).isError).toBe(false);
    presence = await waitForPresence(
      open,
      (body) =>
        body.sessions.some(
          (session) => session.label === "Override Bot" && session.garden_id === beta.id,
        ),
      "cross-Garden tool call moves the Garden association",
    );
    expect(presence.count).toBe(4);

    await second.close();
    sessions.splice(sessions.indexOf(second), 1);
    presence = await waitForPresence(
      open,
      (body) =>
        body.sessions.filter((session) => session.label === "Claude Code Test").length === 1,
      "disconnect removes one duplicate session",
    );
    expect(presence.count).toBe(3);

    for (const session of sessions.splice(0)) await session.close();
    presence = await waitForPresence(open, (body) => body.count === 0, "all sessions removed");
    expect(presence.sessions).toEqual([]);
  } finally {
    for (const session of sessions) await session.close().catch(() => {});
  }
});

test("viewing window starts at a tool call, refreshes on later calls and expires without activity", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", {
    extraEnv: { ATRIUM_PRESENCE_WINDOW_MS: "1000" },
  });
  const session = await connectMcp(ws, { cwd: garden.dir, clientName: "Window Agent" });
  try {
    expect((await ws.api<PresenceResponse>(open, "/api/presence")).body.window_ms).toBe(1000);
    expect((await callListBoards(session)).isError).toBe(false);
    const first = await waitForPresence(
      open,
      (body) => body.sessions.length === 1,
      "session becomes viewing after a tool call",
    );
    const firstCall = Date.parse(first.sessions[0]?.last_tool_call ?? "");
    expect(Number.isFinite(firstCall)).toBe(true);

    // Wait most of the window, then make another call to refresh it.
    await sleep(650);
    expect((await callListBoards(session)).isError).toBe(false);
    const refreshed = await waitForPresence(
      open,
      (body) => {
        const last = body.sessions[0]?.last_tool_call;
        return (
          body.sessions.length === 1 &&
          last !== null &&
          last !== undefined &&
          Date.parse(last) > firstCall
        );
      },
      "another tool call refreshes the window",
    );

    // Past the first window, but still inside the refreshed one.
    await sleep(650);
    const stillViewing = await readPresence(open);
    expect(stillViewing.sessions.map((item) => item.session_id)).toEqual([
      refreshed.sessions[0]?.session_id,
    ]);

    const expired = await waitForPresence(
      open,
      (body) => body.count === 0,
      "session expires after the window",
    );
    expect(expired.sessions).toEqual([]);
  } finally {
    await session.close().catch(() => {});
  }
});
