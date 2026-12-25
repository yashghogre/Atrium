import type { DiagramEdge, DiagramNode, EdgeGifPlacement } from "./api";

export interface DiagramPoint {
  x: number;
  y: number;
}

export interface EdgeGeometry {
  path: string;
  label: DiagramPoint;
  start: DiagramPoint;
  end: DiagramPoint;
  /** Sampled points along the connector, used to place GIF stickers. */
  samples: DiagramPoint[];
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function center(node: DiagramNode): DiagramPoint {
  return { x: node.x + node.w / 2, y: node.y + node.h / 2 };
}

/** Where the ray from a node's center toward `toward` leaves the node's outline. */
export function nodeBoundaryPoint(node: DiagramNode, toward: DiagramPoint): DiagramPoint {
  const origin = center(node);
  const dx = toward.x - origin.x;
  const dy = toward.y - origin.y;
  if (dx === 0 && dy === 0) return origin;
  const halfW = node.w / 2;
  const halfH = node.h / 2;
  const scale =
    node.shape === "diamond"
      ? 1 / (Math.abs(dx) / halfW + Math.abs(dy) / halfH)
      : 1 / Math.max(Math.abs(dx) / halfW, Math.abs(dy) / halfH);
  return { x: origin.x + dx * scale, y: origin.y + dy * scale };
}

function quadraticPoint(
  p0: DiagramPoint,
  p1: DiagramPoint,
  p2: DiagramPoint,
  t: number,
): DiagramPoint {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
  };
}

/**
 * Connector path between two node bounds for elbow, straight or arc routing.
 * Recomputed from node positions on every render so edges stay attached.
 */
export function edgeGeometry(edge: DiagramEdge, from: DiagramNode, to: DiagramNode): EdgeGeometry {
  const fromCenter = center(from);
  const toCenter = center(to);
  if (edge.routing === "straight") {
    const start = nodeBoundaryPoint(from, toCenter);
    const end = nodeBoundaryPoint(to, fromCenter);
    return {
      path: `M ${round(start.x)} ${round(start.y)} L ${round(end.x)} ${round(end.y)}`,
      label: { x: round((start.x + end.x) / 2), y: round((start.y + end.y) / 2 - 10) },
      start,
      end,
      samples: [start, end],
    };
  }
  if (edge.routing === "arc") {
    const start = nodeBoundaryPoint(from, toCenter);
    const end = nodeBoundaryPoint(to, fromCenter);
    const midX = (start.x + end.x) / 2;
    const midY = (start.y + end.y) / 2;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy) || 1;
    const offset = Math.min(90, Math.max(26, length * 0.22));
    const controlX = midX - (dy / length) * offset;
    const controlY = midY + (dx / length) * offset;
    const samples: DiagramPoint[] = [];
    for (let index = 0; index <= 32; index += 1) {
      samples.push(quadraticPoint(start, { x: controlX, y: controlY }, end, index / 32));
    }
    const label = {
      x: round(0.25 * start.x + 0.5 * controlX + 0.25 * end.x),
      y: round(0.25 * start.y + 0.5 * controlY + 0.25 * end.y - 10),
    };
    return {
      path: `M ${round(start.x)} ${round(start.y)} Q ${round(controlX)} ${round(controlY)} ${round(end.x)} ${round(end.y)}`,
      label,
      start,
      end,
      samples,
    };
  }
  // Elbow: exit the sides that face the other node, then step orthogonally.
  if (Math.abs(toCenter.x - fromCenter.x) >= Math.abs(toCenter.y - fromCenter.y)) {
    const rightward = toCenter.x >= fromCenter.x;
    const start = { x: rightward ? from.x + from.w : from.x, y: fromCenter.y };
    const end = { x: rightward ? to.x : to.x + to.w, y: toCenter.y };
    const midX = (start.x + end.x) / 2;
    return {
      path: `M ${round(start.x)} ${round(start.y)} L ${round(midX)} ${round(start.y)} L ${round(midX)} ${round(end.y)} L ${round(end.x)} ${round(end.y)}`,
      label: { x: round(midX), y: round((start.y + end.y) / 2 - 8) },
      start,
      end,
      samples: [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end],
    };
  }
  const downward = toCenter.y >= fromCenter.y;
  const start = { x: fromCenter.x, y: downward ? from.y + from.h : from.y };
  const end = { x: toCenter.x, y: downward ? to.y : to.y + to.h };
  const midY = (start.y + end.y) / 2;
  return {
    path: `M ${round(start.x)} ${round(start.y)} L ${round(start.x)} ${round(midY)} L ${round(end.x)} ${round(midY)} L ${round(end.x)} ${round(end.y)}`,
    label: { x: round((start.x + end.x) / 2), y: round(midY - 8) },
    start,
    end,
    samples: [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end],
  };
}

function pointAlong(samples: DiagramPoint[], distance: number): DiagramPoint {
  if (samples.length === 0) return { x: 0, y: 0 };
  const first = samples[0] as DiagramPoint;
  if (samples.length === 1 || distance <= 0) return { ...first };
  let remaining = distance;
  for (let index = 1; index < samples.length; index += 1) {
    const from = samples[index - 1] as DiagramPoint;
    const to = samples[index] as DiagramPoint;
    const segment = Math.hypot(to.x - from.x, to.y - from.y);
    if (segment >= remaining) {
      const t = segment === 0 ? 0 : remaining / segment;
      return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    }
    remaining -= segment;
  }
  return { ...(samples[samples.length - 1] as DiagramPoint) };
}

function pathLength(samples: DiagramPoint[]): number {
  let total = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const from = samples[index - 1] as DiagramPoint;
    const to = samples[index] as DiagramPoint;
    total += Math.hypot(to.x - from.x, to.y - from.y);
  }
  return total;
}

/** Center point for an edge GIF sticker: midpoint (below the edge label) or near the head. */
export function edgeStickerPoint(
  edge: DiagramEdge,
  geometry: EdgeGeometry,
  placement: EdgeGifPlacement,
): DiagramPoint {
  const total = pathLength(geometry.samples);
  const headOffset = Math.min(22, total * 0.45);
  if (placement === "head") return pointAlong(geometry.samples, Math.max(0, total - headOffset));
  const mid = pointAlong(geometry.samples, total / 2);
  if (edge.routing === "elbow" && Math.abs(geometry.start.x - geometry.end.x) < 0.5) {
    return { x: mid.x + 16, y: mid.y };
  }
  return { x: mid.x, y: mid.y + 16 };
}
