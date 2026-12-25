import type { Server, ServerWebSocket } from "bun";
import { ConfirmationStore } from "./confirmations";
import { broadcastPresence } from "./events";
import { createHandler, type DaemonContext, resolveWebDist, type WsData } from "./http";
import { PresenceRegistry } from "./presence";
import {
  acquireDaemonLock,
  checkHealth,
  type DaemonRuntime,
  idleTimeoutMs,
  newToken,
  readRuntime,
  releaseDaemonLock,
  removeRuntimeFileOwnedBy,
  writeRuntimeFile,
} from "./runtime";

/** Run the machine-wide daemon until it is asked to stop or goes idle. */
export async function runDaemon(): Promise<void> {
  if (!acquireDaemonLock()) return;

  let server: Server<WsData> | null = null;
  let idleTimer: ReturnType<typeof setInterval> | null = null;
  let presenceTimer: ReturnType<typeof setInterval> | null = null;
  let context: DaemonContext | null = null;
  let runtime: DaemonRuntime | null = null;

  const shutdown = () => {
    if (idleTimer) clearInterval(idleTimer);
    idleTimer = null;
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = null;
    if (context) context.presence.clear();
    if (server) {
      try {
        server.stop(true);
      } catch {
        // Already stopped.
      }
      server = null;
    }
    if (context) {
      for (const store of context.stores.values()) {
        try {
          store.close();
        } catch {
          // Closing an already closed database is harmless.
        }
      }
      context.stores.clear();
    }
    if (runtime) {
      removeRuntimeFileOwnedBy(runtime.token);
      runtime = null;
    }
    releaseDaemonLock();
  };

  try {
    const existing = readRuntime();
    if (existing && (await checkHealth(existing))) {
      // Another daemon became healthy before us; release the lock and leave it running.
      releaseDaemonLock();
      return;
    }

    const token = newToken();
    const startedAt = Date.now();
    context = {
      token,
      pid: process.pid,
      port: 0,
      startedAt,
      lastActivity: startedAt,
      webDist: resolveWebDist(),
      stores: new Map(),
      confirmations: new ConfirmationStore(),
      wsClients: new Set<ServerWebSocket<WsData>>(),
      presence: new PresenceRegistry(),
      contexts: new Map(),
    };
    const ctx = context;
    const handler = createHandler(ctx);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: handler.fetch,
      websocket: handler.websocket,
    });

    ctx.port = server.port as number;
    runtime = { pid: process.pid, port: server.port as number, token, startedAt };
    writeRuntimeFile(runtime);

    const timeout = idleTimeoutMs();
    const tick = Math.max(25, Math.min(500, Math.floor(timeout / 4)));
    idleTimer = setInterval(() => {
      if (ctx.wsClients.size > 0) return;
      if (Date.now() - ctx.lastActivity >= timeout) {
        shutdown();
      }
    }, tick);

    const presenceTick = Math.max(25, Math.min(500, Math.floor(ctx.presence.windowMs / 4)));
    presenceTimer = setInterval(() => {
      if (ctx.presence.sweep()) broadcastPresence(ctx);
    }, presenceTick);

    const onSignal = () => {
      shutdown();
      process.exit(0);
    };
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);

    await new Promise<void>((resolve) => {
      const wait = () => {
        if (!runtime) {
          resolve();
          return;
        }
        setTimeout(wait, 50);
      };
      wait();
    });
  } finally {
    shutdown();
  }
}
