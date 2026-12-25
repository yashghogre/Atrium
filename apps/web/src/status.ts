import type { Card, CardStatus } from "./api";

export const CARD_STATUSES: readonly CardStatus[] = ["todo", "in progress", "blocked", "done"];

export const STATUS_LABELS: Record<CardStatus, string> = {
  todo: "Todo",
  "in progress": "In progress",
  blocked: "Blocked",
  done: "Done",
};

export function countCardsByStatus(cards: Card[]): Record<CardStatus, number> {
  const counts: Record<CardStatus, number> = { todo: 0, "in progress": 0, blocked: 0, done: 0 };
  for (const card of cards) {
    if (card.status) counts[card.status] += 1;
  }
  return counts;
}

/** Tracker columns are titled after statuses; other Frames count their own Cards instead. */
export function statusForColumnTitle(title: string): CardStatus | null {
  const normalized = title.trim().toLowerCase();
  return CARD_STATUSES.find((status) => status === normalized) ?? null;
}
