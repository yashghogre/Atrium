import type { Camera, CardDto } from "./cards";
import type { EdgeDto } from "./edges";

export const SPACES = ["map", "brain", "work", "inbox", "archive"] as const;
export type Space = (typeof SPACES)[number];

export const BOARD_TYPES = ["map", "brain", "plan", "research", "decision", "inbox"] as const;
export type BoardType = (typeof BOARD_TYPES)[number];

export interface GardenRecord {
  id: string;
  name: string;
  /** Garden folder (the folder that contains .atrium/). */
  path: string;
  db_path: string;
  created_at: string;
  last_opened_at: string | null;
}

export interface BoardSummary {
  id: string;
  garden_id: string;
  space: Space;
  type: BoardType;
  title: string;
  status: "active" | "archived";
  /** True while the Board carries the Temporary flag (temp_until is set). */
  temporary: boolean;
  /** ISO time when a Temporary Board moves to Archive; null when not temporary. */
  temp_until: string | null;
  sort_order: number;
  rev: number;
  card_count: number;
  created_at: string;
  updated_at: string;
}

export interface CardRow {
  id: string;
  board_id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  parent_id: string | null;
  body_json: string;
  style_json: string;
  rev: number;
  source_paths_json: string;
  verified_commit: string | null;
  status: string | null;
  tags_json: string;
  updated_by: string | null;
  updated_at: string;
}

export interface BoardDetail {
  board: BoardSummary;
  cards: CardDto[];
  edges: EdgeDto[];
  camera: Camera;
}
