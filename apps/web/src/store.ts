import { create } from "zustand";
import { apiGet, type Board, type Garden } from "./api";

const TOKEN_KEY = "atrium.token";

interface AtriumState {
  token: string | null;
  gardens: Garden[];
  gardenId: string | null;
  boards: Board[];
  activeBoard: Board | null;
  loading: boolean;
  ready: boolean;
  error: string | null;
  init: () => Promise<void>;
  selectGarden: (gardenId: string) => Promise<void>;
  selectBoard: (boardId: string) => Promise<void>;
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
    if (mapBoard) {
      const detail = await apiGet<{ board: Board }>(
        token,
        `/api/boards/${encodeURIComponent(mapBoard.id)}`,
      );
      activeBoard = detail.board;
    }
    set({
      gardens: gardensPayload.gardens,
      gardenId,
      boards,
      activeBoard,
      loading: false,
      ready: true,
      error: null,
    });
  }

  return {
    token: null,
    gardens: [],
    gardenId: null,
    boards: [],
    activeBoard: null,
    loading: true,
    ready: false,
    error: null,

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
        const { gardens } = await apiGet<{ gardens: Garden[] }>(token, "/api/gardens");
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
        const detail = await apiGet<{ board: Board }>(
          token,
          `/api/boards/${encodeURIComponent(boardId)}`,
        );
        set({ activeBoard: detail.board });
      } catch (error) {
        set({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  };
});
