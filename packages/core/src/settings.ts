import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { settingsFile } from "./paths";
import { ensureAtriumHome } from "./registry";

export const GIF_PROVIDER = "giphy" as const;
export type GifProviderId = typeof GIF_PROVIDER;

export interface PublicSettings {
  gifPackEnabled: boolean;
  gifProvider: {
    provider: GifProviderId;
    configured: boolean;
  };
}

export class SettingsError extends Error {
  readonly code = "invalid" as const;

  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

interface StoredSettings {
  version: 1;
  gifPackEnabled: boolean;
  gifProviderKey: string | null;
}

function defaults(): StoredSettings {
  return { version: 1, gifPackEnabled: false, gifProviderKey: null };
}

function readStored(): StoredSettings {
  let text: string;
  try {
    text = readFileSync(settingsFile(), "utf8");
  } catch {
    return defaults();
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults();
    const record = parsed as Record<string, unknown>;
    const key = record.gifProviderKey;
    return {
      version: 1,
      gifPackEnabled: record.gifPackEnabled === true,
      gifProviderKey: typeof key === "string" && key.length > 0 ? key : null,
    };
  } catch {
    return defaults();
  }
}

function writeStored(settings: StoredSettings): void {
  ensureAtriumHome();
  const file = settingsFile();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort where chmod is unsupported.
  }
}

export function publicSettings(): PublicSettings {
  const stored = readStored();
  return {
    gifPackEnabled: stored.gifPackEnabled,
    gifProvider: {
      provider: GIF_PROVIDER,
      configured: stored.gifProviderKey !== null,
    },
  };
}

/** Read the local provider key for outbound provider calls only; never return it over HTTP or MCP. */
export function getGifProviderKey(): string | null {
  return readStored().gifProviderKey;
}

export function isGifPackEnabled(): boolean {
  return readStored().gifPackEnabled;
}

export function setGifProviderKey(rawKey: unknown): PublicSettings {
  if (typeof rawKey !== "string") {
    throw new SettingsError("GIF provider API key must be a string.");
  }
  const key = rawKey.trim();
  if (!/^[\x21-\x7E]{1,200}$/.test(key)) {
    throw new SettingsError("GIF provider API key must be 1-200 non-space printable characters.");
  }
  const stored = readStored();
  stored.gifProviderKey = key;
  writeStored(stored);
  return publicSettings();
}

export function clearGifProviderKey(): PublicSettings {
  const stored = readStored();
  stored.gifProviderKey = null;
  writeStored(stored);
  return publicSettings();
}

export function setGifPackEnabled(rawEnabled: unknown): PublicSettings {
  if (typeof rawEnabled !== "boolean") {
    throw new SettingsError("gifPackEnabled must be a boolean.");
  }
  const stored = readStored();
  stored.gifPackEnabled = rawEnabled;
  writeStored(stored);
  return publicSettings();
}
