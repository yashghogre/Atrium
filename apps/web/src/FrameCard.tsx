import type { Card } from "./api";
import { statusForColumnTitle } from "./status";
import { useAtrium } from "./store";

/**
 * Minimal Frame rendering for tracker columns: a labelled group area behind its Cards.
 * Full Frame membership and movement belong to the Frame model.
 */
export function FrameCard({ card }: { card: Card }) {
  const cards = useAtrium((state) => state.cards);
  const title = card.body.text.trim() || "Untitled frame";
  const columnStatus = statusForColumnTitle(title);
  const count = columnStatus
    ? cards.filter((item) => item.status === columnStatus).length
    : cards.filter((item) => item.parent_id === card.id).length;
  return (
    <section
      className="frameCard"
      aria-label={`${title} frame`}
      data-card-id={card.id}
      style={{ left: card.x, top: card.y, width: card.w, height: card.h, zIndex: card.z }}
    >
      <header className="frameCardHead">
        <h3 className="frameCardTitle">{title}</h3>
        <span className="frameCardCount">{count}</span>
      </header>
    </section>
  );
}
