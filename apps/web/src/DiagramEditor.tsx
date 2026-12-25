import {
  type PointerEvent as ReactPointerEvent,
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
  type NodeShape,
} from "./api";
import { edgeGeometry } from "./diagramGeometry";
import { GifDecorationCanvas } from "./GifDecorationCanvas";
import { GifPicker } from "./GifPicker";
import { useAtrium } from "./store";

interface DiagramEditorProps {
  card: Card;
}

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
  if (shape === "diamond") return "diamond";
  if (shape === "pill") return "pill";
  return "box";
}

export function DiagramEditor({ card }: DiagramEditorProps) {
  const token = useAtrium((state) => state.token);
  const syncTick = useAtrium((state) => state.syncTick);
  const [diagram, setDiagram] = useState<DiagramDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [connectMode, setConnectMode] = useState(false);
  const [connectSource, setConnectSource] = useState<string | null>(null);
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
    apiGet<{ diagram: DiagramDto }>(token, `/api/diagrams/${encodeURIComponent(card.id)}`)
      .then((payload) => {
        if (cancelled) return;
        setDiagram(payload.diagram);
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

  useEffect(() => {
    if (!editingNodeId) return;
    labelInputRef.current?.focus();
    labelInputRef.current?.select();
  }, [editingNodeId]);

  // Drop selections that no longer exist after a refetch, and refresh the edge label draft.
  useEffect(() => {
    if (!diagram) return;
    if (selectedNodeId && !diagram.graph.nodes.some((node) => node.id === selectedNodeId)) {
      setSelectedNodeId(null);
    }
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
  }, [diagram, selectedNodeId, selectedEdgeId]);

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
        const fresh = await apiGet<{ diagram: DiagramDto }>(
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

  async function deleteElements(ids: string[]): Promise<void> {
    const current = diagramRef.current;
    if (!current || ids.length === 0) return;
    const payload = await runMutation(
      `/api/diagrams/${encodeURIComponent(current.id)}/elements`,
      "DELETE",
      { ids, expected_rev: current.rev },
    );
    if (payload) {
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
    }
  }

  async function addNode(shape: NodeShape): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    const base = shape === "box" ? "Box" : shape === "diamond" ? "Decision" : "Start";
    const label = uniqueLabel(
      base,
      current.graph.nodes.map((node) => node.label),
    );
    const payload = await runMutation<{ nodes: DiagramNode[] }>(
      `/api/diagrams/${encodeURIComponent(current.id)}/nodes`,
      "POST",
      { nodes: [{ shape, label }], expected_rev: current.rev },
    );
    const created = payload?.nodes[0];
    if (created) {
      setSelectedNodeId(created.id);
      setSelectedEdgeId(null);
    }
  }

  async function runTidy(): Promise<void> {
    const current = diagramRef.current;
    if (!current) return;
    await runMutation(`/api/diagrams/${encodeURIComponent(current.id)}/layout`, "POST", {
      algorithm: "dagre",
      direction: "TB",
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

  function selectForCard(): void {
    useAtrium.getState().selectCard(card.id);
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
    const current = diagramRef.current;
    if (!current) return;
    const from = connectSource;
    setConnectSource(null);
    setConnectMode(false);
    void runMutation(`/api/diagrams/${encodeURIComponent(current.id)}/edges`, "POST", {
      edges: [{ from, to: nodeId }],
      expected_rev: current.rev,
    });
  }

  function beginNodeEdit(node: DiagramNode): void {
    editDoneRef.current = false;
    editCancelRef.current = false;
    setLabelDraft(node.label);
    setEditingNodeId(node.id);
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    selectForCard();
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
    selectForCard();
    if (connectMode) {
      event.preventDefault();
      handleConnectClick(node.id);
      return;
    }
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    setEditingNodeId(null);
    const start = clientToDiagram(event.clientX, event.clientY);
    if (!start) return;
    const origin = { x: node.x, y: node.y };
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
      latest = { x: Math.round(origin.x + dx), y: Math.round(origin.y + dy) };
      moveNodeLocal(node.id, latest.x, latest.y);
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
    selectForCard();
    setSelectedNodeId(node.id);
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
    selectForCard();
    if (connectMode) {
      handleConnectClick(node.id);
      return;
    }
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
  }

  function onEdgePointerDown(event: ReactPointerEvent<SVGGElement>, edge: DiagramEdge): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    selectForCard();
    if (connectMode) return;
    setSelectedEdgeId(edge.id);
    setSelectedNodeId(null);
    setEdgeLabelDraft(edge.label);
  }

  function onSvgPointerDown(event: ReactPointerEvent<SVGSVGElement>): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    selectForCard();
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setConnectSource(null);
  }

  const deleteSelectedRef = useRef<() => Promise<void>>(async () => {});
  deleteSelectedRef.current = async () => {
    if (selectedNodeId) await deleteElements([selectedNodeId]);
    else if (selectedEdgeId) await deleteElements([selectedEdgeId]);
  };

  // Capture Delete/Escape before the board's card handlers when a diagram element is selected.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        if (!selectedNodeId && !selectedEdgeId) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void deleteSelectedRef.current();
        return;
      }
      if (event.key === "Escape" && gifPickerTargetRef.current) return;
      if (event.key === "Escape" && (connectMode || selectedNodeId || selectedEdgeId)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setConnectMode(false);
        setConnectSource(null);
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [selectedNodeId, selectedEdgeId, connectMode]);

  const graph = diagram?.graph;
  const nodeById = useMemo(() => {
    const map = new Map<string, DiagramNode>();
    for (const node of graph?.nodes ?? []) map.set(node.id, node);
    return map;
  }, [graph]);
  const selectedEdge = graph?.edges.find((edge) => edge.id === selectedEdgeId) ?? null;
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId) ?? null;

  if (!diagram || !graph) {
    return (
      <div className="diagramLoading" role="status">
        {loadError ? `Couldn't load the diagram: ${loadError}` : "Loading diagram…"}
      </div>
    );
  }

  let viewWidth = 640;
  let viewHeight = 400;
  for (const node of graph.nodes) {
    viewWidth = Math.max(viewWidth, node.x + node.w + 40);
    viewHeight = Math.max(viewHeight, node.y + node.h + 40);
  }
  const markerPrefix = `diagram-arrow-${diagram.id.replace(/[^A-Za-z0-9_-]/g, "")}`;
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

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the editor contains the card drag so only the card chrome drags it
    <div
      className={`diagramEditor${connectMode ? " connecting" : ""}`}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="diagramToolbar" role="toolbar" aria-label="Diagram tools">
        {(["box", "diamond", "pill"] as const).map((shape) => (
          <button
            key={shape}
            type="button"
            className="diagramTool"
            aria-label={`Add ${shapeButtonLabel(shape)}`}
            onClick={() => void addNode(shape)}
          >
            + {shapeButtonLabel(shape)}
          </button>
        ))}
        <button
          type="button"
          className="diagramTool"
          aria-label="Connect"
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
        {selectedNodeId ? (
          <button
            type="button"
            className="diagramTool diagramDanger"
            aria-label="Delete node"
            onClick={() => void deleteElements([selectedNodeId])}
          >
            Delete node
          </button>
        ) : null}
      </div>

      {connectMode ? (
        <div className="diagramHint" role="status">
          {connectHint}
        </div>
      ) : null}
      {error ? (
        <div className="diagramError" role="alert">
          {error}
        </div>
      ) : null}

      <div className="diagramCanvas">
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
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#9fb3c8" />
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
              <path d="M 10 0 L 0 5 L 10 10 z" fill="#9fb3c8" />
            </marker>
          </defs>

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
                className={`diagramEdge${selected ? " selected" : ""}`}
                onPointerDown={(event) => onEdgePointerDown(event, edge)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  event.stopPropagation();
                  setSelectedEdgeId(edge.id);
                  setSelectedNodeId(null);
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
                  stroke={selected ? "#8ce99a" : "#9fb3c8"}
                  strokeWidth={selected ? 2.6 : 2}
                  strokeDasharray={edge.style === "dashed" ? "7 6" : undefined}
                  markerEnd={markerEnd}
                  markerStart={markerStart}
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
                      fill="#101016"
                      opacity={0.92}
                    />
                    <text
                      className="diagramEdgeLabel"
                      x={geometry.label.x}
                      y={geometry.label.y}
                      textAnchor="middle"
                      fontSize={11}
                      fill="#d6d6e2"
                    >
                      {edge.label}
                    </text>
                  </g>
                ) : null}
              </g>
            );
          })}

          {graph.nodes.map((node) => {
            const selected = selectedNodeId === node.id;
            const source = connectSource === node.id;
            const label = node.label || node.id;
            const cx = node.x + node.w / 2;
            const cy = node.y + node.h / 2;
            const fill = "#1b2330";
            const stroke = selected ? "#8ce99a" : source ? "#f0c56b" : "#5b6b82";
            const strokeWidth = selected || source ? 2.5 : 1.5;
            return (
              // biome-ignore lint/a11y/useSemanticElements: SVG node groups use the graphics button role
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-label={`Node ${label}, ${node.shape}${node.gifAssetId ? ", GIF decoration" : ""}`}
                aria-pressed={source ? true : undefined}
                data-node-id={node.id}
                data-node-shape={node.shape}
                data-gif-decoration={node.gifAssetId ? (node.gifPlacement ?? "tile") : undefined}
                className="diagramNode"
                onPointerDown={(event) => onNodePointerDown(event, node)}
                onDoubleClick={(event) => onNodeDoubleClick(event, node)}
                onKeyDown={(event) => onNodeKeyDown(event, node)}
              >
                {node.shape === "diamond" ? (
                  <path
                    className="diagramNodeShape"
                    d={`M ${cx} ${node.y} L ${node.x + node.w} ${cy} L ${cx} ${node.y + node.h} L ${node.x} ${cy} Z`}
                    fill={node.gifAssetId ? "none" : fill}
                    pointerEvents={node.gifAssetId ? "all" : undefined}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                  />
                ) : (
                  <rect
                    className="diagramNodeShape"
                    x={node.x}
                    y={node.y}
                    width={node.w}
                    height={node.h}
                    rx={node.shape === "pill" ? Math.min(node.h / 2, node.w / 2) : 8}
                    fill={node.gifAssetId ? "none" : fill}
                    pointerEvents={node.gifAssetId ? "all" : undefined}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                  />
                )}
                {editingNodeId === node.id ? (
                  <foreignObject
                    x={node.x + 6}
                    y={cy - 14}
                    width={Math.max(60, node.w - 12)}
                    height={28}
                  >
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
                ) : (
                  <text
                    x={cx}
                    y={cy}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={15}
                    fill="#eef2f8"
                    stroke={node.gifAssetId ? "#0e0e12" : undefined}
                    strokeWidth={node.gifAssetId ? 3 : undefined}
                    paintOrder={node.gifAssetId ? "stroke" : undefined}
                    strokeLinejoin={node.gifAssetId ? "round" : undefined}
                    pointerEvents="none"
                  >
                    {label}
                  </text>
                )}
                {selected && !connectMode ? (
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
          })}
        </svg>
        <GifDecorationCanvas
          layer="edge"
          graph={graph}
          viewWidth={viewWidth}
          viewHeight={viewHeight}
          token={token}
        />
      </div>

      {selectedNode && !connectMode ? (
        <fieldset className="diagramEdgeEditor diagramNodeEditor" aria-label="Node editor">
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
        </fieldset>
      ) : null}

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
