import { GifReader } from "omggif";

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
 * extensions for delays, transparency and disposal. Returns null for unreadable bytes.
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
  if (width <= 0 || height <= 0 || count <= 0) return null;

  const canvas = new Uint8ClampedArray(width * height * 4);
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
  if (width <= 0 || height <= 0 || reader.numFrames() < 1) return null;
  const rgba = new Uint8ClampedArray(width * height * 4);
  try {
    reader.decodeAndBlitFrameRGBA(0, rgba);
  } catch {
    return null;
  }
  return { width, height, rgba };
}
