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
  sort_order: number;
  rev: number;
  card_count: number;
  created_at: string;
  updated_at: string;
}

export async function apiGet<T>(token: string, path: string): Promise<T> {
  const response = await fetch(path, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new Error(body?.error?.message ?? `Request failed (${response.status})`);
  }
  return (await response.json()) as T;
}
