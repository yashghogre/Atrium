import { useAtrium } from "./store";

/** One pill per viewing agent session, grouped by label with a count when names repeat. */
export function PresencePills() {
  const gardenId = useAtrium((state) => state.gardenId);
  const sessions = useAtrium((state) => state.presenceSessions);
  const relevant = sessions.filter(
    (session) => session.garden_id === null || session.garden_id === gardenId,
  );
  const groups: Array<{ label: string; count: number }> = [];
  for (const session of relevant) {
    const existing = groups.find((group) => group.label === session.label);
    if (existing) existing.count += 1;
    else groups.push({ label: session.label, count: 1 });
  }
  if (groups.length === 0) return null;

  return (
    <ul className="presencePills" aria-label="Agents viewing this board">
      {groups.map((group) => {
        const text = group.count > 1 ? `${group.label} ×${group.count}` : group.label;
        return (
          <li
            key={group.label}
            className="agentPill"
            aria-label={text}
            data-presence-label={group.label}
          >
            <i className="agentDot" aria-hidden="true" />
            <span>{text}</span>
          </li>
        );
      })}
    </ul>
  );
}
