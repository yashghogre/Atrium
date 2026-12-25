import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { BUN_BIN, CLI_ENTRY, type OpenResult, type TestWorkspace } from "./workspace";

export interface McpSession {
  client: Client;
  transport: StdioClientTransport;
  close: () => Promise<void>;
}

export interface HttpMcpSession {
  client: Client;
  transport: StreamableHTTPClientTransport;
  close: () => Promise<void>;
}

/** Drive the daemon's loopback HTTP MCP endpoint with the real streamable HTTP client. */
export async function connectMcpHttp(
  open: OpenResult,
  options: { clientName?: string; token?: string | null } = {},
): Promise<HttpMcpSession> {
  const headers: Record<string, string> = {};
  const token = options.token === undefined ? open.token : options.token;
  if (token) headers.authorization = `Bearer ${token}`;
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${open.port}/mcp`),
    { requestInit: { headers } },
  );
  const client = new Client({
    name: options.clientName ?? "atrium-http-seam-test",
    version: "0.1.0",
  });
  await client.connect(transport);
  return {
    client,
    transport,
    close: async () => {
      await transport.terminateSession().catch(() => {});
      await client.close().catch(() => {});
    },
  };
}

/** Drive the real `atrium mcp` stdio entry with a real MCP client. */
export async function connectMcp(
  workspace: TestWorkspace,
  options: { cwd: string; extraEnv?: Record<string, string>; clientName?: string },
): Promise<McpSession> {
  const transport = new StdioClientTransport({
    command: BUN_BIN,
    args: [CLI_ENTRY, "mcp"],
    cwd: options.cwd,
    env: workspace.env(options.extraEnv),
    stderr: "pipe",
  });
  const client = new Client({ name: options.clientName ?? "atrium-seam-test", version: "0.1.0" });
  await client.connect(transport);
  return {
    client,
    transport,
    close: async () => {
      await client.close();
    },
  };
}

export interface BoardView {
  id: string;
  space: string;
  type: string;
  title: string;
  status: string;
  temporary: boolean;
  temp_until: string | null;
  sort_order: number;
  rev: number;
  card_count: number;
  updated_at: string;
}

export interface ListBoardsResult {
  garden: { id: string; name: string; path: string };
  boards: BoardView[];
}

export interface WriteBoardResult {
  ok: boolean;
  board: BoardView;
  ids: string[];
  rev: number;
  change_rev?: number | null;
  summary: string;
}

export interface SearchResultView {
  kind: "board" | "card";
  id: string;
  board_id: string;
  board_title: string;
  board_space: string;
  card_kind: string | null;
  status: string | null;
  tags: string[];
  snippet: string;
}

export interface SearchResponseView {
  garden_id: string;
  query: string;
  counts: { boards: number; cards: number; total: number };
  results: SearchResultView[];
}

export interface ChangeRecordView {
  rev: number;
  actor: string;
  actor_kind: string;
  op: string;
  board_id: string | null;
  node_id: string | null;
  patch: {
    summary?: string;
    items: Array<{
      type: string;
      id: string;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    }>;
    orders: Array<{ space: string; before: unknown[]; after: unknown[] }>;
  };
  created_at: string;
  reverted_by_rev: number | null;
}

export interface ChangesResult {
  garden_id: string;
  latest_rev: number;
  changes: ChangeRecordView[];
}

export interface RevertResult {
  ok: boolean;
  reverted_rev: number;
  rev: number;
  ids: string[];
  summary: string;
  change: ChangeRecordView;
}

export interface ToolCallOutcome<T = unknown> {
  isError: boolean;
  result?: T;
  error?: { code: string; message: string };
}

/** Call any MCP tool and read its structured result or structured error payload. */
export async function callTool<T = unknown>(
  session: McpSession | HttpMcpSession,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCallOutcome<T>> {
  const response = await session.client.callTool({ name, arguments: args });
  const textBlock = Array.isArray(response.content)
    ? (response.content as Array<{ type: string; text?: string }>).find(
        (block) => block.type === "text",
      )
    : undefined;
  const text = textBlock?.text ?? "";
  const parsed = text ? JSON.parse(text) : null;
  if (response.isError) {
    return { isError: true, error: parsed?.error };
  }
  const result = (response.structuredContent ?? parsed) as T;
  return { isError: false, result };
}

export function callListBoards(
  session: McpSession | HttpMcpSession,
  args: { garden_id?: string } = {},
): Promise<ToolCallOutcome<ListBoardsResult>> {
  return callTool<ListBoardsResult>(session, "list_boards", args);
}

export function callCreateBoard(
  session: McpSession | HttpMcpSession,
  args: Record<string, unknown>,
): Promise<ToolCallOutcome<WriteBoardResult>> {
  return callTool<WriteBoardResult>(session, "create_board", args);
}

export function callUpdateBoard(
  session: McpSession | HttpMcpSession,
  args: {
    board_id: string;
    patch: Record<string, unknown>;
    expected_rev: number;
  },
): Promise<ToolCallOutcome<WriteBoardResult>> {
  return callTool<WriteBoardResult>(session, "update_board", args);
}

export interface EdgeView {
  id: string;
  board_id: string;
  from_id: string;
  to_id: string;
  label: string | null;
  style: { line: string; arrow: string };
  meta: Record<string, unknown>;
  rev: number;
}

export interface CreateEdgesResult {
  ok: boolean;
  ids: string[];
  edges: EdgeView[];
}

export function callCreateEdges(
  session: McpSession | HttpMcpSession,
  args: {
    board_id: string;
    edges: Array<Record<string, unknown>>;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<CreateEdgesResult>> {
  return callTool<CreateEdgesResult>(session, "create_edges", args);
}

export interface DeleteEdgesResult {
  ok: boolean;
  ids?: string[];
  rev?: number;
  change_rev?: number;
  summary?: string;
  dry_run?: boolean;
  confirmation_token?: string;
  expires_at?: string;
}

export function callDeleteEdges(
  session: McpSession | HttpMcpSession,
  args: {
    edges: Array<{ id: string; expected_rev: number }>;
    dry_run?: boolean;
    confirmation_token?: string;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<DeleteEdgesResult>> {
  return callTool<DeleteEdgesResult>(session, "delete_edges", args);
}

export interface DeleteNodesResult {
  ok: boolean;
  ids?: string[];
  rev?: number;
  change_rev?: number;
  summary?: string;
  dry_run?: boolean;
  confirmation_token?: string;
  expires_at?: string;
  counts?: { cards: number; edges: number; frame_members_detached: number };
}

export function callDeleteNodes(
  session: McpSession | HttpMcpSession,
  args: {
    nodes: Array<{ id: string; expected_rev: number }>;
    dry_run?: boolean;
    confirmation_token?: string;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<DeleteNodesResult>> {
  return callTool<DeleteNodesResult>(session, "delete_nodes", args);
}

export interface PatchBoardResult {
  ok: boolean;
  ids: string[];
  rev: number;
  change_rev: number;
  summary: string;
}

export function callPatchBoard(
  session: McpSession | HttpMcpSession,
  args: {
    board_id: string;
    ops: Array<Record<string, unknown>>;
    expected_rev?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<PatchBoardResult>> {
  return callTool<PatchBoardResult>(session, "patch_board", args);
}

export interface CreateGardenResult {
  ok: boolean;
  created: boolean;
  garden: { id: string; name: string; path: string };
  boards: BoardView[];
  summary: string;
}

export function callCreateGarden(
  session: McpSession | HttpMcpSession,
  args: { path: string; name?: string },
): Promise<ToolCallOutcome<CreateGardenResult>> {
  return callTool<CreateGardenResult>(session, "create_garden", args);
}

export function callSearch(
  session: McpSession | HttpMcpSession,
  args: {
    query: string;
    garden_id?: string;
    board_id?: string;
    kinds?: string[];
    tags?: string[];
    limit?: number;
  },
): Promise<ToolCallOutcome<SearchResponseView>> {
  return callTool<SearchResponseView>(session, "search", args);
}

export interface GardenView {
  id: string;
  name: string;
  path: string;
  db_path: string;
  created_at: string;
  last_opened_at: string | null;
}

export interface ListGardensResult {
  gardens: GardenView[];
}

export function callListGardens(
  session: McpSession | HttpMcpSession,
): Promise<ToolCallOutcome<ListGardensResult>> {
  return callTool<ListGardensResult>(session, "list_gardens", {});
}

export interface OutlineCardView {
  id: string;
  board_id: string;
  kind: string;
  title: string;
  snippet: string;
  status: string | null;
  tags: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  parent_id: string | null;
  rev: number;
  edge_count: { outgoing: number; incoming: number; total: number };
  diagram_id: string | null;
}

export interface DiagramNodeView {
  id: string;
  kind: string;
  shape?: string;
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
  gifPlacement?: string;
}

export interface OutlineFrameView {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  card_ids: string[];
}

export interface OutlineDiagramView {
  id: string;
  node_id: string;
  diagram_type: string;
  source_lang: string;
  node_count: number;
  edge_count: number;
  rev: number;
}

export interface BoardOutlineView {
  garden: { id: string; name: string; path: string };
  board: BoardView;
  frames: OutlineFrameView[];
  cards: OutlineCardView[];
  diagrams: OutlineDiagramView[];
  edge_count: number;
  counts: { cards: number; frames: number; edges: number; diagrams: number };
}

export function callGetBoardOutline(
  session: McpSession | HttpMcpSession,
  args: { board_id: string; garden_id?: string },
): Promise<ToolCallOutcome<BoardOutlineView>> {
  return callTool<BoardOutlineView>(session, "get_board_outline", args);
}

export interface ContextCardView {
  id: string;
  board_id: string;
  kind: string;
  title: string;
  snippet: string;
  status: string | null;
  tags: string[];
  rev: number;
}

export interface ContextView {
  garden: { id: string; name: string; path: string };
  source: "ui" | "fallback";
  active_board: BoardView | null;
  selected_cards: ContextCardView[];
  selected_diagram_id: string | null;
  selected_diagram_node_ids: string[];
  camera: { x: number; y: number; z: number };
  recent_changes: Array<{
    rev: number;
    actor: string;
    actor_kind: string;
    op: string;
    board_id: string | null;
    node_id: string | null;
    summary: string;
    created_at: string;
  }>;
  latest_rev: number;
  updated_at: string | null;
}

export function callGetContext(
  session: McpSession | HttpMcpSession,
  args: { board_id?: string; garden_id?: string } = {},
): Promise<ToolCallOutcome<ContextView>> {
  return callTool<ContextView>(session, "get_context", args);
}

export interface SubgraphNodeView {
  id: string;
  board_id: string;
  kind: string;
  title: string;
  snippet: string;
  status: string | null;
  tags: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  parent_id: string | null;
  rev: number;
}

export interface SubgraphView {
  garden: { id: string; name: string; path: string };
  start_id: string;
  depth: number;
  nodes: SubgraphNodeView[];
  edges: EdgeView[];
  diagrams: Array<{
    id: string;
    node_id: string;
    diagram_type: string;
    source_lang: string;
    nodes: unknown[];
    edges: unknown[];
    rev: number;
  }>;
  counts: { nodes: number; edges: number; diagrams: number };
}

export function callGetSubgraph(
  session: McpSession | HttpMcpSession,
  args: { id: string; depth?: number; garden_id?: string },
): Promise<ToolCallOutcome<SubgraphView>> {
  return callTool<SubgraphView>(session, "get_subgraph", args);
}

export interface SkillIndexView {
  name: string;
  description: string;
  uri: string;
  topics: Array<{ id: string; title: string; description: string; uri: string }>;
}

export interface SkillTopicView {
  topic: string;
  title: string;
  description: string;
  uri: string;
  content: string;
}

export function callReadSkill(
  session: McpSession | HttpMcpSession,
  args: { topic?: string } = {},
): Promise<ToolCallOutcome<SkillIndexView | SkillTopicView>> {
  return callTool<SkillIndexView | SkillTopicView>(session, "read_skill", args);
}

export interface DiagramEdgeView {
  id: string;
  from: string;
  to: string;
  label: string;
  style: string;
  arrow: string;
  routing: string;
  override?: Record<string, unknown>;
  gifAssetId?: string;
  gifPlacement?: string;
}

export interface DiagramView {
  id: string;
  card_id: string;
  board_id: string;
  diagram_type: string;
  title: string;
  rev: number;
  read_only?: boolean;
  graph: { nodes: DiagramNodeView[]; edges: DiagramEdgeView[] };
  mermaid: string;
  source_text: string;
  source_hash: string;
  source_lang: string;
  theme: Record<string, unknown>;
  layout: { mode: string };
}

export interface CreateDiagramResult {
  ok: boolean;
  id: string;
  diagram_id: string;
  card_id: string;
  ids: string[];
  rev: number;
  change_rev: number;
  summary: string;
  diagram: DiagramView;
}

export interface AddDiagramNodesResult {
  ok: boolean;
  ids: string[];
  nodes: DiagramNodeView[];
  rev: number;
  change_rev: number;
  summary: string;
}

export interface ConnectDiagramNodesResult {
  ok: boolean;
  ids: string[];
  edges: DiagramEdgeView[];
  rev: number;
  change_rev: number;
  summary: string;
}

export interface DeleteDiagramElementsResult {
  ok: boolean;
  dry_run: boolean;
  operation?: string;
  ids?: string[];
  would_delete?: { nodes: string[]; edges: string[] };
  deleted?: { nodes: string[]; edges: string[] };
  rev?: number;
  change_rev?: number | null;
  summary: string;
  confirmation_token?: string;
  expires_at?: string;
}

export interface LayoutDiagramResult {
  ok: boolean;
  ids: string[];
  positions: Array<{ id: string; x: number; y: number; w?: number; h?: number }>;
  rev: number;
  change_rev: number;
  summary: string;
}

export interface IconView {
  name: string;
  label: string;
  source: string;
  body: string;
  viewBox: string;
  id?: string;
  svg?: string;
}

export interface SearchIconsResult {
  ok: boolean;
  query: string;
  icons: IconView[];
  results: IconView[];
  count: number;
}

export interface SetDiagramThemeResult {
  ok: boolean;
  ids: string[];
  rev: number;
  change_rev: number;
  theme: Record<string, unknown>;
  diagram: DiagramView;
  summary: string;
}

export function callCreateDiagram(
  session: McpSession | HttpMcpSession,
  args: {
    board_id: string;
    diagram_type: string;
    title?: string;
    x?: number;
    y?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<CreateDiagramResult>> {
  return callTool<CreateDiagramResult>(session, "create_diagram", args);
}

export function callAddDiagramNodes(
  session: McpSession | HttpMcpSession,
  args: {
    diagram_id: string;
    nodes: Array<Record<string, unknown>>;
    expected_rev?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<AddDiagramNodesResult>> {
  return callTool<AddDiagramNodesResult>(session, "add_diagram_nodes", args);
}

export function callUpdateDiagramNodes(
  session: McpSession | HttpMcpSession,
  args: {
    diagram_id: string;
    nodes: Array<Record<string, unknown>>;
    expected_rev?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<AddDiagramNodesResult>> {
  return callTool<AddDiagramNodesResult>(session, "update_diagram_nodes", args);
}

export function callConnectDiagramNodes(
  session: McpSession | HttpMcpSession,
  args: {
    diagram_id: string;
    edges: Array<Record<string, unknown>>;
    expected_rev?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<ConnectDiagramNodesResult>> {
  return callTool<ConnectDiagramNodesResult>(session, "connect_diagram_nodes", args);
}

export function callDeleteDiagramElements(
  session: McpSession | HttpMcpSession,
  args: {
    diagram_id: string;
    ids: string[];
    dry_run?: boolean;
    confirmation_token?: string;
    expected_rev?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<DeleteDiagramElementsResult>> {
  return callTool<DeleteDiagramElementsResult>(session, "delete_diagram_elements", args);
}

export interface RevertDryRunResult {
  ok: boolean;
  dry_run: boolean;
  operation: string;
  change_rev: number;
  ids: string[];
  summary: string;
  confirmation_token: string;
  expires_at: string;
  would_revert: { rev: number; actor: string; actor_kind: string; op: string; ids: string[] };
}

export function callRevertChange(
  session: McpSession | HttpMcpSession,
  args: {
    rev: number;
    dry_run?: boolean;
    confirmation_token?: string;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<RevertResult | RevertDryRunResult>> {
  return callTool<RevertResult | RevertDryRunResult>(session, "revert_change", args);
}

export function callLayoutDiagram(
  session: McpSession | HttpMcpSession,
  args: {
    diagram_id: string;
    algorithm?: string;
    direction?: string;
    scope?: unknown;
    expected_rev?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<LayoutDiagramResult>> {
  return callTool<LayoutDiagramResult>(session, "layout_diagram", args);
}

export function callGetDiagram(
  session: McpSession | HttpMcpSession,
  args: { diagram_id: string; garden_id?: string },
): Promise<ToolCallOutcome<DiagramView>> {
  return callTool<DiagramView>(session, "get_diagram", args);
}

export interface MermaidDiagramDiff {
  added_nodes: string[];
  removed_nodes: string[];
  updated_nodes: string[];
  added_edges: string[];
  removed_edges: string[];
  updated_edges: string[];
}

export interface ApplyMermaidResult {
  ok: boolean;
  ids: string[];
  changed: boolean;
  diff: MermaidDiagramDiff;
  rev: number;
  change_rev: number | null;
  summary: string;
  diagram: DiagramView;
}

export interface ImportMermaidResult {
  ok: boolean;
  id: string;
  diagram_id: string;
  card_id: string;
  ids: string[];
  rev: number;
  change_rev: number;
  summary: string;
  diagram: DiagramView;
}

export function callApplyMermaid(
  session: McpSession | HttpMcpSession,
  args: {
    diagram_id: string;
    source: string;
    expected_rev?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<ApplyMermaidResult>> {
  return callTool<ApplyMermaidResult>(session, "apply_mermaid", args);
}

export function callImportMermaid(
  session: McpSession | HttpMcpSession,
  args: {
    board_id: string;
    source: string;
    title?: string;
    x?: number;
    y?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<ImportMermaidResult>> {
  return callTool<ImportMermaidResult>(session, "import_mermaid", args);
}

export function callSetDiagramTheme(
  session: McpSession | HttpMcpSession,
  args: {
    diagram_id: string;
    preset?: string;
    typeface?: string;
    expected_rev?: number;
    garden_id?: string;
  },
): Promise<ToolCallOutcome<SetDiagramThemeResult>> {
  return callTool<SetDiagramThemeResult>(session, "set_diagram_theme", args);
}

export function callSearchIcons(
  session: McpSession | HttpMcpSession,
  args: { query: string; limit?: number; garden_id?: string },
): Promise<ToolCallOutcome<SearchIconsResult>> {
  return callTool<SearchIconsResult>(session, "search_icons", args);
}

export interface ValidationFindingView {
  code: string;
  severity: "error" | "warning";
  message: string;
  board_id: string;
  card_id?: string;
  path?: string;
  edge_id?: string;
  diagram_id?: string;
  element_id?: string;
  commit?: string;
  details?: Record<string, unknown>;
}

export interface ValidationResultView {
  garden: { id: string; name: string; path: string };
  ok: boolean;
  board_id: string;
  findings: ValidationFindingView[];
  summary: {
    total: number;
    errors: number;
    warnings: number;
    by_code: Record<string, number>;
  };
}

export function callValidateBoard(
  session: McpSession | HttpMcpSession,
  args: { board_id: string; garden_id?: string },
): Promise<ToolCallOutcome<ValidationResultView>> {
  return callTool<ValidationResultView>(session, "validate_board", args);
}
