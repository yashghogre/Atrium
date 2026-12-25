import { apiRequest } from "./api";
import { useAtrium } from "./store";

const CONTEXT_DEBOUNCE_MS = 100;

/** Optional diagram selection fields that the diagram editor publishes when present. */
interface DiagramSelectionState {
  selectedDiagramId?: string | null;
  selectedDiagramNodeIds?: string[];
}

/**
 * Publish the live UI context (active Board, selected Cards, camera, diagram selection) to
 * daemon memory so agents can read it with get_context. Best-effort: failures never block
 * the UI, and nothing is written to the Garden database.
 */
export function startContextPublisher(token: string): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSent = "";

  const publish = () => {
    const state = useAtrium.getState();
    const gardenId = state.gardenId;
    if (!gardenId || !state.activeBoard) return;
    const diagramState = state as typeof state & DiagramSelectionState;
    const payload = {
      board_id: state.activeBoard.id,
      selected_card_ids: state.selectedCardId ? [state.selectedCardId] : [],
      selected_diagram_id: diagramState.selectedDiagramId ?? null,
      selected_diagram_node_ids: Array.isArray(diagramState.selectedDiagramNodeIds)
        ? diagramState.selectedDiagramNodeIds
        : [],
      camera: state.camera,
    };
    const key = JSON.stringify({ gardenId, payload });
    if (key === lastSent) return;
    lastSent = key;
    void apiRequest(token, `/api/gardens/${encodeURIComponent(gardenId)}/context`, {
      method: "PUT",
      body: payload,
    }).catch(() => {
      // Context is best-effort daemon memory; the next state change retries.
      lastSent = "";
    });
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      publish();
    }, CONTEXT_DEBOUNCE_MS);
  };

  const unsubscribe = useAtrium.subscribe(schedule);
  schedule();
  return () => {
    unsubscribe();
    if (timer) clearTimeout(timer);
  };
}
