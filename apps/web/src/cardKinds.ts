import type { CardKind } from "./api";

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
    kind: "frame",
    label: "Frame",
    hint: "Group cards on this board",
    defaultW: 420,
    defaultH: 300,
    defaultText: "Frame",
    minW: 180,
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
];

const FALLBACK_META = CARD_KINDS[0] as CardKindMeta;

export function kindMeta(kind: CardKind): CardKindMeta {
  return CARD_KINDS.find((meta) => meta.kind === kind) ?? FALLBACK_META;
}
