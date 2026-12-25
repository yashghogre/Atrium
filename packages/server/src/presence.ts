/**
 * Machine-wide in-memory agent presence. One daemon owns every Garden, so sessions live here
 * once and carry the Garden id of their last Garden-scoped tool call. The UI shows a session on
 * the current Board when its Garden matches or when no Garden has been resolved yet; a
 * cross-Garden tool call moves the session to the other Garden.
 */
export const DEFAULT_PRESENCE_WINDOW_MS = 120_000;

export function presenceWindowMs(): number {
  const raw = process.env.ATRIUM_PRESENCE_WINDOW_MS;
  if (!raw) return DEFAULT_PRESENCE_WINDOW_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_PRESENCE_WINDOW_MS;
}

/** One viewing agent session as exposed over HTTP and WebSocket. */
export interface PresenceSession {
  session_id: string;
  label: string;
  client_name: string | null;
  client_version: string | null;
  garden_id: string | null;
  tool: string | null;
  last_tool_call: string | null;
  connected_at: string;
}

export interface PresenceSnapshot {
  sessions: PresenceSession[];
  count: number;
  window_ms: number;
}

export interface PresenceInput {
  session_id: string;
  label?: string | null;
  client_name?: string | null;
  client_version?: string | null;
  garden_id?: string | null;
  tool?: string | null;
}

interface StoredSession {
  sessionId: string;
  label: string;
  clientName: string | null;
  clientVersion: string | null;
  gardenId: string | null;
  tool: string | null;
  connectedAt: number;
  lastToolCallAt: number | null;
  viewing: boolean;
  ws: object | null;
}

function cleanLabel(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  return trimmed ? trimmed.slice(0, 120) : "Agent";
}

function cleanText(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
}

export class PresenceRegistry {
  readonly windowMs: number;
  private readonly sessions = new Map<string, StoredSession>();

  constructor(windowMs = presenceWindowMs()) {
    this.windowMs = windowMs;
  }

  private upsert(input: PresenceInput, now = Date.now()): StoredSession {
    let session = this.sessions.get(input.session_id);
    if (!session) {
      session = {
        sessionId: input.session_id,
        label: cleanLabel(input.label),
        clientName: cleanText(input.client_name),
        clientVersion: cleanText(input.client_version),
        gardenId: typeof input.garden_id === "string" ? input.garden_id : null,
        tool: cleanText(input.tool),
        connectedAt: now,
        lastToolCallAt: null,
        viewing: false,
        ws: null,
      };
      this.sessions.set(input.session_id, session);
      return session;
    }
    if (input.label !== undefined) session.label = cleanLabel(input.label);
    if (input.client_name !== undefined) session.clientName = cleanText(input.client_name);
    if (input.client_version !== undefined) {
      session.clientVersion = cleanText(input.client_version);
    }
    if (typeof input.garden_id === "string" && input.garden_id.length > 0) {
      session.gardenId = input.garden_id;
    }
    if (input.tool !== undefined) session.tool = cleanText(input.tool);
    return session;
  }

  /** Register or refresh metadata for a connected session. Returns true when it changed. */
  connect(input: PresenceInput, now = Date.now()): boolean {
    const session = this.upsert(input, now);
    session.connectedAt = now;
    return session.viewing;
  }

  /** Bind a keepalive WebSocket to a session so closing it removes the session. */
  attach(ws: object, input: PresenceInput, now = Date.now()): boolean {
    const session = this.upsert(input, now);
    session.ws = ws;
    return session.viewing;
  }

  /** Record a tool call: refreshes the viewing window and Garden association. */
  activity(input: PresenceInput, now = Date.now()): void {
    const session = this.upsert(input, now);
    session.lastToolCallAt = now;
    session.viewing = true;
  }

  /** Remove the session owned by a closing keepalive socket. */
  detach(ws: object): boolean {
    for (const [id, session] of this.sessions) {
      if (session.ws === ws) {
        this.sessions.delete(id);
        return true;
      }
    }
    return false;
  }

  disconnect(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  clear(): void {
    this.sessions.clear();
  }

  /** Expire sessions whose last tool call fell outside the window. Returns true on change. */
  sweep(now = Date.now()): boolean {
    let changed = false;
    for (const session of this.sessions.values()) {
      if (
        session.viewing &&
        session.lastToolCallAt !== null &&
        now - session.lastToolCallAt >= this.windowMs
      ) {
        session.viewing = false;
        changed = true;
      }
    }
    return changed;
  }

  snapshot(now = Date.now()): PresenceSnapshot {
    const sessions: PresenceSession[] = [];
    for (const session of this.sessions.values()) {
      const active =
        session.viewing &&
        session.lastToolCallAt !== null &&
        now - session.lastToolCallAt < this.windowMs;
      if (!active) continue;
      sessions.push({
        session_id: session.sessionId,
        label: session.label,
        client_name: session.clientName,
        client_version: session.clientVersion,
        garden_id: session.gardenId,
        tool: session.tool,
        last_tool_call:
          session.lastToolCallAt === null ? null : new Date(session.lastToolCallAt).toISOString(),
        connected_at: new Date(session.connectedAt).toISOString(),
      });
    }
    return { sessions, count: sessions.length, window_ms: this.windowMs };
  }
}
