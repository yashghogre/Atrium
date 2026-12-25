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

export type MediaCardKind = "image" | "gif" | "sticker" | "voice" | "video" | "file/pdf";
export type DeviceFrame = "phone" | "tablet" | "desktop";

export type ChartType = "bar" | "line" | "pie";

export interface ChartRow {
  label: string;
  value: number;
}

export interface ChartData {
  chartType: ChartType;
  columns: [string, string];
  rows: ChartRow[];
}

export type NativeDiagramType = "flowchart" | "architecture" | "freeform";
export type ReadOnlyDiagramType = "sequence" | "er" | "bpmn" | "class";
export type DiagramType = NativeDiagramType | ReadOnlyDiagramType;
export type NodeShape = "box" | "diamond" | "pill" | "cylinder" | "document" | "cloud";
export type DiagramNodeKind = "shape" | "icon" | "group" | "legend" | "note";
export type DiagramEdgeLine = "solid" | "dashed";
export type DiagramEdgeArrow = "forward" | "back" | "both" | "none";
export type DiagramEdgeRouting = "elbow" | "straight" | "arc";
export type NodeGifPlacement = "tile" | "background";
export type EdgeGifPlacement = "midpoint" | "head";
export type DiagramThemePreset = "pastel" | "bold" | "outline";
export type DiagramThemeTypeface = "rough" | "clean" | "mono";

export interface DiagramTheme {
  preset?: DiagramThemePreset;
  typeface?: DiagramThemeTypeface;
}

export interface DiagramNode {
  id: string;
  kind: DiagramNodeKind;
  shape?: NodeShape;
  icon?: string;
  label: string;
  text?: string;
  items?: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  parentId?: string;
  style?: Record<string, unknown>;
  gifAssetId?: string;
  gifPlacement?: NodeGifPlacement;
}

export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  style: DiagramEdgeLine;
  arrow: DiagramEdgeArrow;
  routing: DiagramEdgeRouting;
  override?: Record<string, unknown>;
  gifAssetId?: string;
  gifPlacement?: EdgeGifPlacement;
}

