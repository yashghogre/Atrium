import { type Actor, agentActor, type ChangeEventData, PERSON_ACTOR } from "@atrium/core";
import type { DaemonContext } from "./http";

export interface ChangeEvent extends ChangeEventData {
  type: "change";
  garden_id: string;
  /** Browser tab id echoed so the writer can ignore its own event. */
  origin: string | null;
}

function decodeHeaderLabel(raw: string | null): string | null {
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Trusted actor header on authenticated daemon requests: MCP forwards the agent label
 * from its handshake as `x-atrium-actor`; UI/HTTP writes default to person.
 */
export function actorFromRequest(request: Request): Actor {
  const kind = request.headers.get("x-atrium-actor-kind");
  if (kind !== "agent") return PERSON_ACTOR;
  const label = decodeHeaderLabel(request.headers.get("x-atrium-actor"));
  return agentActor(label ?? "Agent");
}

export function originFromRequest(request: Request): string | null {
  const origin = request.headers.get("x-atrium-origin")?.trim();
  if (!origin) return null;
  return origin.slice(0, 120);
}

export function eventEnvelope(
  gardenId: string,
  origin: string | null,
  data: ChangeEventData,
): ChangeEvent {
  return { type: "change", garden_id: gardenId, origin, ...data };
}

function sendToClients(ctx: DaemonContext, payload: string): void {
  for (const ws of ctx.wsClients) {
    try {
      ws.send(payload);
    } catch {
      // A closing socket must not break the write that already committed.
    }
  }
}

export function broadcastEvent(ctx: DaemonContext, event: ChangeEvent): void {
  sendToClients(ctx, JSON.stringify(event));
}

export function broadcastPresence(ctx: DaemonContext): void {
  sendToClients(ctx, JSON.stringify({ type: "presence", ...ctx.presence.snapshot() }));
}

export function broadcastChange(
  ctx: DaemonContext,
  gardenId: string,
  origin: string | null,
  data: ChangeEventData,
): void {
  broadcastEvent(ctx, eventEnvelope(gardenId, origin, data));
}
