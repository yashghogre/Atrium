import type { Card, Edge } from "./api";

interface Point {
  x: number;
  y: number;
}

function clipToCard(card: Card, toward: Point): Point {
  const cx = card.x + card.w / 2;
  const cy = card.y + card.h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const tx = dx === 0 ? Number.POSITIVE_INFINITY : card.w / 2 / Math.abs(dx);
  const ty = dy === 0 ? Number.POSITIVE_INFINITY : card.h / 2 / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: cx + dx * t, y: cy + dy * t };
}

function cardName(card: Card): string {
  return card.body.text || card.kind;
}

export function BoardEdges({ cards, edges }: { cards: Card[]; edges: Edge[] }) {
  if (edges.length === 0) return null;
  const byId = new Map(cards.map((card) => [card.id, card]));
  const rendered = edges.flatMap((edge) => {
    const from = byId.get(edge.from_id);
    const to = byId.get(edge.to_id);
    if (!from || !to) return [];
    const fromCenter = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
    const toCenter = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
    return [
      {
        edge,
        from,
        to,
        start: clipToCard(from, toCenter),
        end: clipToCard(to, fromCenter),
      },
    ];
  });
  if (rendered.length === 0) return null;

  const xs = rendered.flatMap((item) => [item.start.x, item.end.x]);
  const ys = rendered.flatMap((item) => [item.start.y, item.end.y]);
  const minX = Math.min(...xs) - 80;
  const minY = Math.min(...ys) - 60;
  const width = Math.max(...xs) + 80 - minX;
  const height = Math.max(...ys) + 60 - minY;

  return (
    <svg
      className="edgeLayer"
      style={{ left: minX, top: minY, width, height }}
      aria-label="Card edges"
    >
      <defs>
        <marker
          id="card-edge-arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" className="edgeArrow" />
        </marker>
      </defs>
      {rendered.map(({ edge, from, to, start, end }) => {
        const x1 = start.x - minX;
        const y1 = start.y - minY;
        const x2 = end.x - minX;
        const y2 = end.y - minY;
        const dashed = edge.style.line === "dashed";
        const arrowForward = edge.style.arrow === "forward" || edge.style.arrow === "both";
        const arrowBack = edge.style.arrow === "back" || edge.style.arrow === "both";
        const label = edge.label ?? "";
        return (
          <svg
            key={edge.id}
            role="img"
            aria-label={`Edge from ${cardName(from)} to ${cardName(to)}${label ? `: ${label}` : ""} (${edge.style.line} line)`}
            x={0}
            y={0}
            width={width}
            height={height}
          >
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              className={`edgeLine${dashed ? " dashed" : ""}`}
              strokeDasharray={dashed ? "8 5" : undefined}
              markerStart={arrowBack ? "url(#card-edge-arrow)" : undefined}
              markerEnd={arrowForward ? "url(#card-edge-arrow)" : undefined}
            />
            {label ? (
              <text
                x={(x1 + x2) / 2}
                y={(y1 + y2) / 2 - 8}
                textAnchor="middle"
                className="edgeLabel"
              >
                {label}
              </text>
            ) : null}
          </svg>
        );
      })}
    </svg>
  );
}
