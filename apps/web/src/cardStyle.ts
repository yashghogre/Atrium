export const CARD_ACCENTS = [
  { id: "default", label: "Default", color: null },
  { id: "green", label: "Green", color: "#8ce99a" },
  { id: "blue", label: "Blue", color: "#7fb8ff" },
  { id: "violet", label: "Violet", color: "#c8b8ff" },
  { id: "amber", label: "Amber", color: "#f0c56b" },
  { id: "rose", label: "Rose", color: "#f08bb5" },
] as const;

export type CardAccent = (typeof CARD_ACCENTS)[number];

export function cardAccent(style: Record<string, unknown>): CardAccent {
  const value = typeof style.accent === "string" ? style.accent : "";
  return CARD_ACCENTS.find((accent) => accent.id === value) ?? CARD_ACCENTS[0];
}
