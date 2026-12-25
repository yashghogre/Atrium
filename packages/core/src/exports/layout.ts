import type { CardDto } from "../cards";
import type { ExportBoard } from "./collect";

export const EXPORT_MARGIN = 40;
export const GARDEN_BOARD_GAP = 40;
export const BOARD_GROUP_HEADER = 64;
export const BOARD_GROUP_PADDING = 32;

export interface BoardPlacement {
  board: ExportBoard;
  /** Offset added to Board-local card coordinates to place them in the export scene. */
  dx: number;
  dy: number;
  /** Present for Garden exports: the wrapping Board group rectangle. */
  group: { x: number; y: number; width: number; height: number } | null;
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function cardBounds(cards: readonly CardDto[]): Bounds {
  if (cards.length === 0) return { minX: 0, minY: 0, maxX: 320, maxY: 200 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const card of cards) {
    minX = Math.min(minX, card.x);
    minY = Math.min(minY, card.y);
    maxX = Math.max(maxX, card.x + card.w);
    maxY = Math.max(maxY, card.y + card.h);
  }
  return { minX, minY, maxX, maxY };
}

/** Lay out Boards vertically; Garden exports wrap each Board in a labelled group. */
export function layoutBoardPlacements(
  boards: readonly ExportBoard[],
  scope: "board" | "garden",
): BoardPlacement[] {
  const placements: BoardPlacement[] = [];
  let cursorY = EXPORT_MARGIN;
  for (const board of boards) {
    const bounds = cardBounds(board.cards);
    const contentWidth = Math.max(320, bounds.maxX - bounds.minX);
    const contentHeight = Math.max(200, bounds.maxY - bounds.minY);
    if (scope === "garden") {
      const group = {
        x: EXPORT_MARGIN,
        y: cursorY,
        width: contentWidth + BOARD_GROUP_PADDING * 2,
        height: BOARD_GROUP_HEADER + contentHeight + BOARD_GROUP_PADDING,
      };
      placements.push({
        board,
        dx: group.x + BOARD_GROUP_PADDING - bounds.minX,
        dy: group.y + BOARD_GROUP_HEADER - bounds.minY,
        group,
      });
      cursorY += group.height + GARDEN_BOARD_GAP;
    } else {
      placements.push({
        board,
        dx: EXPORT_MARGIN - bounds.minX,
        dy: EXPORT_MARGIN - bounds.minY,
        group: null,
      });
    }
  }
  return placements;
}

export function boardGroupLabel(board: ExportBoard): string {
  return `${board.info.space.toUpperCase()} / ${board.info.title}`;
}
