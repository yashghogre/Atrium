export interface Garden {
  id: string;
  name: string;
  path: string;
  db_path: string;
  created_at: string;
  last_opened_at: string | null;
}

export interface Board {
  id: string;
  garden_id: string;
  space: "map" | "brain" | "work" | "inbox" | "archive";
  type: "map" | "brain" | "plan" | "research" | "decision" | "inbox";
  title: string;
  status: "active" | "archived";
  temporary: boolean;
  temp_until: string | null;
  sort_order: number;
  rev: number;
  card_count: number;
  created_at: string;
  updated_at: string;
}

export type CardKind =
  | "sticky"
  | "note"
  | "question"
  | "decision"
  | "source"
  | "link"
  | "heading"
  | "code"
  | "table"
  | "frame"
  | "portal";

export interface CardBody {
  text: string;
  target_board_id?: string | null;
}

export interface CardBodyPatch {
  text?: string;
  target_board_id?: string | null;
}

export interface Card {
  id: string;
  board_id: string;
  kind: CardKind;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  parent_id: string | null;
  body: CardBody;
  style: Record<string, unknown>;
  rev: number;
  source_paths: string[];
  verified_commit: string | null;
  status: string | null;
  tags: string[];
  updated_by: string | null;
  updated_at: string;
}

export interface CardPatch {
  body?: CardBodyPatch;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rot?: number;
  style?: Record<string, unknown>;
  parent_id?: string | null;
}

export interface EdgeStyle {
  line: "solid" | "dashed";
  arrow: "forward" | "back" | "both" | "none";
}

export interface Edge {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  style: EdgeStyle;
  meta: Record<string, unknown>;
  rev: number;
}

export interface Camera {
  x: number;
  y: number;
  z: number;
}

export const DEFAULT_CAMERA: Camera = { x: 0, y: 0, z: 1 };

export interface BoardDetailResponse {
  board: Board;
  cards: Card[];
  edges?: Edge[];
  camera: Camera;
}

export interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  title: string;
  type: string | null;
  space: string | null;
  temporary: boolean;
  creatable: boolean;
  card_count: number;
}

export class ApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function apiRequest<T>(
  token: string,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: { code?: string; message?: string } })
    | null;
  if (!response.ok) {
    throw new ApiError(
      payload?.error?.code ?? "internal",
      payload?.error?.message ?? `Request failed (${response.status})`,
    );
  }
  if (!payload) throw new ApiError("internal", "The daemon returned an empty response.");
  return payload;
}

export function apiGet<T>(token: string, path: string): Promise<T> {
  return apiRequest<T>(token, path);
}
