import type { Database } from "bun:sqlite";
import heartPath from "../assets/gif-pack/heart.gif" with { type: "file" };
import partyPath from "../assets/gif-pack/party.gif" with { type: "file" };
import sparklePath from "../assets/gif-pack/sparkle.gif" with { type: "file" };
import { type AssetMetaDto, storeAsset } from "./assets";
import { assertGardenWritable } from "./gardenSettings";
import { GifError } from "./gifs";

export interface GifPackItem {
  id: string;
  name: string;
  tags: string[];
  filename: string;
  mime: "image/gif";
  width: number;
  height: number;
}

export interface GifPackItemDto extends GifPackItem {}

interface GifPackItemRecord extends GifPackItem {
  path: string;
}

const PACK_ITEMS: readonly GifPackItemRecord[] = [
  {
    id: "heart",
    name: "Pixel Heart",
    tags: ["love", "reaction"],
    filename: "heart.gif",
    mime: "image/gif",
    width: 40,
    height: 40,
    path: heartPath,
  },
  {
    id: "party",
    name: "Party Stripes",
    tags: ["celebrate", "stripes"],
    filename: "party.gif",
    mime: "image/gif",
    width: 40,
    height: 40,
    path: partyPath,
  },
  {
    id: "sparkle",
    name: "Sparkle",
    tags: ["magic", "star"],
    filename: "sparkle.gif",
    mime: "image/gif",
    width: 40,
    height: 40,
    path: sparklePath,
  },
];

function toDto(record: GifPackItemRecord): GifPackItemDto {
  return {
    id: record.id,
    name: record.name,
    tags: [...record.tags],
    filename: record.filename,
    mime: record.mime,
    width: record.width,
    height: record.height,
  };
}

export function listGifPackItems(): GifPackItemDto[] {
  return PACK_ITEMS.map(toDto);
}

export function findGifPackItem(id: string): GifPackItemDto | null {
  const record = PACK_ITEMS.find((item) => item.id === id);
  return record ? toDto(record) : null;
}

async function readPackBytes(id: string): Promise<Uint8Array> {
  const record = PACK_ITEMS.find((item) => item.id === id);
  if (!record) throw new GifError("not_found", `Local GIF pack item "${id}" was not found.`);
  return new Uint8Array(await Bun.file(record.path).arrayBuffer());
}

export async function readGifPackItemBytes(id: string): Promise<Uint8Array> {
  return readPackBytes(id);
}

export interface GifPackCacheResult {
  asset: AssetMetaDto;
  deduped: boolean;
}

/** Store one local pack GIF in the Garden's content-addressed Assets, deduped by bytes. */
export async function storeGifPackItem(db: Database, id: string): Promise<GifPackCacheResult> {
  assertGardenWritable(db);
  const record = PACK_ITEMS.find((item) => item.id === id);
  if (!record) throw new GifError("not_found", `Local GIF pack item "${id}" was not found.`);
  const bytes = await readPackBytes(id);
  return storeAsset(db, {
    bytes,
    mime: record.mime,
    filename: record.filename,
    width: record.width,
    height: record.height,
    source: {
      pack: "atrium-gif-pack",
      packItemId: record.id,
      name: record.name,
      tags: record.tags,
    },
  });
}
