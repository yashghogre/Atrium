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

export interface Card {
  id: string;
  board_id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  body_json: string;
  style_json: string;
  status: string | null;
  tags_json: string;
  [key: string]: unknown;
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
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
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
  return apiRequest<T>(token, "GET", path);
}
