import { type DecodedGif, decodeGif } from "../../../packages/core/src/gifDecoder";
import { apiBlob } from "./api";

const cache = new Map<string, Promise<DecodedGif | null>>();

/** Fetch and decode an Asset GIF once per page; failure drops the cache entry so it can retry. */
export function loadGifFrames(token: string, assetId: string): Promise<DecodedGif | null> {
  const cached = cache.get(assetId);
  if (cached) return cached;
  const pending = (async () => {
    try {
      const blob = await apiBlob(token, `/api/assets/${encodeURIComponent(assetId)}`);
      return decodeGif(new Uint8Array(await blob.arrayBuffer()));
    } catch {
      cache.delete(assetId);
      return null;
    }
  })();
  cache.set(assetId, pending);
  return pending;
}
