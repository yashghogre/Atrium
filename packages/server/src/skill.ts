import boardRules from "../../skill/board-rules.md" with { type: "text" };
import recipes from "../../skill/recipes.md" with { type: "text" };
import review from "../../skill/review.md" with { type: "text" };
import overview from "../../skill/SKILL.md" with { type: "text" };
import schema from "../../skill/schema.md" with { type: "text" };
import templates from "../../skill/templates.md" with { type: "text" };

export interface SkillTopic {
  id: string;
  title: string;
  description: string;
  uri: string;
  file: string;
  content: string;
}

/** One source of truth: the bundled Markdown files in packages/skill. */
export const SKILL_TOPICS: readonly SkillTopic[] = [
  {
    id: "overview",
    title: "Overview",
    description: "Start here: how to work in an Atrium Garden and where to read next.",
    uri: "atrium://skill/SKILL.md",
    file: "SKILL.md",
    content: overview,
  },
  {
    id: "board-rules",
    title: "Board rules",
    description:
      "Spaces, Board types, Frames, Portals, Card kinds, status, tags, source links and revisions.",
    uri: "atrium://skill/board-rules.md",
    file: "board-rules.md",
    content: boardRules,
  },
  {
    id: "templates",
    title: "Templates",
    description: "Built-in Templates and user-saved Templates copied into new Boards.",
    uri: "atrium://skill/templates.md",
    file: "templates.md",
    content: templates,
  },
  {
    id: "recipes",
    title: "Recipes",
    description:
      "Agent workflow: read before editing, tags/status/source links, revision etiquette, safe writes and the review pointer.",
    uri: "atrium://skill/recipes.md",
    file: "recipes.md",
    content: recipes,
  },
  {
    id: "review",
    title: "Review recipe",
    description:
      "Review code, ADRs or documents against a Board: run validate_board, read source material, write findings as Cards and never auto-fix.",
    uri: "atrium://skill/review.md",
    file: "review.md",
    content: review,
  },
  {
    id: "schema",
    title: "Schema and quick reference",
    description: "Tool quick reference, Card body shapes, structured errors and MCP resource URIs.",
    uri: "atrium://skill/schema.md",
    file: "schema.md",
    content: schema,
  },
];

function frontmatterValue(text: string, key: string): string | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return null;
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    if (line.slice(0, colon).trim() === key) return line.slice(colon + 1).trim();
  }
  return null;
}

export interface SkillIndex {
  name: string;
  description: string;
  uri: string;
  topics: Array<{ id: string; title: string; description: string; uri: string }>;
}

/** Index returned by read_skill with no topic. */
export function skillIndex(): SkillIndex {
  const first = SKILL_TOPICS[0] as SkillTopic;
  return {
    name: frontmatterValue(overview, "name") ?? "atrium",
    description:
      frontmatterValue(overview, "description") ??
      "Work in an Atrium Garden through the Atrium MCP server.",
    uri: first.uri,
    topics: SKILL_TOPICS.map(({ id, title, description, uri }) => ({
      id,
      title,
      description,
      uri,
    })),
  };
}

/** Find a topic by id, accepting an optional `.md` suffix and `skill` as the overview. */
export function findSkillTopic(topic: string): SkillTopic | null {
  const key = topic.trim().toLowerCase().replace(/\.md$/, "");
  const id = key === "skill" ? "overview" : key;
  return SKILL_TOPICS.find((entry) => entry.id === id) ?? null;
}
