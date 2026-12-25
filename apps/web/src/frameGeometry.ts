import type { Card } from "./api";

/** The Frame whose visible bounds contain the dragged Card's centre, if any. */
export function findFrameForCard(cards: Card[], dragged: Card): string | null {
  const cx = dragged.x + dragged.w / 2;
  const cy = dragged.y + dragged.h / 2;
  const containing = cards.filter(
    (card) =>
      card.kind === "frame" &&
      card.id !== dragged.id &&
      cx >= card.x &&
      cx <= card.x + card.w &&
      cy >= card.y &&
      cy <= card.y + card.h,
  );
  containing.sort((a, b) => a.w * a.h - b.w * b.h);
  return containing[0]?.id ?? null;
}
