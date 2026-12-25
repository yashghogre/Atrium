import type { Card } from "./api";
import { CARD_STATUSES, countCardsByStatus, STATUS_LABELS } from "./status";

/** Derived from the Cards' statuses on the active Board; no tracker Card kind exists. */
export function StatusSummary({ cards }: { cards: Card[] }) {
  const show = cards.some((card) => card.status !== null || card.kind === "frame");
  if (!show) return null;
  const counts = countCardsByStatus(cards);
  return (
    <section
      className="statusSummary"
      aria-label="Status counts"
      aria-live="polite"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {CARD_STATUSES.map((status) => (
        <span key={status} className="statusCount" data-status={status}>
          {STATUS_LABELS[status]} <b>{counts[status]}</b>
        </span>
      ))}
    </section>
  );
}
