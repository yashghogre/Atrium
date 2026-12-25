/** Current time in milliseconds. `ATRIUM_NOW_MS` pins it for deterministic expiry tests. */
export function nowMs(): number {
  const raw = process.env.ATRIUM_NOW_MS;
  if (raw) {
    const value = Number(raw);
    if (Number.isFinite(value)) return value;
  }
  return Date.now();
}

export function nowIso(): string {
  return new Date(nowMs()).toISOString();
}
