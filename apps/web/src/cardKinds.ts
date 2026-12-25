import type { CardKind, MediaCardKind } from "./api";

export const MEDIA_CARD_KINDS: readonly MediaCardKind[] = [
  "image",
  "gif",
  "sticker",
  "voice",
  "video",
  "file/pdf",
];

export function isMediaKind(kind: CardKind): kind is MediaCardKind {
  return (MEDIA_CARD_KINDS as readonly string[]).includes(kind);
}

/** Pick a media Card kind from a browser File's MIME type or extension. */
export function mediaKindForFile(file: { type: string; name: string }): MediaCardKind {
  const mime = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  if (mime === "image/gif" || (!mime && name.endsWith(".gif"))) return "gif";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "voice";
  if (mime.startsWith("video/")) return "video";
  if (!mime) {
    if (/\.(png|jpe?g|webp|avif|bmp)$/.test(name)) return "image";
    if (/\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|weba)$/.test(name)) return "voice";
    if (/\.(mp4|m4v|webm|mov|ogv)$/.test(name)) return "video";
  }
  return "file/pdf";
}

export interface CardKindMeta {
  kind: CardKind;
  label: string;
  hint: string;
  defaultW: number;
  defaultH: number;
  defaultText: string;
  minW: number;
  minH: number;
}

export const CARD_KINDS: CardKindMeta[] = [
  {
    kind: "sticky",
    label: "Sticky note",
    hint: "Quick note on the board",
    defaultW: 240,
    defaultH: 170,
    defaultText: "New sticky",
    minW: 140,
    minH: 100,
  },
  {
    kind: "note",
    label: "Note",
    hint: "Longer writing",
    defaultW: 270,
    defaultH: 180,
    defaultText: "New note",
    minW: 160,
    minH: 100,
  },
  {
    kind: "question",
    label: "Question",
    hint: "Something still open",
    defaultW: 260,
    defaultH: 160,
    defaultText: "Open question",
    minW: 160,
    minH: 100,
  },
  {
    kind: "decision",
    label: "Decision",
    hint: "A call that was made",
    defaultW: 260,
    defaultH: 170,
    defaultText: "Decision",
    minW: 160,
    minH: 100,
  },
  {
    kind: "source",
    label: "Source",
    hint: "Code path or document",
    defaultW: 280,
    defaultH: 180,
    defaultText: "Source reference",
    minW: 160,
    minH: 100,
  },
  {
    kind: "link",
    label: "Link",
    hint: "A URL or reference",
    defaultW: 270,
    defaultH: 150,
    defaultText: "https://example.com",
    minW: 160,
    minH: 90,
  },
  {
    kind: "heading",
    label: "Heading",
    hint: "Section title on the canvas",
    defaultW: 340,
    defaultH: 90,
    defaultText: "Heading",
    minW: 160,
    minH: 60,
  },
  {
    kind: "code",
    label: "Code",
    hint: "Snippet in monospace",
    defaultW: 340,
    defaultH: 200,
    defaultText: "const answer = 42;",
    minW: 180,
    minH: 100,
  },
  {
    kind: "table",
    label: "Table",
    hint: "Rows and columns as text",
    defaultW: 360,
    defaultH: 200,
    defaultText: "Item | Value\nPlan | 3\nDone | 1",
    minW: 180,
    minH: 110,
  },
  {
    kind: "chart",
    label: "Chart",
    hint: "Bar, line or pie chart",
    defaultW: 360,
    defaultH: 260,
    defaultText: "",
    minW: 220,
    minH: 160,
  },
  {
    kind: "device",
    label: "Device",
    hint: "Phone, tablet or desktop frame",
    defaultW: 280,
    defaultH: 420,
    defaultText: "Device screen",
    minW: 180,
    minH: 200,
  },
  {
    kind: "frame",
    label: "Frame",
    hint: "Group cards on this board",
    defaultW: 240,
    defaultH: 400,
    defaultText: "Frame",
    minW: 120,
    minH: 120,
  },
  {
    kind: "portal",
    label: "Portal",
    hint: "Jump to another board",
    defaultW: 280,
    defaultH: 120,
    defaultText: "",
    minW: 180,
    minH: 90,
  },
  {
    kind: "diagram",
    label: "Diagram",
    hint: "Flowchart, architecture or freeform",
    defaultW: 640,
    defaultH: 420,
    defaultText: "",
    minW: 320,
    minH: 240,
  },
];

const FRAME_META: CardKindMeta = {
  kind: "frame",
  label: "Frame",
  hint: "Named group or status column",
  defaultW: 240,
  defaultH: 400,
  defaultText: "Frame",
  minW: 120,
  minH: 120,
};

/** Media kinds are inserted by uploading a file, not from the text-card menu. */
export const MEDIA_KIND_META: CardKindMeta[] = [
  {
    kind: "image",
    label: "Image",
    hint: "Upload an image",
    defaultW: 320,
    defaultH: 240,
    defaultText: "",
    minW: 120,
    minH: 100,
  },
  {
    kind: "gif",
    label: "GIF",
    hint: "Upload a GIF",
    defaultW: 320,
    defaultH: 240,
    defaultText: "",
    minW: 120,
    minH: 100,
  },
  {
    kind: "sticker",
    label: "Sticker",
    hint: "Local GIF pack sticker",
    defaultW: 200,
    defaultH: 200,
    defaultText: "",
    minW: 100,
    minH: 100,
  },
  {
    kind: "video",
    label: "Video",
    hint: "Upload a video",
    defaultW: 360,
    defaultH: 240,
    defaultText: "",
    minW: 160,
    minH: 120,
  },
  {
    kind: "voice",
    label: "Voice note",
    hint: "Record audio",
    defaultW: 320,
    defaultH: 150,
    defaultText: "",
    minW: 220,
    minH: 110,
  },
  {
    kind: "file/pdf",
    label: "PDF/file",
    hint: "Upload a PDF or other file",
    defaultW: 300,
    defaultH: 180,
    defaultText: "",
    minW: 180,
    minH: 110,
  },
];

const FALLBACK_META = CARD_KINDS[0] as CardKindMeta;
const ALL_KIND_META = [...CARD_KINDS, ...MEDIA_KIND_META, FRAME_META];

export function kindMeta(kind: CardKind): CardKindMeta {
  return ALL_KIND_META.find((meta) => meta.kind === kind) ?? FALLBACK_META;
}
