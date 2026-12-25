import { create } from "zustand";
import {
  apiGet,
  apiRequest,
  type Board,
  type Card,
  type Garden,
  type TemplateSummary,
} from "./api";

const TOKEN_KEY = "atrium.token";

export interface BoardPatch {
  title?: string;
  space?: "brain" | "work";
  order?: number;
  archive?: boolean;
  temporary?: boolean;
  keep?: boolean;
}

interface AtriumState {
  token: string | null;
  gardens: Garden[];
  templates: TemplateSummary[];
  gardenId: string | null;
  boards: Board[];
  activeBoard: Board | null;
  cards: Card[];
  loading: boolean;
  ready: boolean;
  error: string | null;
  actionError: string | null;
  init: () => Promise<void>;
  selectGarden: (gardenId: string) => Promise<void>;
  selectBoard: (boardId: string) => Promise<void>;
  createBoard: (input: { template: string; space: "brain" | "work" }) => Promise<void>;
  updateBoard: (boardId: string, patch: BoardPatch) => Promise<void>;
  clearActionError: () => void;
}

function readTokenFromLocation(): { token: string | null; gardenId: string | null } {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("token");
  const gardenId = params.get("garden");
  if (fromUrl) {
    sessionStorage.setItem(TOKEN_KEY, fromUrl);
    params.delete("token");
    params.delete("garden");
    const query = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    return { token: fromUrl, gardenId };
  }
  return { token: sessionStorage.getItem(TOKEN_KEY), gardenId };
}

function pickGarden(gardens: Garden[], requested: string | null): Garden | null {
  if (requested) {
    const match = gardens.find((garden) => garden.id === requested);
    if (match) return match;
  }
  const opened = gardens
    .filter((garden) => garden.last_opened_at)
    .sort((a, b) => (b.last_opened_at ?? "").localeCompare(a.last_opened_at ?? ""));
  return opened[0] ?? gardens[0] ?? null;
}

export const useAtrium = create<AtriumState>((set, get) => {
  async function fetchBoards(token: string, gardenId: string): Promise<Board[]> {
    const payload = await apiGet<{ boards: Board[] }>(
      token,
      `/api/gardens/${encodeURIComponent(gardenId)}/boards`,
    );
    return payload.boards;
  }

  async function loadGarden(token: string, gardenId: string): Promise<void> {
    const [boardsPayload, gardensPayload] = await Promise.all([
      apiGet<{ garden: Garden; boards: Board[] }>(
        token,
        `/api/gardens/${encodeURIComponent(gardenId)}/boards`,
      ),
      apiGet<{ gardens: Garden[] }>(token, "/api/gardens"),
    ]);
    const boards = boardsPayload.boards;
    const mapBoard = boards.find((board) => board.space === "map") ?? boards[0] ?? null;
    let activeBoard: Board | null = null;
    let cards: Card[] = [];
    if (mapBoard) {
      const detail = await apiGet<{ board: Board; cards: Card[] }>(
        token,
        `/api/boards/${encodeURIComponent(mapBoard.id)}`,
      );
      activeBoard = detail.board;
      cards = detail.cards;
    }
    set({
      gardens: gardensPayload.gardens,
      gardenId,
      boards,
      activeBoard,
      cards,
      loading: false,
      ready: true,
      error: null,
      actionError: null,
    });
  }

  return {
    token: null,
    gardens: [],
    templates: [],
    gardenId: null,
    boards: [],
    activeBoard: null,
    cards: [],
    loading: true,
    ready: false,
    error: null,
    actionError: null,

    init: async () => {
      const { token, gardenId: requested } = readTokenFromLocation();
      if (!token) {
        set({
          token: null,
          loading: false,
          ready: true,
          error: "Open this Garden with `atrium open` so Atrium gets a daemon token.",
        });
        return;
      }
      set({ token });
      try {
        const [{ gardens }, { templates }] = await Promise.all([
          apiGet<{ gardens: Garden[] }>(token, "/api/gardens"),
          apiGet<{ templates: TemplateSummary[] }>(token, "/api/templates"),
        ]);
        set({ templates });
        const garden = pickGarden(gardens, requested);
        if (!garden) {
          set({ gardens: [], loading: false, ready: true, error: null });
          return;
        }
        await loadGarden(token, garden.id);
      } catch (error) {
        set({
          loading: false,
          ready: true,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },

    selectGarden: async (gardenId) => {
      const token = get().token;
      if (!token) return;
      set({ loading: true, error: null });
      try {
        await loadGarden(token, gardenId);
      } catch (error) {
        set({
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },

    selectBoard: async (boardId) => {
      const token = get().token;
      if (!token) return;
      try {
        const detail = await apiGet<{ board: Board; cards: Card[] }>(
          token,
          `/api/boards/${encodeURIComponent(boardId)}`,
        );
        set((state) => ({
          activeBoard: detail.board,
          cards: detail.cards,
          actionError: null,
          boards: state.boards.map((board) =>
            board.id === detail.board.id ? detail.board : board,
          ),
        }));
      } catch (error) {
        set({ error: error instanceof Error ? error.message : String(error) });
      }
    },

    createBoard: async (input) => {
      const token = get().token;
      const gardenId = get().gardenId;
      if (!token || !gardenId) return;
      try {
        const created = await apiRequest<{ board: Board; cards: Card[] }>(
          token,
          "POST",
          `/api/gardens/${encodeURIComponent(gardenId)}/boards`,
          input,
        );
        const boards = await fetchBoards(token, gardenId);
        set({
          boards,
          activeBoard: created.board,
          cards: created.cards,
          actionError: null,
        });
      } catch (error) {
        set({ actionError: error instanceof Error ? error.message : String(error) });
      }
    },

    updateBoard: async (boardId, patch) => {
      const token = get().token;
      const gardenId = get().gardenId;
      if (!token || !gardenId) return;
      try {
        const updated = await apiRequest<{ board: Board }>(
          token,
          "PATCH",
          `/api/boards/${encodeURIComponent(boardId)}`,
          patch,
        );
        const boards = await fetchBoards(token, gardenId);
        set((state) => ({
          boards,
          activeBoard: state.activeBoard?.id === boardId ? updated.board : state.activeBoard,
          actionError: null,
        }));
      } catch (error) {
        set({ actionError: error instanceof Error ? error.message : String(error) });
      }
    },

    clearActionError: () => set({ actionError: null }),
  };
});