export interface DiagramGraph {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export interface DiagramDto {
  id: string;
  card_id: string;
  board_id: string;
  diagram_type: DiagramType;
  title: string;
  rev: number;
  read_only: boolean;
  graph: DiagramGraph;
  mermaid: string;
  source_text: string;
  source_lang: string;
  source_hash: string;
  theme: DiagramTheme;
  layout: { mode: string };
}

export interface IconData {
  name: string;
  label: string;
  body: string;
  viewBox: string;
  source: "iconify" | "custom";
}

export interface IconSearchResult extends IconData {
  id?: string;
  svg?: string;
}

export interface DiagramResponse {
  diagram: DiagramDto;
  garden_id?: string;
  icon_data?: Record<string, IconData>;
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
  | "portal"
  | "chart"
  | "diagram"
  | "device"
  | MediaCardKind;

export type CardStatus = "todo" | "in progress" | "blocked" | "done";

export interface CardBody {
  text?: string;
  asset_id?: string;
  filename?: string;
  target_board_id?: string | null;
  chartType?: ChartType;
  columns?: [string, string];
  rows?: ChartRow[];
  diagram_type?: DiagramType;
  frame?: DeviceFrame;
}

export interface CardBodyPatch {
  text?: string;
  target_board_id?: string | null;
  asset_id?: string;
  filename?: string;
  chartType?: ChartType;
  columns?: [string, string];
  rows?: ChartRow[];
  frame?: DeviceFrame;
}

export interface AssetMeta {
  id: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  alt: string | null;
  transcript: string | null;
  filename: string | null;
  source: Record<string, unknown>;
  created_at: string;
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
  status: CardStatus | null;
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
  status?: CardStatus | null;
  tags?: string[];
  source_paths?: string[];
  verified_commit?: string | null;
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
  source: "builtin" | "user";
}

export class ApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type ChangeActorKind = "person" | "agent" | "system";

export interface ChangeEvent {
  type: "change";
  garden_id: string;
  origin: string | null;
  change_rev: number | null;
  actor: string;
  actor_kind: ChangeActorKind;
  op: string;
  board_id: string | null;
  node_id: string | null;
  changed: { boards: string[]; cards: string[]; edges: string[] };
  board_rev?: number;
  created_at: string;
}

export interface PresenceSession {
  session_id: string;
  label: string;
  client_name: string | null;
  client_version: string | null;
  garden_id: string | null;
  tool: string | null;
  last_tool_call: string | null;
  connected_at: string;
}

export interface PresenceEvent {
  type: "presence";
  sessions: PresenceSession[];
  count: number;
  window_ms: number;
}

const clientOrigin =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `web-${Math.random().toString(36).slice(2)}-${Date.now()}`;

/** Per-tab id echoed by WebSocket change events so the writer ignores its own edits. */
export function getClientOrigin(): string {
  return clientOrigin;
}

const ORIGIN_HEADERS = { "x-atrium-origin": clientOrigin };

export async function apiRequest<T>(
  token: string,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    ...ORIGIN_HEADERS,
  };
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

async function throwApiError(response: Response): Promise<never> {
  const payload = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  throw new ApiError(
    payload?.error?.code ?? "internal",
    payload?.error?.message ?? `Request failed (${response.status})`,
  );
}

/** Upload file bytes to a Garden's Asset store (content-addressed and deduplicated). */
export async function uploadAsset(
  token: string,
  gardenId: string,
  file: File,
  options: { durationMs?: number } = {},
): Promise<AssetMeta> {
  const params = new URLSearchParams();
  if (file.name) params.set("filename", file.name);
  if (options.durationMs !== undefined && Number.isFinite(options.durationMs)) {
    params.set("duration_ms", String(Math.max(0, Math.round(options.durationMs))));
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    ...ORIGIN_HEADERS,
  };
  if (file.type) headers["content-type"] = file.type;
  const query = params.toString();
  const response = await fetch(
    `/api/gardens/${encodeURIComponent(gardenId)}/assets${query ? `?${query}` : ""}`,
    { method: "POST", headers, body: file },
  );
  if (!response.ok) await throwApiError(response);
  const payload = (await response.json()) as { asset: AssetMeta };
  return payload.asset;
}

/** Fetch Asset bytes with the daemon token so the UI can show them through blob URLs. */
export async function apiBlob(token: string, path: string): Promise<Blob> {
  const response = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) await throwApiError(response);
  return response.blob();
}

export interface ApiDownload {
  blob: Blob;
  filename: string;
}

function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const plain = /filename="([^"]+)"/i.exec(header) ?? /filename=([^;]+)/i.exec(header);
  const value = plain?.[1]?.trim();
  return value && value.length > 0 ? value : fallback;
}

/** Download a static export through an authenticated read-only GET route. */
export async function apiDownload(
  token: string,
  path: string,
  fallbackFilename: string,
): Promise<ApiDownload> {
  const response = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) await throwApiError(response);
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(
      response.headers.get("content-disposition"),
      fallbackFilename,
    ),
  };
}

export interface SettingsState {
  gifPackEnabled: boolean;
  gifProvider: {
    provider: "giphy";
    configured: boolean;
  };
}

export interface GardenSettingsState {
  read_only: boolean;
  updated_at: string | null;
}

export interface GifPackItem {
  id: string;
  name: string;
  tags: string[];
  filename: string;
  mime: "image/gif";
  width: number;
  height: number;
}

export interface GifPackResponse {
  enabled: boolean;
  items: GifPackItem[];
}

export interface GifSearchResult {
  id: string;
  title: string;
  previewUrl: string;
  url: string;
  width: number | null;
  height: number | null;
  assetId: string | null;
}

export interface GifSearchResponse {
  provider: "giphy";
  query: string;
  results: GifSearchResult[];
}

export interface GifCacheResponse {
  asset: AssetMeta;
  deduped: boolean;
}
