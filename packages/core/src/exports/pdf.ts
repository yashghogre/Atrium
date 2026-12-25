import { deflateSync } from "node:zlib";
import { createCanvas, loadImage } from "@napi-rs/canvas";

export interface PdfSvgPage {
  svg: string;
  width: number;
  height: number;
}

const encoder = new TextEncoder();
const PDF_SCALE = 2;
const MAX_PDF_PIXELS = 4096;

function pdfScaleFor(width: number, height: number): number {
  const longest = Math.max(width, height);
  if (longest <= 0) return 1;
  return Math.min(PDF_SCALE, MAX_PDF_PIXELS / longest);
}

async function rasterizeToRgb(
  svg: string,
  width: number,
  height: number,
): Promise<{ width: number; height: number; rgb: Uint8Array }> {
  const scale = pdfScaleFor(width, height);
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  const image = await loadImage(Buffer.from(svg));
  const canvas = createCanvas(pixelWidth, pixelHeight);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0, pixelWidth, pixelHeight);
  const rgba = ctx.getImageData(0, 0, pixelWidth, pixelHeight).data;
  const rgb = new Uint8Array(pixelWidth * pixelHeight * 3);
  for (let source = 0, target = 0; source < rgba.length; source += 4) {
    rgb[target] = rgba[source] as number;
    rgb[target + 1] = rgba[source + 1] as number;
    rgb[target + 2] = rgba[source + 2] as number;
    target += 3;
  }
  return { width: pixelWidth, height: pixelHeight, rgb };
}

/**
 * Build a valid PDF (PDF 1.4) with one page per SVG. Each page embeds a Flate-compressed
 * RGB image of the SVG at up to 2x scale; page size matches the SVG's logical size.
 * No creation date is written so the same pages produce the same bytes.
 */
export async function buildPdfFromSvgs(pages: readonly PdfSvgPage[]): Promise<Uint8Array> {
  if (pages.length === 0) throw new Error("buildPdfFromSvgs needs at least one page.");
  const rasterPages: Array<{
    page: PdfSvgPage;
    pixels: { width: number; height: number; rgb: Uint8Array };
  }> = [];
  for (const page of pages) {
    rasterPages.push({
      page,
      pixels: await rasterizeToRgb(page.svg, page.width, page.height),
    });
  }

  const objects: Uint8Array[] = [];
  const addObject = (...parts: Array<string | Uint8Array>): void => {
    objects.push(
      concat(parts.map((part) => (typeof part === "string" ? encoder.encode(part) : part))),
    );
  };
  const count = rasterPages.length;
  const pageIds: number[] = [];
  for (let index = 0; index < count; index += 1) pageIds.push(3 + index * 3);

  addObject("<< /Type /Catalog /Pages 2 0 R >>");
  addObject(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${count} >>`,
  );

  for (const [index, item] of rasterPages.entries()) {
    const pageId = 3 + index * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    const pageWidth = Math.max(1, Math.round(item.page.width));
    const pageHeight = Math.max(1, Math.round(item.page.height));
    addObject(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ\n`;
    addObject(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const compressed = new Uint8Array(deflateSync(Buffer.from(item.pixels.rgb)));
    addObject(
      `<< /Type /XObject /Subtype /Image /Width ${item.pixels.width} /Height ${item.pixels.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
      compressed,
      "\nendstream",
    );
  }

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let offset = 0;
  const push = (bytes: Uint8Array): void => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  push(encoder.encode("%PDF-1.4\n"));
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  for (const [index, objectBytes] of objects.entries()) {
    offsets.push(offset);
    push(encoder.encode(`${index + 1} 0 obj\n`));
    push(objectBytes);
    push(encoder.encode("\nendobj\n"));
  }
  const xrefOffset = offset;
  const xrefLines = [`xref`, `0 ${objects.length + 1}`, `0000000000 65535 f `];
  for (const value of offsets) {
    xrefLines.push(`${String(value).padStart(10, "0")} 00000 n `);
  }
  push(encoder.encode(`${xrefLines.join("\n")}\n`));
  push(
    encoder.encode(
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
  return concat(chunks);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
