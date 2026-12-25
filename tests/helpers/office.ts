/** Small structural helpers for Office export tests: ZIP reader and XML well-formedness check. */

export interface ZipEntryData {
  filename: string;
  data: Uint8Array;
  method: number;
  crc: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/** Parse a stored ZIP archive from its central directory and verify every entry's CRC. */
export function readZipEntries(bytes: Uint8Array): ZipEntryData[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP end-of-central-directory record not found");
  const entryCount = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (centralOffset + centralSize > bytes.length)
    throw new Error("ZIP central directory is out of range");
  const entries: ZipEntryData[] = [];
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error(`ZIP central directory entry ${index} has a bad signature`);
    }
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const filename = decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + extraLength + commentLength;
    if (method !== 0) throw new Error(`ZIP entry ${filename} is compressed with method ${method}`);
    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`ZIP local header for ${filename} has a bad signature`);
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const localName = decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength));
    if (localName !== filename)
      throw new Error(`ZIP local name ${localName} differs from ${filename}`);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = bytes.subarray(dataStart, dataStart + compressedSize);
    if (data.length !== uncompressedSize) throw new Error(`ZIP entry ${filename} size mismatch`);
    if (crc32(data) !== crc) throw new Error(`ZIP entry ${filename} CRC mismatch`);
    entries.push({ filename, data, method, crc });
  }
  return entries;
}

export function zipEntryText(entries: readonly ZipEntryData[], filename: string): string {
  const entry = entries.find((item) => item.filename === filename);
  if (!entry) throw new Error(`ZIP entry ${filename} is missing`);
  return decode(entry.data);
}

export function zipEntryBytes(entries: readonly ZipEntryData[], filename: string): Uint8Array {
  const entry = entries.find((item) => item.filename === filename);
  if (!entry) throw new Error(`ZIP entry ${filename} is missing`);
  return entry.data;
}

const ENTITY_OR_CHAR = /^&(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);/;

/** Minimal XML well-formedness check: balanced tags, quoted attributes, escaped ampersands. */
export function assertWellFormedXml(xml: string, label = "XML"): void {
  const stack: string[] = [];
  let index = 0;
  let sawRoot = false;
  while (index < xml.length) {
    const open = xml.indexOf("<", index);
    const text = open === -1 ? xml.slice(index) : xml.slice(index, open);
    checkText(text, label);
    if (open === -1) break;
    if (xml.startsWith("<?", open)) {
      const end = xml.indexOf("?>", open + 2);
      if (end === -1) throw new Error(`${label}: unterminated processing instruction`);
      index = end + 2;
      continue;
    }
    if (xml.startsWith("<!--", open)) {
      const end = xml.indexOf("-->", open + 4);
      if (end === -1) throw new Error(`${label}: unterminated comment`);
      index = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", open)) {
      const end = xml.indexOf("]]>", open + 9);
      if (end === -1) throw new Error(`${label}: unterminated CDATA`);
      index = end + 3;
      continue;
    }
    if (xml.startsWith("<!", open)) {
      const end = xml.indexOf(">", open + 2);
      if (end === -1) throw new Error(`${label}: unterminated declaration`);
      index = end + 1;
      continue;
    }
    const end = findTagEnd(xml, open + 1);
    if (end === -1) throw new Error(`${label}: unterminated tag at ${open}`);
    const raw = xml.slice(open + 1, end).trim();
    index = end + 1;
    if (raw.startsWith("/")) {
      const name = raw.slice(1).trim();
      const top = stack.pop();
      if (top !== name)
        throw new Error(`${label}: closing </${name}> does not match <${top ?? "none"}>`);
      continue;
    }
    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1).trim() : raw;
    const match = /^([A-Za-z_][\w:.-]*)([\s\S]*)$/.exec(body);
    if (!match) throw new Error(`${label}: invalid tag <${body}>`);
    const name = match[1] as string;
    checkAttributes(match[2] as string, label, name);
    if (!selfClosing) {
      stack.push(name);
      sawRoot = true;
    } else {
      sawRoot = true;
    }
  }
  if (stack.length > 0) throw new Error(`${label}: unclosed tags ${stack.join(", ")}`);
  if (!sawRoot) throw new Error(`${label}: no root element`);
}

function findTagEnd(xml: string, start: number): number {
  let quote: string | null = null;
  for (let index = start; index < xml.length; index += 1) {
    const char = xml[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ">") return index;
  }
  return -1;
}

function checkAttributes(raw: string, label: string, tag: string): void {
  let index = 0;
  while (index < raw.length) {
    while (index < raw.length && /\s/.test(raw[index] as string)) index += 1;
    if (index >= raw.length) break;
    const nameMatch = /^[A-Za-z_][\w:.-]*/.exec(raw.slice(index));
    if (!nameMatch) throw new Error(`${label}: bad attribute in <${tag}>`);
    index += nameMatch[0].length;
    while (index < raw.length && /\s/.test(raw[index] as string)) index += 1;
    if (raw[index] !== "=") throw new Error(`${label}: missing = in <${tag}>`);
    index += 1;
    while (index < raw.length && /\s/.test(raw[index] as string)) index += 1;
    const quote = raw[index];
    if (quote !== '"' && quote !== "'") throw new Error(`${label}: unquoted attribute in <${tag}>`);
    const end = raw.indexOf(quote, index + 1);
    if (end === -1) throw new Error(`${label}: unterminated attribute in <${tag}>`);
    checkText(raw.slice(index + 1, end), label);
    index = end + 1;
  }
}

function checkText(text: string, label: string): void {
  let index = text.indexOf("&");
  while (index !== -1) {
    if (!ENTITY_OR_CHAR.test(text.slice(index))) {
      throw new Error(`${label}: unescaped ampersand`);
    }
    index = text.indexOf("&", index + 1);
  }
}

/** Parse `<mxCell ...>...</mxCell>` (and self-closing) into attribute maps plus inner XML. */
export interface ParsedCell {
  attrs: Record<string, string>;
  inner: string;
}

export function parseMxCells(xml: string): ParsedCell[] {
  const cells: ParsedCell[] = [];
  const pattern = /<mxCell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/mxCell>)/g;
  for (const match of xml.matchAll(pattern)) {
    const attrText = match[1] ?? "";
    const attrs: Record<string, string> = {};
    const attrPattern = /([A-Za-z_][\w:.-]*)="([^"]*)"/g;
    for (const attr of attrText.matchAll(attrPattern)) {
      attrs[attr[1] as string] = decodeEntities(attr[2] as string);
    }
    cells.push({ attrs, inner: match[2] ?? "" });
  }
  return cells;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#10;/g, "\n")
    .replace(/&#13;/g, "\r")
    .replace(/&#9;/g, "\t")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
