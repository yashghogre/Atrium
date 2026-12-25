import { GifReader } from "omggif";

/** Decoder safety caps: untrusted GIF headers cannot force multi-gigabyte allocations. */
export const MAX_GIF_WIDTH = 4096;
export const MAX_GIF_HEIGHT = 4096;
export const MAX_GIF_PIXELS = 16_777_216;
export const MAX_GIF_FRAMES = 512;

export interface DecodedGifFrame {
  /** Full-canvas RGBA pixels for this composed frame. */
  rgba: Uint8ClampedArray;
  /** Frame duration in milliseconds. */
  delayMs: number;
}

export interface DecodedGif {
  width: number;
  height: number;
  frames: DecodedGifFrame[];
}

export interface DecodedGifFirstFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** Read GIF header dimensions without decoding or allocating pixels. */
export function parseGifDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 10) return { width: 0, height: 0 };
  const header = String.fromCharCode(...bytes.subarray(0, 6));
  if (header !== "GIF87a" && header !== "GIF89a") return { width: 0, height: 0 };
  const width = (bytes[6] as number) | ((bytes[7] as number) << 8);
  const height = (bytes[8] as number) | ((bytes[9] as number) << 8);
  return { width, height };
}

/** True when GIF header dimensions are positive and within the decoder caps. */
export function gifDimensionsAllowed(width: number, height: number): boolean {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return false;
  if (width <= 0 || height <= 0) return false;
  if (width > MAX_GIF_WIDTH || height > MAX_GIF_HEIGHT) return false;
  return width * height <= MAX_GIF_PIXELS;
}

function clearFrameRect(
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  rect: { x: number; y: number; width: number; height: number },
): void {
  const startX = Math.max(0, rect.x);
  const startY = Math.max(0, rect.y);
  const endX = Math.min(canvasWidth, rect.x + rect.width);
  const endY = Math.min(canvasHeight, rect.y + rect.height);
  for (let y = startY; y < endY; y += 1) {
    const offset = (y * canvasWidth + startX) * 4;
    pixels.fill(0, offset, offset + (endX - startX) * 4);
  }
}

/**
 * Decode a GIF into composed full-canvas RGBA frames, honouring the graphic control
 * extensions for delays, transparency and disposal. Returns null for unreadable bytes
 * or headers/frame counts beyond the decoder caps (4096px side, 16M pixels, 512 frames).
 */
export function decodeGif(bytes: Uint8Array): DecodedGif | null {
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch {
    return null;
  }
  const { width, height } = reader;
  const count = reader.numFrames();
  if (!gifDimensionsAllowed(width, height) || count <= 0 || count > MAX_GIF_FRAMES) return null;

  let canvas: Uint8ClampedArray;
  try {
    canvas = new Uint8ClampedArray(width * height * 4);
  } catch {
    return null;
  }
  const frames: DecodedGifFrame[] = [];
  let previous: {
    x: number;
    y: number;
    width: number;
    height: number;
    disposal: number;
    saved: Uint8ClampedArray | null;
  } | null = null;

  for (let index = 0; index < count; index += 1) {
    if (previous) {
      if (previous.disposal === 2) {
        clearFrameRect(canvas, width, height, previous);
      } else if (previous.disposal === 3 && previous.saved) {
        canvas.set(previous.saved);
      }
    }
    let info: ReturnType<GifReader["frameInfo"]>;
    try {
      info = reader.frameInfo(index);
      const saved = info.disposal === 3 ? new Uint8ClampedArray(canvas) : null;
      reader.decodeAndBlitFrameRGBA(index, canvas);
      frames.push({
        rgba: new Uint8ClampedArray(canvas),
        delayMs: Math.max(20, info.delay > 0 ? info.delay * 10 : 100),
      });
      previous = {
        x: info.x,
        y: info.y,
        width: info.width,
        height: info.height,
        disposal: info.disposal,
        saved,
      };
    } catch {
      return null;
    }
  }
  return { width, height, frames };
}

/** Decode only the first frame of a GIF for static rendering. */
export function decodeGifFirstFrame(bytes: Uint8Array): DecodedGifFirstFrame | null {
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch {
    return null;
  }
  const { width, height } = reader;
  if (!gifDimensionsAllowed(width, height) || reader.numFrames() < 1) return null;
  let rgba: Uint8ClampedArray;
  try {
    rgba = new Uint8ClampedArray(width * height * 4);
  } catch {
    return null;
  }
  try {
    reader.decodeAndBlitFrameRGBA(0, rgba);
  } catch {
    return null;
  }
  return { width, height, rgba };
}
