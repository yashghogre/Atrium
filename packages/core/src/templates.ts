import type { BoardType, Space } from "./types";

export const STARTER_CARD_KINDS = [
  "heading",
  "note",
  "question",
  "decision",
  "source",
  "link",
] as const;
export type StarterCardKind = (typeof STARTER_CARD_KINDS)[number];

export interface StarterCard {
  kind: StarterCardKind;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

export const TEMPLATE_IDS = ["map", "brain", "plan", "research", "decision", "temporary"] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export interface BuiltinTemplate {
  id: TemplateId;
  name: string;
  description: string;
  /** Default Board title when created from this template. */
  title: string;
  /** Default Board type; null means derive from the target Space. */
  type: BoardType | null;
  /** Default Space; null means the caller picks Brain or Work (Work by default). */
  space: Space | null;
  temporary: boolean;
  /** Map is reserved for the fixed Map board, so it never appears in New board menus. */
  creatable: boolean;
  cards: readonly StarterCard[];
}

function card(
  kind: StarterCardKind,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  rot: number,
): StarterCard {
  return { kind, text, x, y, w, h, rot };
}

/** Fixed snapshots copied into new Boards. Never mutate; read-only built-ins. */
export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  {
    id: "map",
    name: "Map",
    description: "The Garden's pinned overview",
    title: "Map",
    type: "map",
    space: "map",
    temporary: false,
    creatable: false,
    cards: [],
  },
  {
    id: "brain",
    name: "Brain",
    description: "How one part of the system works",
    title: "Untitled brain board",
    type: "brain",
    space: "brain",
    temporary: false,
    creatable: true,
    cards: [
      card("heading", "How it works", 80, 110, 520, 64, 0),
      card("note", "What this part does, its inputs and outputs.", 80, 198, 250, 150, -1.5),
      card("note", "Key flow: step 1 → step 2 → step 3.", 360, 198, 250, 150, 1.2),
      card("question", "What do we still not understand?", 80, 372, 250, 140, 0.8),
      card("source", "Link the main code path or document here.", 360, 372, 250, 140, -0.6),
    ],
  },
  {
    id: "plan",
    name: "Plan",
    description: "Goal, milestones, findings and open questions",
    title: "Untitled plan",
    type: "plan",
    space: "work",
    temporary: false,
    creatable: true,
    cards: [
      card("heading", "Goal", 80, 110, 520, 64, 0),
      card("note", "Write the outcome you want in one or two sentences.", 80, 198, 250, 150, -1.2),
      card("note", "Milestones: what gets done, and in what order.", 360, 198, 250, 150, 1.4),
      card("note", "Findings so far.", 80, 372, 250, 140, 0.6),
      card("question", "What is still open?", 360, 372, 250, 140, -0.8),
    ],
  },
  {
    id: "research",
    name: "Research",
    description: "Question, sources, findings and recommendation",
    title: "Untitled research",
    type: "research",
    space: "work",
    temporary: false,
    creatable: true,
    cards: [
      card("heading", "Research question", 80, 110, 520, 64, 0),
      card("question", "What are we trying to learn?", 80, 198, 250, 150, -1),
      card("source", "Add a source: a document, a URL or a code path.", 360, 198, 250, 150, 1.1),
      card("note", "Findings: what the sources actually say.", 80, 372, 250, 140, 0.7),
      card("decision", "Recommendation: what we should do with it.", 360, 372, 250, 140, -0.9),
    ],
  },
  {
    id: "decision",
    name: "Decision",
    description: "Options, tradeoffs and the final call",
    title: "Untitled decision",
    type: "decision",
    space: "work",
    temporary: false,
    creatable: true,
    cards: [
      card("heading", "Decision", 80, 110, 520, 64, 0),
      card("question", "What decision are we making?", 80, 198, 250, 150, -1.4),
      card("note", "Options and their tradeoffs.", 360, 198, 250, 150, 1.3),
      card("decision", "Final call: the option we choose.", 80, 372, 250, 140, 0.9),
      card("source", "Link the plan or document this came from.", 360, 372, 250, 140, -0.7),
    ],
  },
  {
    id: "temporary",
    name: "Temporary",
    description: "Scratch space · auto-archives in 7 days",
    title: "Untitled temporary board",
    type: null,
    space: null,
    temporary: true,
    creatable: true,
    cards: [
      card("heading", "Scratch", 80, 110, 520, 64, 0),
      card(
        "note",
        "Throwaway thinking space. Auto-archives in 7 days unless you keep it.",
        80,
        198,
        250,
        150,
        -1.3,
      ),
      card("question", "What are we trying to figure out?", 360, 198, 250, 150, 1.2),
      card("note", "Next step.", 80, 372, 250, 140, 0.7),
      card("link", "Paste a link worth keeping for later.", 360, 372, 250, 140, -0.8),
    ],
  },
];

export function getBuiltinTemplate(id: string): BuiltinTemplate | null {
  return BUILTIN_TEMPLATES.find((template) => template.id === id) ?? null;
}

export interface TemplateSummary {
  id: TemplateId;
  name: string;
  description: string;
  title: string;
  type: BoardType | null;
  space: Space | null;
  temporary: boolean;
  creatable: boolean;
  card_count: number;
}

export function listBuiltinTemplates(): TemplateSummary[] {
  return BUILTIN_TEMPLATES.map((template) => ({
    id: template.id,
    name: template.name,
    description: template.description,
    title: template.title,
    type: template.type,
    space: template.space,
    temporary: template.temporary,
    creatable: template.creatable,
    card_count: template.cards.length,
  }));
}
