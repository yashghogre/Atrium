import type { Database } from "bun:sqlite";
import {
  AssetError,
  CardError,
  isMediaCardKind,
  MEDIA_CARD_KINDS,
  storeAssetFromPath,
} from "@atrium/core";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Translate MCP/HTTP shorthand for media Cards into the core Card shape.
 * A relative file_path resolves against the Garden folder.
 */
export function prepareCardCreateInputs(
  db: Database,
  gardenDir: string,
  rawCards: unknown,
): unknown {
  if (!Array.isArray(rawCards)) return rawCards;
  return rawCards.map((item) => prepareCardCreateInput(db, gardenDir, item));
}

function prepareCardCreateInput(db: Database, gardenDir: string, item: unknown): unknown {
  if (!isPlainObject(item)) return item;
  const hasFile = item.file_path !== undefined;
  const hasAsset = item.asset_id !== undefined;
  const hasCaption = item.caption !== undefined;
  if (!hasFile && !hasAsset && !hasCaption) return item;

  const kind = item.kind;
  if (typeof kind !== "string" || !isMediaCardKind(kind)) {
    if (kind === undefined) {
      throw new CardError("invalid", `Media Cards need a kind: ${MEDIA_CARD_KINDS.join(", ")}.`);
    }
    throw new CardError(
      "invalid",
      "file_path, asset_id and caption are only supported for media Cards.",
    );
  }
  if (item.body !== undefined && !isPlainObject(item.body)) {
    throw new CardError("invalid", "Media Card body must be an object.");
  }
  const bodyInput: Record<string, unknown> = isPlainObject(item.body) ? item.body : {};

  let assetId: unknown = hasFile ? undefined : (item.asset_id ?? bodyInput.asset_id);
  let defaultFilename: string | undefined;
  if (hasFile) {
    if (typeof item.file_path !== "string" || item.file_path.trim() === "") {
      throw new CardError("invalid", "file_path must be a non-empty string.");
    }
    if (item.mime !== undefined && typeof item.mime !== "string") {
      throw new CardError("invalid", "mime must be a string.");
    }
    // A voice Card's .webm file is audio even though .webm defaults to video/webm.
    const inferredMime =
      kind === "voice" && typeof item.mime !== "string" && /\.webm$/i.test(item.file_path)
        ? "audio/webm"
        : undefined;
    try {
      const stored = storeAssetFromPath(db, item.file_path, gardenDir, {
        mime: typeof item.mime === "string" ? item.mime : inferredMime,
      });
      assetId = stored.asset.id;
      defaultFilename = stored.asset.filename ?? undefined;
    } catch (error) {
      if (error instanceof AssetError) {
        throw new CardError(error.code === "invalid" ? "invalid" : "not_found", error.message);
      }
      throw error;
    }
  }
  if (assetId === undefined) {
    throw new CardError("invalid", "A media Card needs an asset_id or file_path.");
  }

  const text = bodyInput.text !== undefined ? bodyInput.text : (item.caption ?? "");
  const filename =
    item.filename !== undefined ? item.filename : (bodyInput.filename ?? defaultFilename);
  const body: Record<string, unknown> = { ...bodyInput, asset_id: assetId, text };
  if (filename !== undefined) body.filename = filename;

  const output: Record<string, unknown> = { kind, body };
  for (const key of [
    "x",
    "y",
    "w",
    "h",
    "rot",
    "style",
    "parent_id",
    "status",
    "tags",
    "source_paths",
    "verified_commit",
  ] as const) {
    if (item[key] !== undefined) output[key] = item[key];
  }
  return output;
}
