import { randomBytes } from "node:crypto";

export type DeletionOperation =
  "delete_nodes" | "delete_edges" | "delete_diagram_elements" | "revert_change";

export interface DeletionTarget {
  id: string;
  expected_rev: number;
}

export interface ConfirmationRequest {
  gardenId: string;
  actorKey: string;
  operation: DeletionOperation;
  targets: DeletionTarget[];
}

export interface IssuedConfirmation {
  token: string;
  expiresAt: number;
  expires_at: string;
}

export class ConfirmationError extends Error {
  readonly code: "invalid" | "forbidden";

  constructor(code: "invalid" | "forbidden", message: string) {
    super(message);
    this.name = "ConfirmationError";
    this.code = code;
  }
}

export const DEFAULT_CONFIRM_TTL_MS = 120_000;

export function confirmationTtlMs(): number {
  const raw = process.env.ATRIUM_CONFIRM_TTL_MS;
  if (!raw) return DEFAULT_CONFIRM_TTL_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_CONFIRM_TTL_MS;
}

function canonicalTargets(targets: readonly DeletionTarget[]): string {
  return [...targets]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((target) => `${target.id}:${target.expected_rev}`)
    .join("|");
}

interface ConfirmationEntry extends ConfirmationRequest {
  expiresAt: number;
  used: boolean;
}

/**
 * Single-use, short-lived confirmation tokens for two-step deletes. Bound to the Garden,
 * actor, operation and exact target ids/revisions; kept in daemon memory.
 */
export class ConfirmationStore {
  private readonly entries = new Map<string, ConfirmationEntry>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private prune(): void {
    const current = this.now();
    for (const [token, entry] of this.entries) {
      if (current > entry.expiresAt) this.entries.delete(token);
    }
  }

  issue(request: ConfirmationRequest): IssuedConfirmation {
    this.prune();
    const token = randomBytes(24).toString("hex");
    const expiresAt = this.now() + confirmationTtlMs();
    this.entries.set(token, {
      gardenId: request.gardenId,
      actorKey: request.actorKey,
      operation: request.operation,
      targets: request.targets.map((target) => ({ ...target })),
      expiresAt,
      used: false,
    });
    return { token, expiresAt, expires_at: new Date(expiresAt).toISOString() };
  }

  verify(token: unknown, request: ConfirmationRequest): string {
    if (typeof token !== "string" || token.trim() === "") {
      throw new ConfirmationError(
        "invalid",
        "confirmation_token is required. Call again with dry_run: true to get a token.",
      );
    }
    const entry = this.entries.get(token);
    if (!entry) {
      throw new ConfirmationError(
        "invalid",
        "Confirmation token is not valid. Call again with dry_run: true to get a new token.",
      );
    }
    if (entry.used) {
      throw new ConfirmationError(
        "invalid",
        "Confirmation token was already used. Call again with dry_run: true to get a new token.",
      );
    }
    if (this.now() > entry.expiresAt) {
      this.entries.delete(token);
      throw new ConfirmationError(
        "invalid",
        "Confirmation token has expired. Call again with dry_run: true to get a new token.",
      );
    }
    if (
      entry.gardenId !== request.gardenId ||
      entry.actorKey !== request.actorKey ||
      entry.operation !== request.operation ||
      canonicalTargets(entry.targets) !== canonicalTargets(request.targets)
    ) {
      throw new ConfirmationError(
        "forbidden",
        "Confirmation token does not match this Garden, actor, operation or target revisions.",
      );
    }
    return token;
  }

  consume(token: string): void {
    const entry = this.entries.get(token);
    if (entry) entry.used = true;
  }
}
