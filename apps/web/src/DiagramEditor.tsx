import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  apiGet,
  apiRequest,
  type Card,
  type DiagramDto,
  type DiagramEdge,
  type DiagramNode,
  type IconData,
  type NodeShape,
} from "./api";
import { edgeGeometry } from "./diagramGeometry";
import { DiagramExportButtons } from "./DiagramExportButtons";
import { GifDecorationCanvas } from "./GifDecorationCanvas";
import { GifPicker } from "./GifPicker";
import {
  fontFamilyFor,
  isRough,
  paletteFor,
  parseViewBox,
  STYLE_TOKENS,
  styleColor,
  wrapDiagramText,
} from "./diagramTheme";
import { IconPicker } from "./IconPicker";
import { MermaidPanel } from "./MermaidPanel";
import { MermaidRender } from "./MermaidRender";
import { useAtrium } from "./store";

interface DiagramEditorProps {
  card: Card;
}

interface DiagramGetResponse {
  diagram: DiagramDto;
  garden_id?: string;
  icon_data?: Record<string, IconData>;
}

const SHAPE_BUTTONS: Array<{ shape: NodeShape; label: string }> = [
  { shape: "box", label: "box" },
  { shape: "diamond", label: "diamond" },
  { shape: "pill", label: "pill" },
  { shape: "cylinder", label: "cylinder" },
  { shape: "document", label: "document" },
  { shape: "cloud", label: "cloud" },
];

const SHAPE_DEFAULT_LABELS: Record<NodeShape, string> = {
  box: "Box",
  diamond: "Decision",
  pill: "Start",
  cylinder: "Database",
  document: "Document",
  cloud: "Cloud",
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function uniqueLabel(base: string, labels: string[]): string {
  const used = new Set(labels);
  if (!used.has(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base} ${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base} ${Date.now()}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shapeButtonLabel(shape: NodeShape): string {
  return shape;
}

const SMALL_NODE_SIZES: Record<NodeShape, { w: number; h: number }> = {
  box: { w: 140, h: 52 },
  diamond: { w: 150, h: 84 },
  pill: { w: 128, h: 46 },
  cylinder: { w: 132, h: 68 },
  document: { w: 140, h: 64 },
  cloud: { w: 156, h: 76 },
};

const ICON_NODE_SIZE = { w: 124, h: 104 };
const GROUP_NODE_SIZE = { w: 360, h: 240 };
const LEGEND_NODE_SIZE = { w: 220, h: 132 };
const NOTE_NODE_SIZE = { w: 220, h: 108 };

function findFreePosition(
  nodes: DiagramNode[],
  startX: number,
  startY: number,
  w: number,
  h: number,
  stepX: number,
  stepY: number,
  maxCols: number,
  maxRows: number,
): { x: number; y: number } {
  for (let row = 0; row < maxRows; row += 1) {
    for (let col = 0; col < maxCols; col += 1) {
      const x = startX + col * stepX;
      const y = startY + row * stepY;
      const overlaps = nodes.some(
        (node) =>
          !(
            x + w + 20 <= node.x ||
            node.x + node.w + 20 <= x ||
            y + h + 20 <= node.y ||
            node.y + node.h + 20 <= y
          ),
      );
      if (!overlaps) return { x, y };
    }
  }
  const maxBottom = nodes.length > 0 ? Math.max(...nodes.map((node) => node.y + node.h)) : 0;
  return { x: startX, y: Math.round(maxBottom + 48) };
}

function smallNodePlacement(nodes: DiagramNode[], w: number, h: number): { x: number; y: number } {
  return findFreePosition(nodes, 40, 40, w, h, 180, 128, 3, 10);
}

function sideColumnPlacement(nodes: DiagramNode[], w: number, h: number): { x: number; y: number } {
  return findFreePosition(nodes, 40, 40, w, h, 250, 150, 2, 12);
}

function groupPlacement(nodes: DiagramNode[]): { x: number; y: number } {
  const bottom = nodes.length > 0 ? Math.max(...nodes.map((node) => node.y + node.h)) : 0;
  return { x: 40, y: Math.round(Math.max(360, bottom + 48)) };
}

function nodeKindLabel(node: DiagramNode): string {
  if (node.kind === "shape") return node.shape ?? "box";
  return node.kind;
}

function nodeAriaLabel(node: DiagramNode): string {
  const label = node.label || node.id;
  return `Node ${label}, ${nodeKindLabel(node)}${node.gifAssetId ? ", GIF decoration" : ""}`;
}

function isConnectable(node: DiagramNode): boolean {
  return node.kind === "shape" || node.kind === "icon";
}

type ConnectPort = "top" | "right" | "bottom" | "left";
const CONNECT_PORTS: ConnectPort[] = ["top", "right", "bottom", "left"];

interface DirectConnectState {
  fromId: string;
  start: { x: number; y: number };
  pointer: { x: number; y: number };
  targetId: string | null;
}

function portPoint(node: DiagramNode, port: ConnectPort): { x: number; y: number } {
  switch (port) {
    case "top":
      return { x: node.x + node.w / 2, y: node.y };
    case "bottom":
      return { x: node.x + node.w / 2, y: node.y + node.h };
    case "left":
      return { x: node.x, y: node.y + node.h / 2 };
    default:
      return { x: node.x + node.w, y: node.y + node.h / 2 };
  }
}

function nodeAtPoint(nodes: DiagramNode[], point: { x: number; y: number }, excludeId: string) {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index];
    if (!node || node.id === excludeId || !isConnectable(node)) continue;
    if (
      point.x >= node.x &&
      point.x <= node.x + node.w &&
      point.y >= node.y &&
      point.y <= node.y + node.h
    ) {
      return node;
    }
  }
  return null;
}

function pointOnNodeBoundary(
  node: DiagramNode,
  toward: { x: number; y: number },
): { x: number; y: number } {
  const cx = node.x + node.w / 2;
  const cy = node.y + node.h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const scale = Math.min(
    node.w / 2 / Math.max(Math.abs(dx), 1e-6),
    node.h / 2 / Math.max(Math.abs(dy), 1e-6),
  );
  return { x: cx + dx * scale, y: cy + dy * scale };
}

function collectDescendantIds(graph: DiagramDto["graph"], rootId: string): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (!node.parentId) continue;
    const list = childrenByParent.get(node.parentId) ?? [];
    list.push(node.id);
    childrenByParent.set(node.parentId, list);
  }
  const result: string[] = [];
  const stack = [...(childrenByParent.get(rootId) ?? [])];
  const seen = new Set<string>([rootId]);
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    for (const child of childrenByParent.get(id) ?? []) stack.push(child);
  }
  return result;
}

function groupDepth(graph: DiagramDto["graph"], node: DiagramNode): number {
  let depth = 0;
  const seen = new Set<string>([node.id]);
  let cursor = node.parentId;
  while (cursor && !seen.has(cursor)) {
    const parent = graph.nodes.find((item) => item.id === cursor);
    if (parent?.kind !== "group") break;
    depth += 1;
    seen.add(cursor);
    cursor = parent.parentId;
  }
  return depth;
}

export function DiagramEditor({ card }: DiagramEditorProps) {
  const token = useAtrium((state) => state.token);
  const syncTick = useAtrium((state) => state.syncTick);
  const selectedCardId = useAtrium((state) => state.selectedCardId);
  const cardSelected = selectedCardId === card.id;
  const [diagram, setDiagram] = useState<DiagramDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [connectMode, setConnectMode] = useState(false);
  const [connectSource, setConnectSource] = useState<string | null>(null);
  const [directConnect, setDirectConnect] = useState<DirectConnectState | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [edgeLabelDraft, setEdgeLabelDraft] = useState("");
  const [gifPickerTarget, setGifPickerTarget] = useState<{
    kind: "node" | "edge";
    id: string;
  } | null>(null);
  const gifPickerTargetRef = useRef(gifPickerTarget);
  gifPickerTargetRef.current = gifPickerTarget;
  const lastMutationErrorRef = useRef<string | null>(null);
  const [noteTextDraft, setNoteTextDraft] = useState("");
  const [legendItemsDraft, setLegendItemsDraft] = useState("");
  const [gardenId, setGardenId] = useState<string | null>(null);
  const [iconData, setIconData] = useState<Record<string, IconData>>({});
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [mermaidOpen, setMermaidOpen] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const diagramRef = useRef<DiagramDto | null>(null);
  diagramRef.current = diagram;
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const editDoneRef = useRef(false);
  const editCancelRef = useRef(false);
  const edgeEditCancelRef = useRef(false);
  const labelInputRef = useRef<HTMLInputElement | null>(null);

  // Load on mount, and refetch whenever the board syncs (live WS change, agent edit, undo).
  // biome-ignore lint/correctness/useExhaustiveDependencies: syncTick is the signal to refetch
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    apiGet<DiagramGetResponse>(token, `/api/diagrams/${encodeURIComponent(card.id)}`)
      .then((payload) => {
        if (cancelled) return;
        setDiagram(payload.diagram);
        if (payload.garden_id) setGardenId(payload.garden_id);
        if (payload.icon_data && Object.keys(payload.icon_data).length > 0) {
          setIconData((previous) => ({ ...previous, ...payload.icon_data }));
        }
        setLoadError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [token, card.id, syncTick]);

  useEffect(() => {
    return () => dragCleanupRef.current?.();
  }, []);

  // Publish the live diagram and node selection for get_context while this Diagram is active.
  const loadedDiagramId = diagram?.id ?? null;
  useEffect(() => {
    if (!loadedDiagramId) return;
    const state = useAtrium.getState();
    if (selectedNodeIds.length > 0 || cardSelected) {
      state.setDiagramSelection(loadedDiagramId, selectedNodeIds);
    } else if (state.selectedDiagramId === loadedDiagramId) {
      state.setDiagramSelection(null, []);
    }
  }, [loadedDiagramId, selectedNodeIds, cardSelected]);

  // Clear this Diagram's published selection on unmount (Board switch / card removed).
  useEffect(() => {
    return () => {
      const state = useAtrium.getState();
      if (diagramRef.current && state.selectedDiagramId === diagramRef.current.id) {
        state.setDiagramSelection(null, []);
      }
    };
  }, []);

  // Selecting another Card leaves the Diagram selection behind; drop local node selection too.
  const previousCardIdRef = useRef<string | null>(selectedCardId);
  useEffect(() => {
    const previous = previousCardIdRef.current;
    previousCardIdRef.current = selectedCardId;
    if (
      selectedCardId !== previous &&
      selectedCardId !== null &&
      selectedCardId !== card.id &&
      selectedNodeIds.length > 0
    ) {
      setSelectedNodeIds([]);
      setSelectedEdgeId(null);
      setDirectConnect(null);
    }
  }, [selectedCardId, card.id, selectedNodeIds.length]);

  useEffect(() => {
    if (!editingNodeId) return;
    labelInputRef.current?.focus();
    labelInputRef.current?.select();
  }, [editingNodeId]);

  // Drop selections that no longer exist after a refetch, and refresh the drafts.
  useEffect(() => {
    if (!diagram) return;
    setSelectedNodeIds((previous) => {
      const next = previous.filter((id) => diagram.graph.nodes.some((node) => node.id === id));
      return next.length === previous.length ? previous : next;
    });
    if (selectedEdgeId) {
      const edge = diagram.graph.edges.find((item) => item.id === selectedEdgeId);
      if (!edge) setSelectedEdgeId(null);
      else setEdgeLabelDraft(edge.label);
    }
    const picker = gifPickerTargetRef.current;
    if (picker) {
      const exists =
        picker.kind === "node"
          ? diagram.graph.nodes.some((node) => node.id === picker.id)
          : diagram.graph.edges.some((edge) => edge.id === picker.id);
      if (!exists) setGifPickerTarget(null);
    }
    if (selectedNodeIds.length === 1) {
      const node = diagram.graph.nodes.find((item) => item.id === selectedNodeIds[0]);
      if (node?.kind === "note") setNoteTextDraft(node.text ?? "");
      if (node?.kind === "legend") setLegendItemsDraft((node.items ?? []).join("\n"));
    }
  }, [diagram, selectedNodeIds, selectedEdgeId]);

  async function runMutation<T>(
    path: string,
    method: string,
    body: unknown,
  ): Promise<({ diagram: DiagramDto } & T) | null> {
    const currentToken = useAtrium.getState().token;
    if (!currentToken) return null;
    try {
      const payload = await apiRequest<{ diagram: DiagramDto } & T>(currentToken, path, {
        method,
        body,
      });
      setDiagram(payload.diagram);
      setError(null);
      lastMutationErrorRef.current = null;
      return payload;
    } catch (err) {
      lastMutationErrorRef.current = errorText(err);
      setError(errorText(err));
      try {
        const fresh = await apiGet<DiagramGetResponse>(
          currentToken,
          `/api/diagrams/${encodeURIComponent(card.id)}`,
        );
        setDiagram(fresh.diagram);
      } catch {
        // Keep the last known diagram; the error message tells the user what failed.
      }
      return null;
    }
  }

  function patchNodeLocal(id: string, patch: Partial<DiagramNode>): void {
    setDiagram((previous) =>
      previous
        ? {
            ...previous,
            graph: {
              ...previous.graph,
              nodes: previous.graph.nodes.map((node) =>
                node.id === id ? { ...node, ...patch } : node,
              ),
            },
          }
        : previous,
    );
  }

  function moveNodeLocal(id: string, x: number, y: number): void {
    patchNodeLocal(id, { x, y });
  }

  function previewGroupMove(
    origins: Map<string, { x: number; y: number }>,
    deltaX: number,
    deltaY: number,
  ): void {
    setDiagram((previous) =>
      previous
        ? {
            ...previous,
            graph: {
              ...previous.graph,
              nodes: previous.graph.nodes.map((node) => {
                const origin = origins.get(node.id);
                return origin
                  ? { ...node, x: Math.round(origin.x + deltaX), y: Math.round(origin.y + deltaY) }
                  : node;
              }),
            },
          }
        : previous,
    );
  }

  async function patchNode(id: string, patch: Record<string, unknown>): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    await runMutation(`/api/diagrams/${encodeURIComponent(current.id)}/nodes`, "PATCH", {
      nodes: [{ id, patch }],
      expected_rev: current.rev,
    });
  }

  async function patchEdge(id: string, patch: Record<string, unknown>): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    await runMutation(`/api/diagrams/${encodeURIComponent(current.id)}/edges`, "PATCH", {
      edges: [{ id, patch }],
      expected_rev: current.rev,
    });
  }

  async function patchTheme(patch: { preset?: string; typeface?: string }): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    await runMutation(`/api/diagrams/${encodeURIComponent(current.id)}/theme`, "PATCH", {
      ...patch,
      expected_rev: current.rev,
    });
  }

  async function applyMermaidSource(nextSource: string): Promise<string | null> {
    const current = diagramRef.current;
    const currentToken = useAtrium.getState().token;
    if (!current || !currentToken) return "The diagram is not loaded yet.";
    try {
      const payload = await apiRequest<{ diagram: DiagramDto; summary: string }>(
        currentToken,
        `/api/diagrams/${encodeURIComponent(current.id)}/mermaid`,
        {
          method: "POST",
          body: { source: nextSource, expected_rev: current.rev },
        },
      );
      setDiagram(payload.diagram);
      setError(null);
      return null;
    } catch (err) {
      return errorText(err);
    }
  }

  async function deleteElements(ids: string[]): Promise<void> {
    const current = diagramRef.current;
    const currentToken = useAtrium.getState().token;
    if (!current || !currentToken || ids.length === 0) return;
    let confirmationToken: string;
    try {
      // Destructive diagram deletes are two-step: confirm the exact plan and revision first.
      const plan = await apiRequest<{ confirmation_token: string }>(
        currentToken,
        `/api/diagrams/${encodeURIComponent(current.id)}/elements`,
        {
          method: "DELETE",
          body: { ids, expected_rev: current.rev, dry_run: true },
        },
      );
      confirmationToken = plan.confirmation_token;
    } catch (err) {
      lastMutationErrorRef.current = errorText(err);
      setError(errorText(err));
      return;
    }
    const payload = await runMutation(
      `/api/diagrams/${encodeURIComponent(current.id)}/elements`,
      "DELETE",
      { ids, expected_rev: current.rev, confirmation_token: confirmationToken },
    );
    if (payload) {
      setSelectedNodeIds([]);
      setSelectedEdgeId(null);
    }
  }

  async function addNodes(nodes: Array<Record<string, unknown>>): Promise<DiagramNode[]> {
    const current = diagramRef.current;
    if (!current || nodes.length === 0) return [];
    const payload = await runMutation<{ nodes: DiagramNode[] }>(
      `/api/diagrams/${encodeURIComponent(current.id)}/nodes`,
      "POST",
      { nodes, expected_rev: current.rev },
    );
    const created = payload?.nodes ?? [];
    if (created[0]) {
      setSelectedNodeIds([created[0].id]);
      setSelectedEdgeId(null);
    }
    return created;
  }

  async function addShapeNode(shape: NodeShape): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    const label = uniqueLabel(
      SHAPE_DEFAULT_LABELS[shape],
      current.graph.nodes.map((node) => node.label),
    );
    const size = SMALL_NODE_SIZES[shape];
    const position = smallNodePlacement(current.graph.nodes, size.w, size.h);
    await addNodes([
      { kind: "shape", shape, label, x: position.x, y: position.y, w: size.w, h: size.h },
    ]);
  }

  async function addGroupNode(nestedIn?: string | null): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    const label = uniqueLabel(
      "Group",
      current.graph.nodes.map((node) => node.label),
    );
    const node: Record<string, unknown> = { kind: "group", label, ...GROUP_NODE_SIZE };

    if (nestedIn) {
      const parent = current.graph.nodes.find((item) => item.id === nestedIn);
      if (parent && parent.kind === "group") {
        node.parentId = parent.id;
        node.x = parent.x + Math.max(24, parent.w - 170);
        node.y = parent.y + 40;
        node.w = 150;
        node.h = 120;
      }
    } else {
      const position = groupPlacement(current.graph.nodes);
      node.x = position.x;
      node.y = position.y;
    }
    await addNodes([node]);
  }

  async function addLegendNode(): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    const label = uniqueLabel(
      "Legend",
      current.graph.nodes.map((node) => node.label),
    );
    const position = sideColumnPlacement(
      current.graph.nodes,
      LEGEND_NODE_SIZE.w,
      LEGEND_NODE_SIZE.h,
    );
    await addNodes([
      {
        kind: "legend",
        label,
        items: ["Service", "Database"],
        ...position,
        ...LEGEND_NODE_SIZE,
      },
    ]);
  }

  async function addNoteNode(): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    const label = uniqueLabel(
      "Note",
      current.graph.nodes.map((node) => node.label),
    );
    const position = sideColumnPlacement(current.graph.nodes, NOTE_NODE_SIZE.w, NOTE_NODE_SIZE.h);
    await addNodes([
      {
        kind: "note",
        label,
        text: "Write a note…",
        ...position,
        ...NOTE_NODE_SIZE,
      },
    ]);
  }

  async function addIconFromPicker(icon: IconData): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    setIconData((previous) => ({ ...previous, [icon.name]: icon }));
    setIconPickerOpen(false);
    const label = uniqueLabel(
      icon.label || icon.name,
      current.graph.nodes.map((node) => node.label),
    );
    const position = smallNodePlacement(current.graph.nodes, ICON_NODE_SIZE.w, ICON_NODE_SIZE.h);
    await addNodes([
      {
        kind: "icon",
        icon: icon.name,
        label,
        ...position,
        ...ICON_NODE_SIZE,
      },
    ]);
  }

  async function runTidy(scopeIds?: string[]): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    await runMutation(`/api/diagrams/${encodeURIComponent(current.id)}/layout`, "POST", {
      algorithm: "dagre",
      direction: "TB",
      ...(scopeIds && scopeIds.length > 0 ? { scope: { node_ids: scopeIds } } : {}),
      expected_rev: current.rev,
    });
  }

  function clientToDiagram(clientX: number, clientY: number): { x: number; y: number } | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const result = point.matrixTransform(matrix.inverse());
    return { x: result.x, y: result.y };
  }

  async function connectNodes(from: string, to: string, selectNewEdge: boolean): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    const payload = await runMutation<{ edges?: DiagramEdge[] }>(
      `/api/diagrams/${encodeURIComponent(current.id)}/edges`,
      "POST",
      {
        edges: [{ from, to }],
        expected_rev: current.rev,
      },
    );
    const created = payload?.edges?.[0];
    if (selectNewEdge && created) {
      setSelectedNodeIds([]);
      setSelectedEdgeId(created.id);
      setEdgeLabelDraft(created.label ?? "");
    }
  }

  function handleConnectClick(nodeId: string): void {
    if (!connectSource) {
      setConnectSource(nodeId);
      return;
    }
    if (connectSource === nodeId) {
      setConnectSource(null);
      return;
    }
    const from = connectSource;
    setConnectSource(null);
    setConnectMode(false);
    void connectNodes(from, nodeId, false);
  }

  function onConnectHandlePointerDown(
    event: ReactPointerEvent<SVGGElement>,
    node: DiagramNode,
    port: ConnectPort,
  ): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (!isConnectable(node) || !diagramRef.current) return;
    const start = portPoint(node, port);
    let latestPointer = clientToDiagram(event.clientX, event.clientY) ?? start;
    let targetId: string | null = null;
    setConnectMode(false);
    setConnectSource(null);
    setSelectedNodeIds([node.id]);
    setSelectedEdgeId(null);
    setEditingNodeId(null);
    setError(null);
    setDirectConnect({ fromId: node.id, start, pointer: latestPointer, targetId: null });

    function cleanup(): void {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    }
    function onMove(moveEvent: PointerEvent): void {
      const point = clientToDiagram(moveEvent.clientX, moveEvent.clientY);
      if (!point) return;
      latestPointer = point;
      const nodesNow = diagramRef.current?.graph.nodes ?? [];
      targetId = nodeAtPoint(nodesNow, point, node.id)?.id ?? null;
      setDirectConnect({ fromId: node.id, start, pointer: point, targetId });
    }
    function onUp(upEvent: PointerEvent): void {
      cleanup();
      if (upEvent.type === "pointercancel") {
        setDirectConnect(null);
        return;
      }
      const point = clientToDiagram(upEvent.clientX, upEvent.clientY) ?? latestPointer;
      const nodesNow = diagramRef.current?.graph.nodes ?? [];
      const target = nodeAtPoint(nodesNow, point, node.id);
      setDirectConnect(null);
      if (target) void connectNodes(node.id, target.id, true);
    }

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function beginNodeEdit(node: DiagramNode): void {
    editDoneRef.current = false;
    editCancelRef.current = false;
    setLabelDraft(node.label);
    setEditingNodeId(node.id);
    setSelectedNodeIds([node.id]);
    setSelectedEdgeId(null);
  }

  function commitNodeEdit(node: DiagramNode): void {
    if (editDoneRef.current) return;
    editDoneRef.current = true;
    if (editCancelRef.current) {
      editCancelRef.current = false;
      return;
    }
    const label = labelDraft;
    setEditingNodeId(null);
    if (label !== node.label) void patchNode(node.id, { label });
  }

  function cancelNodeEdit(): void {
    editCancelRef.current = true;
    editDoneRef.current = true;
    setEditingNodeId(null);
  }

  function onNodePointerDown(event: ReactPointerEvent<SVGGElement>, node: DiagramNode): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (connectMode) {
      event.preventDefault();
      if (!isConnectable(node)) {
        setError("Only shapes and icons can be connected.");
        return;
      }
      handleConnectClick(node.id);
      return;
    }
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      event.preventDefault();
      setSelectedNodeIds((previous) =>
        previous.includes(node.id)
          ? previous.filter((id) => id !== node.id)
          : [...previous, node.id],
      );
      setSelectedEdgeId(null);
      setEditingNodeId(null);
      setError(null);
      return;
    }
    setSelectedNodeIds([node.id]);
    setSelectedEdgeId(null);
    setEditingNodeId(null);
    setError(null);
    const start = clientToDiagram(event.clientX, event.clientY);
    if (!start) return;
    const origin = { x: node.x, y: node.y };
    const graphNow = diagramRef.current?.graph;
    const origins = new Map<string, { x: number; y: number }>();
    if (node.kind === "group" && graphNow) {
      origins.set(node.id, { x: node.x, y: node.y });
      const descendantIds = new Set(collectDescendantIds(graphNow, node.id));
      for (const item of graphNow.nodes) {
        if (descendantIds.has(item.id)) origins.set(item.id, { x: item.x, y: item.y });
      }
    }
    let latest = { x: origin.x, y: origin.y };
    let moved = false;
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      dragCleanupRef.current = null;
    };
    const onMove = (moveEvent: PointerEvent) => {
      const point = clientToDiagram(moveEvent.clientX, moveEvent.clientY);
      if (!point) return;
      const rawDx = point.x - start.x;
      const rawDy = point.y - start.y;
      if (!moved && Math.abs(rawDx) + Math.abs(rawDy) < 2) return;
      moved = true;
      latest = { x: Math.round(origin.x + rawDx), y: Math.round(origin.y + rawDy) };
      if (node.kind === "group") {
        previewGroupMove(origins, latest.x - origin.x, latest.y - origin.y);
      } else {
        moveNodeLocal(node.id, latest.x, latest.y);
      }
    };
    const onUp = () => {
      cleanup();
      if (!moved) return;
      void patchNode(node.id, { x: latest.x, y: latest.y });
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function onResizePointerDown(event: ReactPointerEvent<SVGGElement>, node: DiagramNode): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setSelectedNodeIds([node.id]);
    setSelectedEdgeId(null);
    const start = clientToDiagram(event.clientX, event.clientY);
    if (!start) return;
    const origin = { w: node.w, h: node.h };
    let latest = { ...origin };
    let moved = false;
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      dragCleanupRef.current = null;
    };
    const onMove = (moveEvent: PointerEvent) => {
      const point = clientToDiagram(moveEvent.clientX, moveEvent.clientY);
      if (!point) return;
      const dx = point.x - start.x;
      const dy = point.y - start.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 2) return;
      moved = true;
      latest = {
        w: clamp(Math.round(origin.w + dx), 60, 2000),
        h: clamp(Math.round(origin.h + dy), 36, 2000),
      };
      patchNodeLocal(node.id, { w: latest.w, h: latest.h });
    };
    const onUp = () => {
      cleanup();
      if (!moved) return;
      void patchNode(node.id, { w: latest.w, h: latest.h });
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function onNodeDoubleClick(event: React.MouseEvent<SVGGElement>, node: DiagramNode): void {
    event.stopPropagation();
    if (connectMode) return;
    beginNodeEdit(node);
  }

  function onNodeKeyDown(event: React.KeyboardEvent<SVGGElement>, node: DiagramNode): void {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (connectMode) {
      if (isConnectable(node)) handleConnectClick(node.id);
      return;
    }
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      setSelectedNodeIds((previous) =>
        previous.includes(node.id)
          ? previous.filter((id) => id !== node.id)
          : [...previous, node.id],
      );
    } else {
      setSelectedNodeIds([node.id]);
    }
    setSelectedEdgeId(null);
  }

  function onEdgePointerDown(event: ReactPointerEvent<SVGGElement>, edge: DiagramEdge): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (connectMode) return;
    setSelectedEdgeId(edge.id);
    setSelectedNodeIds([]);
    setEdgeLabelDraft(edge.label);
  }

  function onSvgPointerDown(event: ReactPointerEvent<SVGSVGElement>): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    setSelectedNodeIds([]);
    setSelectedEdgeId(null);
    setConnectSource(null);
  }

  const deleteSelectedRef = useRef<() => Promise<void>>(async () => {});
  deleteSelectedRef.current = async () => {
    if (selectedNodeIds.length > 0) await deleteElements(selectedNodeIds);
    else if (selectedEdgeId) await deleteElements([selectedEdgeId]);
  };

  // Capture Delete/Escape before the board's card handlers when a diagram element is selected.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        if (selectedNodeIds.length === 0 && !selectedEdgeId) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void deleteSelectedRef.current();
        return;
      }
      if (event.key === "Escape" && gifPickerTargetRef.current) return;
      if (event.key === "Escape" && (connectMode || selectedNodeIds.length > 0 || selectedEdgeId)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setConnectMode(false);
        setConnectSource(null);
        setSelectedNodeIds([]);
        setSelectedEdgeId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [selectedNodeIds, selectedEdgeId, connectMode]);

  const graph = diagram?.graph;
  const nodeById = useMemo(() => {
    const map = new Map<string, DiagramNode>();
    for (const node of graph?.nodes ?? []) map.set(node.id, node);
    return map;
  }, [graph]);
  const selectedEdge = graph?.edges.find((edge) => edge.id === selectedEdgeId) ?? null;
  const selectedNodeId = selectedNodeIds.length === 1 ? selectedNodeIds[0] : null;
  const selectedNode = selectedNodeId ? (nodeById.get(selectedNodeId) ?? null) : null;
  const selectedNodeSet = new Set(selectedNodeIds);

  if (!diagram || !graph) {
    return (
      <div className="diagramLoading" role="status">
        {loadError ? `Couldn't load the diagram: ${loadError}` : "Loading diagram…"}
      </div>
    );
  }

  if (diagram.read_only) {
    return (
      <div
        className="diagramEditor diagramReadOnly"
        data-diagram-type={diagram.diagram_type}
        data-read-only="true"
      >
        <div className="diagramToolbar" role="toolbar" aria-label="Diagram tools">
          <span className="diagramReadOnlyBadge">{diagram.diagram_type} · read-only</span>
          <button
            type="button"
            className="diagramTool"
            aria-label="Mermaid"
            aria-pressed={mermaidOpen}
            onClick={() => setMermaidOpen((open) => !open)}
          >
            &lt;&gt;
          </button>
          <DiagramExportButtons token={token} diagramId={diagram.id} />
        </div>
        {mermaidOpen ? (
          <MermaidPanel source={diagram.mermaid} readOnly onClose={() => setMermaidOpen(false)} />
        ) : (
          <MermaidRender
            source={diagram.mermaid}
            diagramId={diagram.id}
            diagramType={diagram.diagram_type}
          />
        )}
      </div>
    );
  }

  const theme = diagram.theme ?? {};
  const palette = paletteFor(theme);
  const typefaceFont = fontFamilyFor(theme);
  const rough = isRough(theme);
  const canNest = selectedNode?.kind === "group";

  let viewWidth = 640;
  let viewHeight = 400;
  for (const node of graph.nodes) {
    viewWidth = Math.max(viewWidth, node.x + node.w + 40);
    viewHeight = Math.max(viewHeight, node.y + node.h + 40);
  }
  const markerPrefix = `diagram-arrow-${diagram.id.replace(/[^A-Za-z0-9_-]/g, "")}`;
  const roughFilter = rough ? `url(#${markerPrefix}-rough)` : undefined;
  const connectHint = connectSource
    ? "Connect: pick the target node"
    : "Connect: pick the source node";

  function commitEdgeLabel(): void {
    if (!selectedEdge) return;
    if (edgeEditCancelRef.current) {
      edgeEditCancelRef.current = false;
      setEdgeLabelDraft(selectedEdge.label);
      return;
    }
    if (edgeLabelDraft === selectedEdge.label) return;
    void patchEdge(selectedEdge.id, { label: edgeLabelDraft });
  }

  function commitLegendItems(node: DiagramNode): void {
    const items = legendItemsDraft
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (JSON.stringify(items) === JSON.stringify(node.items ?? [])) return;
    void patchNode(node.id, { items });
  }

  function commitNoteText(node: DiagramNode): void {
    if (noteTextDraft === (node.text ?? "")) return;
    void patchNode(node.id, { text: noteTextDraft });
  }

  function renderIconContent(
    node: DiagramNode,
    textColor: string,
    stroke: string,
    strokeWidth: number,
  ) {
    const cx = node.x + node.w / 2;
    const size = Math.max(24, Math.min(56, node.w - 24, node.h - 44));
    const tileX = cx - size / 2;
    const tileY = node.y + 10;
    const data = node.icon ? iconData[node.icon] : undefined;
    const label = node.label || node.id;
    const labelY = Math.min(node.y + node.h - 8, tileY + size + 16);
    let glyph: ReactNode;
    if (data) {
      const vb = parseViewBox(data.viewBox);
      const inner = size - 16;
      const scale = Math.min(inner / vb.w, inner / vb.h);
      const tx = tileX + 8 + (inner - vb.w * scale) / 2 - vb.x * scale;
      const ty = tileY + 8 + (inner - vb.h * scale) / 2 - vb.y * scale;
      glyph = (
        <g
          transform={`translate(${tx} ${ty}) scale(${scale})`}
          pointerEvents="none"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: catalog and sanitized custom icon markup
          dangerouslySetInnerHTML={{ __html: data.body }}
        />
      );
    } else {
      glyph = (
        <text
          x={cx}
          y={tileY + size / 2}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={20}
          fontWeight={700}
          fill={textColor}
          pointerEvents="none"
        >
          ?
        </text>
      );
    }
    return (
      <>
        <rect
          className="diagramIconTile"
          x={tileX}
          y={tileY}
          width={size}
          height={size}
          rx={12}
          fill={node.gifAssetId ? "none" : palette.iconTile}
          pointerEvents={node.gifAssetId ? "all" : undefined}
          stroke={stroke}
          strokeWidth={strokeWidth}
          filter={roughFilter}
        />
        {glyph}
        <text
          className="diagramIconLabel"
          x={cx}
          y={labelY}
          textAnchor="middle"
          fontSize={11.5}
          fontWeight={650}
          fill={textColor}
          pointerEvents="none"
        >
          {label}
        </text>
      </>
    );
  }

  function renderLegendContent(node: DiagramNode, textColor: string) {
    const title = node.label || node.id;
    const items = node.items && node.items.length > 0 ? node.items : (node.text ?? "").split("\n");
    const maxRows = Math.max(1, Math.floor((node.h - 46) / 18));
    return (
      <>
        <text
          x={node.x + 12}
          y={node.y + 21}
          fontSize={12}
          fontWeight={700}
          fill={textColor}
          pointerEvents="none"
        >
          {title}
        </text>
        {items.slice(0, maxRows).map((item, index) => {
          const rowY = node.y + 42 + index * 18;
          const swatch = STYLE_TOKENS[index % STYLE_TOKENS.length] ?? "slate";
          const swatchColor = styleColor(swatch) ?? "#94a3b8";
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: legend rows may repeat labels
            <g key={`${index}-${item}`} pointerEvents="none">
              <rect x={node.x + 12} y={rowY - 8} width={9} height={9} rx={2} fill={swatchColor} />
              <text x={node.x + 27} y={rowY} fontSize={11} fill={textColor}>
                {item}
              </text>
            </g>
          );
        })}
      </>
    );
  }

  function renderNoteContent(node: DiagramNode, textColor: string) {
    const title = node.label;
    const body = node.text ?? "";
    const lineHeight = 15;
    const titleOffset = title ? 22 : 0;
    const maxLines = Math.max(1, Math.floor((node.h - 24 - titleOffset) / lineHeight));
    const maxChars = Math.max(10, Math.floor((node.w - 24) / 6.1));
    const lines = wrapDiagramText(body, maxChars, maxLines);
    return (
      <>
        <path
          className="diagramNoteFold"
          d={`M ${node.x + node.w - 14} ${node.y} L ${node.x + node.w} ${node.y + 14} L ${node.x + node.w} ${node.y} Z`}
          fill={palette.noteStroke}
          opacity={0.7}
          pointerEvents="none"
        />
        {title ? (
          <text
            x={node.x + 12}
            y={node.y + 20}
            fontSize={11.5}
            fontWeight={700}
            fill={textColor}
            pointerEvents="none"
          >
            {title}
          </text>
        ) : null}
        {lines.map((line, index) => (
          <text
            // biome-ignore lint/suspicious/noArrayIndexKey: wrapped text lines may repeat
            key={`${index}-${line}`}
            x={node.x + 12}
            y={node.y + 20 + titleOffset + index * lineHeight}
            fontSize={10.5}
            fill={textColor}
            pointerEvents="none"
          >
            {line}
          </text>
        ))}
      </>
    );
  }

  function renderNode(node: DiagramNode) {
    const selected = selectedNodeSet.has(node.id);
    const source = connectSource === node.id;
    const connectTarget = directConnect?.targetId === node.id;
    const label = node.label || node.id;
    const nodeFill = styleColor(node.style?.fill);
    const nodeStroke = styleColor(node.style?.stroke);
    const nodeText = styleColor(node.style?.text) ?? styleColor(node.style?.color);
    let fill = palette.nodeFill;
    let strokeBase = palette.nodeStroke;
    let textColor = nodeText ?? palette.text;
    if (node.kind === "group") {
      fill = nodeFill ?? palette.groupFill;
      strokeBase = nodeStroke ?? palette.groupStroke;
      textColor = nodeText ?? palette.groupText;
    } else if (node.kind === "legend") {
      fill = nodeFill ?? palette.legendFill;
      strokeBase = nodeStroke ?? palette.legendStroke;
      textColor = nodeText ?? palette.legendText;
    } else if (node.kind === "note") {
      fill = nodeFill ?? palette.noteFill;
      strokeBase = nodeStroke ?? palette.noteStroke;
      textColor = nodeText ?? palette.noteText;
    } else if (node.kind === "icon") {
      fill = nodeFill ?? palette.nodeFill;
      strokeBase = nodeStroke ?? palette.nodeStroke;
      textColor = nodeText ?? (nodeFill ? "#0b1220" : palette.text);
    } else {
      fill = nodeFill ?? palette.nodeFill;
      strokeBase = nodeStroke ?? palette.nodeStroke;
      textColor = nodeText ?? (nodeFill ? "#0b1220" : palette.text);
    }
    const stroke = connectTarget || source ? "#f0c56b" : selected ? "#8ce99a" : strokeBase;
    const strokeWidth = selected || source || connectTarget ? 2.5 : 1.5;
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    const isShape = node.kind === "shape";
    const shape = node.shape ?? "box";
    const editY =
      node.kind === "group" ? node.y + 6 : node.kind === "icon" ? node.y + node.h - 32 : cy - 14;
    const editX = node.x + 6;
    const editWidth = Math.max(60, node.w - 12);

    return (
      // biome-ignore lint/a11y/useSemanticElements: SVG node groups use the graphics button role
      <g
        key={node.id}
        role="button"
        tabIndex={0}
        aria-label={nodeAriaLabel(node)}
        aria-pressed={source ? true : undefined}
        data-node-id={node.id}
        data-node-kind={node.kind}
        data-node-shape={isShape ? shape : undefined}
        data-node-icon={node.kind === "icon" ? node.icon : undefined}
        data-gif-decoration={node.gifAssetId ? (node.gifPlacement ?? "tile") : undefined}
        className={`diagramNode diagramNode-${node.kind}${selected ? " selected" : ""}${connectTarget ? " connectTarget" : ""}`}
        onPointerDown={(event) => onNodePointerDown(event, node)}
        onDoubleClick={(event) => onNodeDoubleClick(event, node)}
        onKeyDown={(event) => onNodeKeyDown(event, node)}
      >
        {node.kind === "group" ? (
          <>
            <rect
              className="diagramNodeShape diagramGroupShape"
              x={node.x}
              y={node.y}
              width={node.w}
              height={node.h}
              rx={14}
              fill={node.gifAssetId ? "none" : fill}
              pointerEvents={node.gifAssetId ? "all" : undefined}
              stroke={stroke}
              strokeWidth={strokeWidth}
              strokeDasharray="7 5"
              filter={roughFilter}
            />
            <text
              className="diagramGroupLabel"
              x={node.x + 12}
              y={node.y + 21}
              fontSize={12}
              fontWeight={700}
              fill={textColor}
              pointerEvents="none"
            >
              {label}
            </text>
          </>
        ) : node.kind === "legend" ? (
          <>
            <rect
              className="diagramNodeShape diagramLegendShape"
              x={node.x}
              y={node.y}
              width={node.w}
              height={node.h}
              rx={8}
              fill={node.gifAssetId ? "none" : fill}
              pointerEvents={node.gifAssetId ? "all" : undefined}
              stroke={stroke}
              strokeWidth={strokeWidth}
              filter={roughFilter}
            />
            {renderLegendContent(node, textColor)}
          </>
        ) : node.kind === "note" ? (
          <>
            <rect
              className="diagramNodeShape diagramNoteShape"
              x={node.x}
              y={node.y}
              width={node.w}
              height={node.h}
              rx={6}
              fill={node.gifAssetId ? "none" : fill}
              pointerEvents={node.gifAssetId ? "all" : undefined}
              stroke={stroke}
              strokeWidth={strokeWidth}
              filter={roughFilter}
            />
            {renderNoteContent(node, textColor)}
          </>
        ) : node.kind === "icon" ? (
          renderIconContent(node, textColor, stroke, strokeWidth)
        ) : (
          (() => {
            switch (shape) {
              case "diamond": {
                const d = `M ${cx} ${node.y} L ${node.x + node.w} ${cy} L ${cx} ${node.y + node.h} L ${node.x} ${cy} Z`;
                return (
                  <path
                    className="diagramNodeShape"
                    d={d}
                    fill={node.gifAssetId ? "none" : fill}
                    pointerEvents={node.gifAssetId ? "all" : undefined}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    filter={roughFilter}
                  />
                );
              }
              case "cylinder": {
                const ry = Math.min(14, node.h * 0.22);
                const body = `M ${node.x} ${node.y + ry} L ${node.x} ${node.y + node.h - ry} A ${node.w / 2} ${ry} 0 0 0 ${node.x + node.w} ${node.y + node.h - ry} L ${node.x + node.w} ${node.y + ry} Z`;
                return (
                  <>
                    <path
                      className="diagramNodeShape"
                      d={body}
                      fill={node.gifAssetId ? "none" : fill}
                      pointerEvents={node.gifAssetId ? "all" : undefined}
                      stroke={stroke}
                      strokeWidth={strokeWidth}
                      filter={roughFilter}
                    />
                    <ellipse
                      className="diagramNodeShape"
                      cx={cx}
                      cy={node.y + ry}
                      rx={node.w / 2}
                      ry={ry}
                      fill={node.gifAssetId ? "none" : fill}
                      pointerEvents={node.gifAssetId ? "all" : undefined}
                      stroke={stroke}
                      strokeWidth={strokeWidth}
                      filter={roughFilter}
                    />
                  </>
                );
              }
              case "document": {
                const wave = Math.min(14, node.h * 0.22);
                const bottom = node.y + node.h;
                const d = `M ${node.x} ${node.y} L ${node.x + node.w} ${node.y} L ${node.x + node.w} ${bottom - wave} C ${node.x + node.w * 0.76} ${bottom - wave * 1.9}, ${node.x + node.w * 0.58} ${bottom + wave * 0.25}, ${node.x + node.w * 0.4} ${bottom - wave * 0.5} C ${node.x + node.w * 0.24} ${bottom - wave * 1.1}, ${node.x + node.w * 0.12} ${bottom - wave * 0.2}, ${node.x} ${bottom - wave * 0.7} Z`;
                return (
                  <path
                    className="diagramNodeShape"
                    d={d}
                    fill={node.gifAssetId ? "none" : fill}
                    pointerEvents={node.gifAssetId ? "all" : undefined}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    filter={roughFilter}
                  />
                );
              }
              case "cloud": {
                const d = `M ${node.x + node.w * 0.22} ${node.y + node.h * 0.84} C ${node.x + node.w * 0.06} ${node.y + node.h * 0.84}, ${node.x + node.w * 0.01} ${node.y + node.h * 0.62}, ${node.x + node.w * 0.13} ${node.y + node.h * 0.48} C ${node.x + node.w * 0.11} ${node.y + node.h * 0.27}, ${node.x + node.w * 0.32} ${node.y + node.h * 0.14}, ${node.x + node.w * 0.46} ${node.y + node.h * 0.27} C ${node.x + node.w * 0.57} ${node.y + node.h * 0.06}, ${node.x + node.w * 0.86} ${node.y + node.h * 0.12}, ${node.x + node.w * 0.86} ${node.y + node.h * 0.4} C ${node.x + node.w * 1.01} ${node.y + node.h * 0.5}, ${node.x + node.w * 0.98} ${node.y + node.h * 0.84}, ${node.x + node.w * 0.78} ${node.y + node.h * 0.84} Z`;
                return (
                  <path
                    className="diagramNodeShape"
                    d={d}
                    fill={node.gifAssetId ? "none" : fill}
                    pointerEvents={node.gifAssetId ? "all" : undefined}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    filter={roughFilter}
                  />
                );
              }
              default:
                return (
                  <rect
                    className="diagramNodeShape"
                    x={node.x}
                    y={node.y}
                    width={node.w}
                    height={node.h}
                    rx={shape === "pill" ? Math.min(node.h / 2, node.w / 2) : 8}
                    fill={node.gifAssetId ? "none" : fill}
                    pointerEvents={node.gifAssetId ? "all" : undefined}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    filter={roughFilter}
                  />
                );
            }
          })()
        )}
        {editingNodeId === node.id ? (
          <foreignObject x={editX} y={editY} width={editWidth} height={28}>
            <input
              ref={labelInputRef}
              className="diagramLabelInput"
              aria-label="Edit node label"
              value={labelDraft}
              onChange={(event) => setLabelDraft(event.target.value)}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onBlur={() => commitNodeEdit(node)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitNodeEdit(node);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  cancelNodeEdit();
                }
              }}
            />
          </foreignObject>
        ) : node.kind === "shape" ? (
          <text
            x={cx}
            y={cy + (shape === "cylinder" ? 5 : shape === "document" ? 2 : 0)}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={15}
            fill={textColor}
            stroke={node.gifAssetId ? "#0e0e12" : undefined}
            strokeWidth={node.gifAssetId ? 3 : undefined}
            paintOrder={node.gifAssetId ? "stroke" : undefined}
            strokeLinejoin={node.gifAssetId ? "round" : undefined}
            pointerEvents="none"
          >
            {label}
          </text>
        ) : null}
        {isConnectable(node) && !editingNodeId ? (
          <g className="diagramConnectHandles">
            {CONNECT_PORTS.map((port) => {
              const point = portPoint(node, port);
              return (
                // biome-ignore lint/a11y/useSemanticElements: SVG connection handles use the graphics button role
                <g
                  key={port}
                  role="button"
                  aria-label={`Connect from ${label} (${port})`}
                  data-connect-port={port}
                  data-connect-from={node.id}
                  className="diagramConnectHandle"
                  onPointerDown={(event) => onConnectHandlePointerDown(event, node, port)}
                  onDoubleClick={(event) => event.stopPropagation()}
                >
                  <circle cx={point.x} cy={point.y} r={11} fill="transparent" />
                  <circle
                    cx={point.x}
                    cy={point.y}
                    r={5.5}
                    fill="#8ce99a"
                    stroke="#0e0e12"
                    strokeWidth={1.5}
                  />
                </g>
              );
            })}
          </g>
        ) : null}
        {selected && selectedNodeIds.length === 1 && !connectMode ? (
          // biome-ignore lint/a11y/useSemanticElements: the SVG resize handle uses the graphics button role
          <g
            role="button"
            aria-label={`Resize node ${label}`}
            data-resize-handle
            className="diagramResizeHandle"
            onPointerDown={(event) => onResizePointerDown(event, node)}
          >
            <rect
              x={node.x + node.w - 7}
              y={node.y + node.h - 7}
              width={14}
              height={14}
              rx={3}
              fill="#8ce99a"
              stroke="#0e0e12"
              strokeWidth={1.5}
            />
          </g>
        ) : null}
      </g>
    );
  }

  const groups = graph.nodes
    .map((node, index) => ({ node, index }))
    .filter((entry) => entry.node.kind === "group")
    .sort(
      (left, right) =>
        groupDepth(graph, left.node) - groupDepth(graph, right.node) || left.index - right.index,
    )
    .map((entry) => entry.node);
  const otherNodes = graph.nodes.filter((node) => node.kind !== "group");

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the editor contains the card drag so only the card chrome drags it
    <div
      className={`diagramEditor${connectMode ? " connecting" : ""}${directConnect ? " drawing-connect" : ""}`}
      data-theme-preset={theme.preset ?? "default"}
      data-theme-typeface={theme.typeface ?? "clean"}
      data-rough={rough ? "true" : undefined}
      style={{ fontFamily: typefaceFont }}
      onPointerDown={(event) => {
        event.stopPropagation();
        const state = useAtrium.getState();
        if (state.selectedCardId === card.id) state.selectCard(null);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="diagramToolbar" role="toolbar" aria-label="Diagram tools">
        {SHAPE_BUTTONS.map(({ shape }) => (
          <button
            key={shape}
            type="button"
            className="diagramTool"
            aria-label={`Add ${shapeButtonLabel(shape)}`}
            onClick={() => void addShapeNode(shape)}
          >
            + {shapeButtonLabel(shape)}
          </button>
        ))}
        <button
          type="button"
          className="diagramTool"
          aria-label="Add icon"
          aria-expanded={iconPickerOpen}
          onClick={() => setIconPickerOpen((open) => !open)}
        >
          + icon
        </button>
        <button
          type="button"
          className="diagramTool"
          aria-label="Add group"
          onClick={() => void addGroupNode()}
        >
          + group
        </button>
        <button
          type="button"
          className="diagramTool"
          aria-label="Add nested group"
          disabled={!canNest}
          title={canNest ? "Add a group inside the selected group" : "Select a group first"}
          onClick={() => {
            if (selectedNode?.kind === "group") void addGroupNode(selectedNode.id);
          }}
        >
          + nested group
        </button>
        <button
          type="button"
          className="diagramTool"
          aria-label="Add legend"
          onClick={() => void addLegendNode()}
        >
          + legend
        </button>
        <button
          type="button"
          className="diagramTool"
          aria-label="Add note"
          onClick={() => void addNoteNode()}
        >
          + note
        </button>
        <button
          type="button"
          className="diagramTool"
          aria-label="Connect"
          title="Connect: drag a round handle onto another node, or click source then target"
          aria-pressed={connectMode}
          onClick={() => {
            setConnectMode((open) => !open);
            setConnectSource(null);
          }}
        >
          Connect
        </button>
        <button
          type="button"
          className="diagramTool"
          aria-label="Tidy"
          onClick={() => void runTidy()}
        >
          Tidy
        </button>
        <button
          type="button"
          className="diagramTool"
          aria-label="Tidy selection"
          title={
            selectedNodeIds.length > 0
              ? `Lay out the ${selectedNodeIds.length} selected node${selectedNodeIds.length === 1 ? "" : "s"}`
              : "Select nodes first (Shift or Cmd-click to select several)"
          }
          disabled={selectedNodeIds.length === 0}
          onClick={() => void runTidy(selectedNodeIds)}
        >
          Tidy selection
        </button>
        <button
          type="button"
          className="diagramTool"
          aria-label="Mermaid"
          aria-pressed={mermaidOpen}
          onClick={() => setMermaidOpen((open) => !open)}
        >
          &lt;&gt;
        </button>
        <DiagramExportButtons token={token} diagramId={diagram.id} />
        <label className="diagramThemeField">
          <span>Theme</span>
          <select
            aria-label="Color preset"
            value={theme.preset ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              if (value) void patchTheme({ preset: value });
            }}
          >
            <option value="">Default</option>
            <option value="pastel">Pastel</option>
            <option value="bold">Bold</option>
            <option value="outline">Outline</option>
          </select>
        </label>
        <label className="diagramThemeField">
          <span>Typeface</span>
          <select
            aria-label="Typeface"
            value={theme.typeface ?? "clean"}
            onChange={(event) => void patchTheme({ typeface: event.target.value })}
          >
            <option value="clean">Clean</option>
            <option value="rough">Rough</option>
            <option value="mono">Mono</option>
          </select>
        </label>
        {selectedNodeIds.length > 0 ? (
          <button
            type="button"
            className="diagramTool diagramDanger"
            aria-label={selectedNodeIds.length === 1 ? "Delete node" : "Delete selected nodes"}
            onClick={() => void deleteElements(selectedNodeIds)}
          >
            {selectedNodeIds.length === 1
              ? "Delete node"
              : `Delete ${selectedNodeIds.length} nodes`}
          </button>
        ) : null}
      </div>

      {iconPickerOpen && token && gardenId ? (
        <IconPicker
          token={token}
          gardenId={gardenId}
          onPick={(icon) => void addIconFromPicker(icon)}
          onClose={() => setIconPickerOpen(false)}
        />
      ) : null}

      {connectMode || directConnect ? (
        <div className="diagramHint" role="status">
          {directConnect
            ? directConnect.targetId
              ? "Release to connect to this node"
              : "Drag to another shape or icon to connect"
            : connectHint}
        </div>
      ) : null}
      {error ? (
        <div className="diagramError" role="alert">
          {error}
        </div>
      ) : null}

      {mermaidOpen ? (
        <MermaidPanel
          source={diagram.mermaid}
          readOnly={false}
          onApply={applyMermaidSource}
          onClose={() => setMermaidOpen(false)}
        />
      ) : (
        <div
          className="diagramCanvas"
          style={palette.canvas === "transparent" ? undefined : { background: palette.canvas }}
        >
          <GifDecorationCanvas
            layer="node"
            graph={graph}
            viewWidth={viewWidth}
            viewHeight={viewHeight}
            token={token}
          />
          <svg
            ref={svgRef}
            className="diagramSvg"
            viewBox={`0 0 ${viewWidth} ${viewHeight}`}
            preserveAspectRatio="xMidYMid meet"
            aria-label={`${diagram.diagram_type} diagram`}
            onPointerDown={onSvgPointerDown}
          >
            <defs>
              <marker
                id={`${markerPrefix}-end`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill={palette.edge} />
              </marker>
              <marker
                id={`${markerPrefix}-start`}
                viewBox="0 0 10 10"
                refX="1"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 10 0 L 0 5 L 10 10 z" fill={palette.edge} />
              </marker>
              {rough ? (
                <filter id={`${markerPrefix}-rough`} x="-5%" y="-5%" width="110%" height="110%">
                  <feTurbulence
                    type="fractalNoise"
                    baseFrequency="0.018"
                    numOctaves="2"
                    seed="7"
                    result="noise"
                  />
                  <feDisplacementMap
                    in="SourceGraphic"
                    in2="noise"
                    scale="3"
                    xChannelSelector="R"
                    yChannelSelector="G"
                  />
                </filter>
              ) : null}
            </defs>

            {groups.map((node) => renderNode(node))}

            {graph.edges.map((edge) => {
              const from = nodeById.get(edge.from);
              const to = nodeById.get(edge.to);
              if (!from || !to) return null;
              const geometry = edgeGeometry(edge, from, to);
              const selected = selectedEdgeId === edge.id;
              const markerEnd =
                edge.arrow === "forward" || edge.arrow === "both"
                  ? `url(#${markerPrefix}-end)`
                  : undefined;
              const markerStart =
                edge.arrow === "back" || edge.arrow === "both"
                  ? `url(#${markerPrefix}-start)`
                  : undefined;
              const fromLabel = from.label || from.id;
              const toLabel = to.label || to.id;
              const labelLength = edge.label.length;
              const edgeColor =
                styleColor(edge.override?.color) ??
                styleColor(edge.override?.stroke) ??
                palette.edge;
              const edgeWidth =
                typeof edge.override?.width === "number" && Number.isFinite(edge.override.width)
                  ? Math.max(1, edge.override.width)
                  : selected
                    ? 2.6
                    : 2;
              return (
                // biome-ignore lint/a11y/useSemanticElements: SVG edge groups use the graphics button role
                <g
                  key={edge.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Edge ${fromLabel} to ${toLabel}${edge.label ? `: ${edge.label}` : ""}${edge.gifAssetId ? ", GIF decoration" : ""}`}
                  data-edge-id={edge.id}
                  data-edge-routing={edge.routing}
                  data-edge-style={edge.style}
                  data-edge-arrow={edge.arrow}
                  data-gif-decoration={
                    edge.gifAssetId ? (edge.gifPlacement ?? "midpoint") : undefined
                  }
                  data-edge-color={
                    typeof edge.override?.color === "string" ? edge.override.color : undefined
                  }
                  className={`diagramEdge${selected ? " selected" : ""}`}
                  onPointerDown={(event) => onEdgePointerDown(event, edge)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    event.stopPropagation();
                    setSelectedEdgeId(edge.id);
                    setSelectedNodeIds([]);
                    setEdgeLabelDraft(edge.label);
                  }}
                >
                  <path
                    className="diagramEdgeHit"
                    d={geometry.path}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={16}
                    pointerEvents="stroke"
                  />
                  <path
                    className="diagramEdgeLine"
                    d={geometry.path}
                    fill="none"
                    stroke={selected ? "#8ce99a" : edgeColor}
                    strokeWidth={edgeWidth}
                    strokeDasharray={edge.style === "dashed" ? "7 6" : undefined}
                    markerEnd={markerEnd}
                    markerStart={markerStart}
                    filter={roughFilter}
                    pointerEvents="none"
                  />
                  {edge.label ? (
                    <g pointerEvents="none">
                      <rect
                        x={geometry.label.x - (labelLength * 3.4 + 7)}
                        y={geometry.label.y - 12}
                        width={labelLength * 6.8 + 14}
                        height={17}
                        rx={4}
                        fill={palette.edgeLabelBg}
                        opacity={0.92}
                      />
                      <text
                        className="diagramEdgeLabel"
                        x={geometry.label.x}
                        y={geometry.label.y}
                        textAnchor="middle"
                        fontSize={11}
                        fill={palette.edgeLabelText}
                      >
                        {edge.label}
                      </text>
                    </g>
                  ) : null}
                </g>
              );
            })}

            {otherNodes.map((node) => renderNode(node))}

            {directConnect ? (
              <g className="diagramConnectPreview" data-connect-preview="true" pointerEvents="none">
                {(() => {
                  const target = directConnect.targetId
                    ? nodeById.get(directConnect.targetId)
                    : null;
                  const end = target
                    ? pointOnNodeBoundary(target, directConnect.start)
                    : directConnect.pointer;
                  return (
                    <>
                      <path
                        d={`M ${directConnect.start.x} ${directConnect.start.y} L ${end.x} ${end.y}`}
                        fill="none"
                        stroke={target ? "#8ce99a" : "#f0c56b"}
                        strokeWidth={2.2}
                        strokeDasharray={target ? undefined : "5 4"}
                        markerEnd={`url(#${markerPrefix}-end)`}
                      />
                      <circle
                        cx={directConnect.start.x}
                        cy={directConnect.start.y}
                        r={4}
                        fill="#8ce99a"
                      />
                    </>
                  );
                })()}
              </g>
            ) : null}
          </svg>
          <GifDecorationCanvas
            layer="edge"
            graph={graph}
            viewWidth={viewWidth}
            viewHeight={viewHeight}
            token={token}
          />
        </div>
      )}

      {selectedEdge ? (
        <fieldset className="diagramEdgeEditor" aria-label="Edge editor">
          <label className="diagramField">
            <span>Label</span>
            <input
              aria-label="Edge label"
              value={edgeLabelDraft}
              onChange={(event) => setEdgeLabelDraft(event.target.value)}
              onBlur={commitEdgeLabel}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  edgeEditCancelRef.current = true;
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
          <label className="diagramField">
            <span>Style</span>
            <select
              aria-label="Edge style"
              value={selectedEdge.style}
              onChange={(event) => void patchEdge(selectedEdge.id, { style: event.target.value })}
            >
              <option value="solid">Solid</option>
              <option value="dashed">Dashed</option>
            </select>
          </label>
          <label className="diagramField">
            <span>Arrow</span>
            <select
              aria-label="Arrow"
              value={selectedEdge.arrow}
              onChange={(event) => void patchEdge(selectedEdge.id, { arrow: event.target.value })}
            >
              <option value="forward">Forward</option>
              <option value="back">Back</option>
              <option value="both">Both</option>
              <option value="none">None</option>
            </select>
          </label>
          <label className="diagramField">
            <span>Routing</span>
            <select
              aria-label="Routing"
              value={selectedEdge.routing}
              onChange={(event) => void patchEdge(selectedEdge.id, { routing: event.target.value })}
            >
              <option value="elbow">Elbow</option>
              <option value="straight">Straight</option>
              <option value="arc">Arc</option>
            </select>
          </label>
          <label className="diagramField">
            <span>Color</span>
            <select
              aria-label="Edge color"
              value={
                typeof selectedEdge.override?.color === "string" ? selectedEdge.override.color : ""
              }
              onChange={(event) =>
                void patchEdge(selectedEdge.id, {
                  override: { color: event.target.value || null },
                })
              }
            >
              <option value="">Default</option>
              {STYLE_TOKENS.map((token) => (
                <option key={token} value={token}>
                  {token.charAt(0).toUpperCase() + token.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="diagramTool"
            aria-label={selectedEdge.gifAssetId ? "Change edge GIF" : "Choose edge GIF"}
            onClick={() => setGifPickerTarget({ kind: "edge", id: selectedEdge.id })}
          >
            {selectedEdge.gifAssetId ? "Change GIF" : "Choose GIF"}
          </button>
          <label className="diagramField">
            <span>GIF placement</span>
            <select
              aria-label="Edge GIF placement"
              value={selectedEdge.gifPlacement ?? "midpoint"}
              disabled={!selectedEdge.gifAssetId}
              onChange={(event) =>
                void patchEdge(selectedEdge.id, { gifPlacement: event.target.value })
              }
            >
              <option value="midpoint">Midpoint</option>
              <option value="head">Head</option>
            </select>
          </label>
          {selectedEdge.gifAssetId ? (
            <button
              type="button"
              className="diagramDanger"
              aria-label="Remove edge GIF"
              onClick={() => void patchEdge(selectedEdge.id, { gifAssetId: null })}
            >
              Remove GIF
            </button>
          ) : null}
          <button
            type="button"
            className="diagramDanger"
            aria-label="Delete edge"
            onClick={() => void deleteElements([selectedEdge.id])}
          >
            Delete edge
          </button>
        </fieldset>
      ) : selectedNode && !connectMode ? (
        <fieldset className="diagramEdgeEditor diagramNodeEditor" aria-label="Node editor">
          <label className="diagramField">
            <span>Fill</span>
            <select
              aria-label="Node fill"
              value={typeof selectedNode.style?.fill === "string" ? selectedNode.style.fill : ""}
              onChange={(event) =>
                void patchNode(selectedNode.id, {
                  style: { fill: event.target.value || null },
                })
              }
            >
              <option value="">Default</option>
              {STYLE_TOKENS.map((token) => (
                <option key={token} value={token}>
                  {token.charAt(0).toUpperCase() + token.slice(1)}
                </option>
              ))}
            </select>
          </label>
          {selectedNode.kind === "legend" ? (
            <label className="diagramField diagramFieldWide">
              <span>Items</span>
              <textarea
                aria-label="Legend items"
                rows={2}
                value={legendItemsDraft}
                onChange={(event) => setLegendItemsDraft(event.target.value)}
                onBlur={() => commitLegendItems(selectedNode)}
              />
            </label>
          ) : null}
          {selectedNode.kind === "note" ? (
            <label className="diagramField diagramFieldWide">
              <span>Text</span>
              <textarea
                aria-label="Note text"
                rows={2}
                value={noteTextDraft}
                onChange={(event) => setNoteTextDraft(event.target.value)}
                onBlur={() => commitNoteText(selectedNode)}
              />
            </label>
          ) : null}
          <button
            type="button"
            className="diagramTool"
            aria-label={selectedNode.gifAssetId ? "Change node GIF" : "Choose node GIF"}
            onClick={() => setGifPickerTarget({ kind: "node", id: selectedNode.id })}
          >
            {selectedNode.gifAssetId ? "Change GIF" : "Choose GIF"}
          </button>
          <label className="diagramField">
            <span>GIF placement</span>
            <select
              aria-label="Node GIF placement"
              value={selectedNode.gifPlacement ?? "tile"}
              disabled={!selectedNode.gifAssetId}
              onChange={(event) =>
                void patchNode(selectedNode.id, { gifPlacement: event.target.value })
              }
            >
              <option value="tile">Tile</option>
              <option value="background">Background</option>
            </select>
          </label>
          {selectedNode.gifAssetId ? (
            <button
              type="button"
              className="diagramDanger"
              aria-label="Remove node GIF"
              onClick={() => void patchNode(selectedNode.id, { gifAssetId: null })}
            >
              Remove GIF
            </button>
          ) : null}
          <button
            type="button"
            className="diagramDanger"
            aria-label="Delete node inline"
            onClick={() => void deleteElements([selectedNode.id])}
          >
            Delete node
          </button>
        </fieldset>
      ) : null}

      {gifPickerTarget
        ? createPortal(
            <GifPicker
              onClose={() => setGifPickerTarget(null)}
              onPickAsset={async (assetId) => {
                const target = gifPickerTarget;
                const current = diagramRef.current;
                if (!current) return "The diagram is not loaded yet.";
                const result =
                  target.kind === "node"
                    ? await runMutation(
                        `/api/diagrams/${encodeURIComponent(current.id)}/nodes`,
                        "PATCH",
                        {
                          nodes: [{ id: target.id, patch: { gifAssetId: assetId } }],
                          expected_rev: current.rev,
                        },
                      )
                    : await runMutation(
                        `/api/diagrams/${encodeURIComponent(current.id)}/edges`,
                        "PATCH",
                        {
                          edges: [{ id: target.id, patch: { gifAssetId: assetId } }],
                          expected_rev: current.rev,
                        },
                      );
                if (!result) return lastMutationErrorRef.current ?? "Couldn't attach the GIF.";
                return null;
              }}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
