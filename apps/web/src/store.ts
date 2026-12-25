import { create } from "zustand";
import {
  ApiError,
  type AssetMeta,
  apiGet,
  apiRequest,
  type Board,
  type BoardDetailResponse,
  type Camera,
  type Card,
  type CardBody,
  type CardKind,
  type CardPatch,
  type ChangeEvent,
  DEFAULT_CAMERA,
  type DiagramDto,
  type Edge,
  type Garden,
  type GardenSettingsState,
  type GifCacheResponse,
  getClientOrigin,
  type PresenceSession,
  type SettingsState,
  type TemplateSummary,
  uploadAsset,
} from "./api";
import { kindMeta, mediaKindForFile } from "./cardKinds";

const DEFAULT_SETTINGS: SettingsState = {
  gifPackEnabled: false,
  gifProvider: { provider: "giphy", configured: false },
};

const TOKEN_KEY = "atrium.token";

export interface BoardPatch {
  title?: string;
  space?: "brain" | "work";
  order?: number;
  archive?: boolean;
  temporary?: boolean;
  keep?: boolean;
}

interface CreateCardInput {
  kind: CardKind;
  body: CardBody;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface AtriumState {
  token: string | null;
  gardens: Garden[];
  templates: TemplateSummary[];
  gardenId: string | null;
  boards: Board[];
  activeBoard: Board | null;
  cards: Card[];
  edges: Edge[];
  camera: Camera;
  selectedCardId: string | null;
  selectedDiagramId: string | null;
  selectedDiagramNodeIds: string[];
  /** Bumped whenever the active Board's cards are reloaded so live Diagram Cards refetch. */
  syncTick: number;
  cardError: string | null;
  settings: SettingsState;
  gardenSettings: GardenSettingsState;
  settingsLoaded: boolean;
  settingsError: string | null;
  loading: boolean;
  ready: boolean;
  error: string | null;
  actionError: string | null;
  presenceSessions: PresenceSession[];
  highlightedCardIds: string[];
  setPresenceSessions: (sessions: PresenceSession[]) => void;
  init: () => Promise<void>;
  loadSettings: () => Promise<void>;
  saveGifProviderKey: (apiKey: string) => Promise<boolean>;
  clearGifProviderKey: () => Promise<boolean>;
  setGifPackEnabled: (enabled: boolean) => Promise<boolean>;
  setGardenReadOnly: (readOnly: boolean) => Promise<boolean>;
  addGifFromPack: (itemId: string, x: number, y: number) => Promise<string | null>;
  addGifFromProvider: (
    source: { id: string; url: string },
    x: number,
    y: number,
  ) => Promise<string | null>;
  selectGarden: (gardenId: string) => Promise<void>;
  selectBoard: (boardId: string) => Promise<void>;
  createBoard: (input: { template: string; space: "brain" | "work" }) => Promise<void>;
  updateBoard: (boardId: string, patch: BoardPatch) => Promise<void>;
  saveBoardAsTemplate: (
    boardId: string,
    name: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  clearActionError: () => void;
  selectCard: (cardId: string | null) => void;
  setDiagramSelection: (diagramId: string | null, nodeIds: string[]) => void;
  createCard: (input: CreateCardInput) => Promise<Card | null>;
  createDiagramCard: (input: { title?: string; x: number; y: number }) => Promise<Card | null>;
  importMermaidCard: (input: {
    source: string;
    title?: string;
    x: number;
    y: number;
  }) => Promise<{ ok: true; card: Card } | { ok: false; error: string }>;
  createMediaFromFile: (file: File, x: number, y: number) => Promise<Card | null>;
  saveVoiceCard: (blob: Blob, durationMs: number, x: number, y: number) => Promise<Card | null>;
  patchCardLocal: (
    cardId: string,
    patch: Partial<Pick<Card, "x" | "y" | "w" | "h" | "rot">>,
  ) => void;
  saveCardPatch: (cardId: string, patch: CardPatch, expectedRev?: number) => Promise<boolean>;
  saveCardText: (cardId: string, text: string, expectedRev: number) => Promise<boolean>;
  deleteCard: (cardId: string) => Promise<boolean>;
  setCamera: (camera: Camera) => void;
  saveCamera: (boardId: string, camera: Camera) => Promise<void>;
  handleChangeEvent: (event: ChangeEvent) => void;
  undoLastChange: () => Promise<boolean>;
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function audioExtension(mime: string): string {
  if (mime === "audio/ogg") return "ogg";
  if (mime === "audio/mp4" || mime === "audio/x-m4a") return "m4a";
  if (mime === "audio/mpeg") return "mp3";
  if (mime === "audio/wav" || mime === "audio/x-wav") return "wav";
  return "webm";
}

export const useAtrium = create<AtriumState>((set, get) => {
  async function fetchBoards(token: string, gardenId: string): Promise<Board[]> {
    const payload = await apiGet<{ boards: Board[] }>(
      token,
      `/api/gardens/${encodeURIComponent(gardenId)}/boards`,
    );
    return payload.boards;
  }

  function adjustCardCount(delta: number): void {
    set((state) => {
      const boardId = state.activeBoard?.id;
      if (!boardId) return {};
      return {
        activeBoard:
          state.activeBoard === null
            ? null
            : {
                ...state.activeBoard,
                card_count: Math.max(0, state.activeBoard.card_count + delta),
              },
        boards: state.boards.map((board) =>
          board.id === boardId
            ? { ...board, card_count: Math.max(0, board.card_count + delta) }
            : board,
        ),
      };
    });
  }

  function reportCardError(message: string): void {
    set({ cardError: message });
  }

  async function addGifCard(
    cardKind: "gif" | "sticker",
    asset: AssetMeta,
    x: number,
    y: number,
    preferredFilename?: string,
  ): Promise<string | null> {
    const meta = kindMeta(cardKind);
    const filename = preferredFilename ?? asset.filename;
    const created = await get().createCard({
      kind: cardKind,
      body: {
        text: "",
        asset_id: asset.id,
        ...(filename ? { filename } : {}),
      },
      x,
      y,
      w: meta.defaultW,
      h: meta.defaultH,
    });
    return created ? null : (get().cardError ?? "Couldn't add the GIF card.");
  }

  /**
   * Send one card patch with its expected revision. Text edits pass quietStale so a
   * stale revision leaves the draft and confirmation banner to the open editor.
   */
  async function saveCard(
    cardId: string,
    patch: CardPatch,
    expectedRev: number | undefined,
    quietStale: boolean,
  ): Promise<boolean> {
    const { token, cards } = get();
    const card = cards.find((item) => item.id === cardId);
    if (!token || !card) return false;
    try {
      const payload = await apiRequest<{ card: Card; cards?: Card[] }>(
        token,
        `/api/cards/${encodeURIComponent(cardId)}`,
        {
          method: "PATCH",
          body: { patch, expected_rev: expectedRev ?? card.rev },
        },
      );
      const changed = payload.cards ?? [payload.card];
      set((state) => ({
        cards: state.cards.map((item) => changed.find((update) => update.id === item.id) ?? item),
      }));
      set({ cardError: null });
      return true;
    } catch (error) {
      if (quietStale && error instanceof ApiError && error.code === "stale_rev") {
        await resyncActiveBoard();
        return false;
      }
      reportCardError(`Couldn't save the card: ${errorMessage(error)}`);
      await resyncActiveBoard();
      return false;
    }
  }

  async function resyncActiveBoard(): Promise<void> {
    const { token, activeBoard } = get();
    if (!token || !activeBoard) return;
    const boardId = activeBoard.id;
    try {
      const detail = await apiGet<BoardDetailResponse>(token, `/api/boards/${boardId}`);
      if (get().activeBoard?.id !== boardId) return;
      set({
        activeBoard: detail.board,
        cards: detail.cards,
        edges: detail.edges ?? [],
        camera: detail.camera ?? get().camera,
      });
    } catch {
      // Keep the current error message; the next board load will resync.
    }
  }

  let pendingRemoteCards = false;
  let remoteRefreshRunning = false;
  let remoteRefreshQueued = false;
  let cameraSaveChain: Promise<void> = Promise.resolve();
  const AGENT_HIGHLIGHT_MS = 1800;
  const highlightTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function highlightAgentCards(cardIds: string[]): void {
    if (cardIds.length === 0) return;
    set((state) => ({
      highlightedCardIds: [...new Set([...state.highlightedCardIds, ...cardIds])],
    }));
    for (const cardId of cardIds) {
      const existing = highlightTimers.get(cardId);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        highlightTimers.delete(cardId);
        set((state) => ({
          highlightedCardIds: state.highlightedCardIds.filter((id) => id !== cardId),
        }));
      }, AGENT_HIGHLIGHT_MS);
      highlightTimers.set(cardId, timer);
    }
  }

  function setBoardRev(boardId: string, rev: number): void {
    if (!Number.isFinite(rev)) return;
    set((state) => ({
      boards: state.boards.map((board) => (board.id === boardId ? { ...board, rev } : board)),
      activeBoard:
        state.activeBoard?.id === boardId ? { ...state.activeBoard, rev } : state.activeBoard,
    }));
  }

  async function refreshFromRemote(refreshCards: boolean): Promise<void> {
    const { token, gardenId } = get();
    if (!token || !gardenId) return;
    let boards: Board[];
    try {
      boards = await fetchBoards(token, gardenId);
    } catch {
      return;
    }
    if (get().token !== token || get().gardenId !== gardenId) return;
    const currentActive = get().activeBoard;
    if (!currentActive) {
      set({ boards });
      return;
    }
    const activeStillExists = boards.some((board) => board.id === currentActive.id);
    if (!activeStillExists) {
      const fallback = boards.find((board) => board.space === "map") ?? boards[0] ?? null;
      if (!fallback) {
        set({
          boards,
          activeBoard: null,
          cards: [],
          edges: [],
          camera: DEFAULT_CAMERA,
          selectedCardId: null,
        });
        return;
      }
      try {
        const detail = await apiGet<BoardDetailResponse>(
          token,
          `/api/boards/${encodeURIComponent(fallback.id)}`,
        );
        if (get().gardenId !== gardenId) return;
        set((state) => ({
          boards,
          activeBoard: detail.board,
          cards: detail.cards ?? [],
          edges: detail.edges ?? [],
          camera: detail.camera ?? DEFAULT_CAMERA,
          syncTick: state.syncTick + 1,
          selectedCardId:
            state.selectedCardId &&
            (detail.cards ?? []).some((card) => card.id === state.selectedCardId)
              ? state.selectedCardId
              : null,
          cardError: null,
        }));
      } catch {
        set({ boards });
      }
      return;
    }
    const activeSummary = boards.find((board) => board.id === currentActive.id) ?? currentActive;
    set((state) => ({
      boards,
      activeBoard:
        state.activeBoard?.id === activeSummary.id
          ? { ...state.activeBoard, ...activeSummary }
          : state.activeBoard,
    }));
    if (!refreshCards) return;
    try {
      const detail = await apiGet<BoardDetailResponse>(
        token,
        `/api/boards/${encodeURIComponent(currentActive.id)}`,
      );
      if (get().gardenId !== gardenId || get().activeBoard?.id !== currentActive.id) return;
      set((state) => {
        const cards = detail.cards ?? [];
        return {
          activeBoard: detail.board,
          cards,
          edges: detail.edges ?? [],
          syncTick: state.syncTick + 1,
          selectedCardId:
            state.selectedCardId && cards.some((card) => card.id === state.selectedCardId)
              ? state.selectedCardId
              : null,
        };
      });
    } catch {
      // The Board may have been removed between the list and detail reads.
    }
  }

  function scheduleRemoteRefresh(refreshCards: boolean): void {
    pendingRemoteCards = pendingRemoteCards || refreshCards;
    if (remoteRefreshRunning) {
      remoteRefreshQueued = true;
      return;
    }
    remoteRefreshRunning = true;
    void (async () => {
      try {
        do {
          remoteRefreshQueued = false;
          const cards = pendingRemoteCards;
          pendingRemoteCards = false;
          await refreshFromRemote(cards);
        } while (remoteRefreshQueued);
      } finally {
        remoteRefreshRunning = false;
      }
    })();
  }

  async function loadGarden(token: string, gardenId: string): Promise<void> {
    const [boardsPayload, gardensPayload, templatesPayload, gardenSettingsPayload] =
      await Promise.all([
        apiGet<{ garden: Garden; boards: Board[] }>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/boards`,
        ),
        apiGet<{ gardens: Garden[] }>(token, "/api/gardens"),
        apiGet<{ templates: TemplateSummary[] }>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/templates`,
        ),
        apiGet<{ settings: GardenSettingsState }>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/settings`,
        ),
      ]);
    const boards = boardsPayload.boards;
    const mapBoard = boards.find((board) => board.space === "map") ?? boards[0] ?? null;
    let activeBoard: Board | null = null;
    let cards: Card[] = [];
    let edges: Edge[] = [];
    let camera: Camera = DEFAULT_CAMERA;
    if (mapBoard) {
      const detail = await apiGet<BoardDetailResponse>(
        token,
        `/api/boards/${encodeURIComponent(mapBoard.id)}`,
      );
      activeBoard = detail.board;
      cards = detail.cards ?? [];
      edges = detail.edges ?? [];
      camera = detail.camera ?? DEFAULT_CAMERA;
    }
    set({
      gardens: gardensPayload.gardens,
      templates: templatesPayload.templates,
      gardenSettings: gardenSettingsPayload.settings,
      gardenId,
      boards,
      activeBoard,
      cards,
      edges,
      camera,
      selectedCardId: null,
      selectedDiagramId: null,
      selectedDiagramNodeIds: [],
      cardError: null,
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
    edges: [],
    camera: DEFAULT_CAMERA,
    selectedCardId: null,
    selectedDiagramId: null,
    selectedDiagramNodeIds: [],
    syncTick: 0,
    cardError: null,
    settings: DEFAULT_SETTINGS,
    gardenSettings: { read_only: false, updated_at: null },
    settingsLoaded: false,
    settingsError: null,
    loading: true,
    ready: false,
    error: null,
    actionError: null,
    presenceSessions: [],
    highlightedCardIds: [],

    setPresenceSessions: (sessions) => set({ presenceSessions: sessions }),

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
        const [{ gardens }, { templates }, settingsPayload] = await Promise.all([
          apiGet<{ gardens: Garden[] }>(token, "/api/gardens"),
          apiGet<{ templates: TemplateSummary[] }>(token, "/api/templates"),
          apiGet<{ settings: SettingsState }>(token, "/api/settings").catch(() => null),
        ]);
        set({
          templates,
          ...(settingsPayload ? { settings: settingsPayload.settings, settingsLoaded: true } : {}),
        });
        const garden = pickGarden(gardens, requested);
        if (!garden) {
          set({ gardens: [], templates: [], loading: false, ready: true, error: null });
          return;
        }
        await loadGarden(token, garden.id);
      } catch (error) {
        set({
          loading: false,
          ready: true,
          error: errorMessage(error),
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
          error: errorMessage(error),
        });
      }
    },

    selectBoard: async (boardId) => {
      const token = get().token;
      if (!token) return;
      try {
        const detail = await apiGet<BoardDetailResponse>(
          token,
          `/api/boards/${encodeURIComponent(boardId)}`,
        );
        set((state) => ({
          activeBoard: detail.board,
          cards: detail.cards ?? [],
          edges: detail.edges ?? [],
          camera: detail.camera ?? DEFAULT_CAMERA,
          selectedCardId: null,
          selectedDiagramId: null,
          selectedDiagramNodeIds: [],
          cardError: null,
          actionError: null,
          boards: state.boards.map((board) =>
            board.id === detail.board.id
              ? { ...board, card_count: detail.board.card_count }
              : board,
          ),
        }));
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    createBoard: async (input) => {
      const token = get().token;
      const gardenId = get().gardenId;
      if (!token || !gardenId) return;
      try {
        const created = await apiRequest<{
          board: Board;
          cards: Card[];
          edges?: Edge[];
          camera?: Camera;
        }>(token, `/api/gardens/${encodeURIComponent(gardenId)}/boards`, {
          method: "POST",
          body: input,
        });
        const boards = await fetchBoards(token, gardenId);
        set({
          boards,
          activeBoard: created.board,
          cards: created.cards,
          edges: created.edges ?? [],
          camera: created.camera ?? DEFAULT_CAMERA,
          selectedCardId: null,
          selectedDiagramId: null,
          selectedDiagramNodeIds: [],
          cardError: null,
          actionError: null,
        });
      } catch (error) {
        set({ actionError: errorMessage(error) });
      }
    },

    saveBoardAsTemplate: async (boardId, name) => {
      const token = get().token;
      if (!token) return { ok: false, error: "Not connected to a Garden." };
      try {
        const payload = await apiRequest<{ template: TemplateSummary }>(
          token,
          `/api/boards/${encodeURIComponent(boardId)}/templates`,
          { method: "POST", body: { name } },
        );
        set((state) => ({
          templates: [
            ...state.templates.filter((template) => template.id !== payload.template.id),
            payload.template,
          ],
        }));
        return { ok: true };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },

    updateBoard: async (boardId, patch) => {
      const token = get().token;
      const gardenId = get().gardenId;
      if (!token || !gardenId) return;
      const board =
        get().boards.find((item) => item.id === boardId) ??
        (get().activeBoard?.id === boardId ? get().activeBoard : null);
      if (!board) return;
      try {
        const updated = await apiRequest<{ board: Board }>(
          token,
          `/api/boards/${encodeURIComponent(boardId)}`,
          { method: "PATCH", body: { ...patch, expected_rev: board.rev } },
        );
        const boards = await fetchBoards(token, gardenId);
        set((state) => ({
          boards,
          activeBoard: state.activeBoard?.id === boardId ? updated.board : state.activeBoard,
          actionError: null,
        }));
      } catch (error) {
        set({ actionError: errorMessage(error) });
        if (error instanceof ApiError && error.code === "stale_rev") {
          scheduleRemoteRefresh(false);
        }
      }
    },

    clearActionError: () => set({ actionError: null }),

    loadSettings: async () => {
      const token = get().token;
      if (!token) return;
      try {
        const payload = await apiGet<{ settings: SettingsState }>(token, "/api/settings");
        set({ settings: payload.settings, settingsLoaded: true, settingsError: null });
      } catch (error) {
        set({
          settingsLoaded: true,
          settingsError: `Couldn't load settings: ${errorMessage(error)}`,
        });
      }
    },

    saveGifProviderKey: async (apiKey) => {
      const token = get().token;
      if (!token) return false;
      set({ settingsError: null });
      try {
        const payload = await apiRequest<{ settings: SettingsState }>(
          token,
          "/api/settings/gif-provider/key",
          { method: "PUT", body: { apiKey } },
        );
        set({ settings: payload.settings, settingsLoaded: true, settingsError: null });
        return true;
      } catch (error) {
        set({ settingsError: errorMessage(error) });
        return false;
      }
    },

    clearGifProviderKey: async () => {
      const token = get().token;
      if (!token) return false;
      set({ settingsError: null });
      try {
        const payload = await apiRequest<{ settings: SettingsState }>(
          token,
          "/api/settings/gif-provider/key",
          { method: "DELETE" },
        );
        set({ settings: payload.settings, settingsLoaded: true, settingsError: null });
        return true;
      } catch (error) {
        set({ settingsError: errorMessage(error) });
        return false;
      }
    },

    setGifPackEnabled: async (enabled) => {
      const token = get().token;
      if (!token) return false;
      set({ settingsError: null });
      try {
        const payload = await apiRequest<{ settings: SettingsState }>(
          token,
          "/api/settings/gif-pack",
          { method: "PUT", body: { enabled } },
        );
        set({ settings: payload.settings, settingsLoaded: true, settingsError: null });
        return true;
      } catch (error) {
        set({ settingsError: errorMessage(error) });
        return false;
      }
    },

    setGardenReadOnly: async (readOnly) => {
      const { token, gardenId } = get();
      if (!token || !gardenId) return false;
      set({ settingsError: null });
      try {
        const payload = await apiRequest<{ settings: GardenSettingsState }>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/settings`,
          { method: "PUT", body: { read_only: readOnly } },
        );
        set({ gardenSettings: payload.settings, settingsError: null });
        return true;
      } catch (error) {
        set({ settingsError: errorMessage(error) });
        return false;
      }
    },

    addGifFromPack: async (itemId, x, y) => {
      const { token, gardenId } = get();
      if (!token || !gardenId) return "No active Garden.";
      try {
        const payload = await apiRequest<GifCacheResponse>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/gif-pack/${encodeURIComponent(itemId)}/cache`,
          { method: "POST" },
        );
        return await addGifCard("sticker", payload.asset, x, y);
      } catch (error) {
        const message = errorMessage(error);
        reportCardError(`Couldn't add the GIF: ${message}`);
        return message;
      }
    },

    addGifFromProvider: async (source, x, y) => {
      const { token, gardenId } = get();
      if (!token || !gardenId) return "No active Garden.";
      try {
        const payload = await apiRequest<GifCacheResponse>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/gifs/cache`,
          {
            method: "POST",
            body: { source: { providerId: source.id, url: source.url } },
          },
        );
        return await addGifCard("gif", payload.asset, x, y, `${source.id}.gif`);
      } catch (error) {
        const message = errorMessage(error);
        reportCardError(`Couldn't add the GIF: ${message}`);
        return message;
      }
    },

    selectCard: (cardId) => {
      if (get().selectedCardId === cardId) return;
      set({
        selectedCardId: cardId,
        selectedDiagramId: null,
        selectedDiagramNodeIds: [],
      });
    },

    setDiagramSelection: (diagramId, nodeIds) => {
      set({ selectedDiagramId: diagramId, selectedDiagramNodeIds: nodeIds });
    },

    createCard: async (input) => {
      const { token, activeBoard } = get();
      if (!token || !activeBoard) return null;
      try {
        const payload = await apiRequest<{ cards: Card[] }>(
          token,
          `/api/boards/${encodeURIComponent(activeBoard.id)}/cards`,
          { method: "POST", body: { cards: [input] } },
        );
        const created = payload.cards[0];
        if (!created) return null;
        set((state) => ({
          cards: [...state.cards, created],
          selectedCardId: created.id,
          selectedDiagramId: null,
          selectedDiagramNodeIds: [],
          cardError: null,
        }));
        adjustCardCount(1);
        return created;
      } catch (error) {
        reportCardError(`Couldn't create the card: ${errorMessage(error)}`);
        return null;
      }
    },

    createDiagramCard: async ({ title, x, y }) => {
      const { token, activeBoard } = get();
      if (!token || !activeBoard) return null;
      try {
        const payload = await apiRequest<{ card: Card; diagram: DiagramDto }>(
          token,
          `/api/boards/${encodeURIComponent(activeBoard.id)}/diagrams`,
          {
            method: "POST",
            body: {
              diagram_type: "flowchart",
              title: title ?? "New diagram",
              x,
              y,
            },
          },
        );
        set((state) => ({
          cards: [...state.cards, payload.card],
          selectedCardId: payload.card.id,
          selectedDiagramId: null,
          selectedDiagramNodeIds: [],
          cardError: null,
        }));
        adjustCardCount(1);
        return payload.card;
      } catch (error) {
        reportCardError(`Couldn't create the diagram: ${errorMessage(error)}`);
        return null;
      }
    },

    importMermaidCard: async ({ source, title, x, y }) => {
      const { token, activeBoard } = get();
      if (!token || !activeBoard) return { ok: false, error: "No active Board." };
      try {
        const payload = await apiRequest<{ card: Card; diagram: DiagramDto }>(
          token,
          `/api/boards/${encodeURIComponent(activeBoard.id)}/diagrams/import`,
          {
            method: "POST",
            body: { source, title: title?.trim() || undefined, x, y },
          },
        );
        set((state) => ({
          cards: [...state.cards, payload.card],
          selectedCardId: payload.card.id,
          selectedDiagramId: null,
          selectedDiagramNodeIds: [],
          cardError: null,
        }));
        adjustCardCount(1);
        return { ok: true, card: payload.card };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },

    createMediaFromFile: async (file, x, y) => {
      const { token, gardenId, activeBoard } = get();
      if (!token || !gardenId || !activeBoard) return null;
      try {
        const asset = await uploadAsset(token, gardenId, file);
        const kind = mediaKindForFile(file);
        const meta = kindMeta(kind);
        const filename = file.name || asset.filename || undefined;
        return await get().createCard({
          kind,
          body: { text: "", asset_id: asset.id, ...(filename ? { filename } : {}) },
          x,
          y,
          w: meta.defaultW,
          h: meta.defaultH,
        });
      } catch (error) {
        reportCardError(`Couldn't add the media: ${errorMessage(error)}`);
        return null;
      }
    },

    saveVoiceCard: async (blob, durationMs, x, y) => {
      const { token, gardenId, activeBoard } = get();
      if (!token || !gardenId || !activeBoard) return null;
      try {
        const mime = blob.type.split(";")[0]?.trim().toLowerCase() || "audio/webm";
        const filename = `voice-note.${audioExtension(mime)}`;
        const file = new File([blob], filename, { type: mime });
        const asset = await uploadAsset(token, gardenId, file, { durationMs });
        const meta = kindMeta("voice");
        return await get().createCard({
          kind: "voice",
          body: {
            text: "",
            asset_id: asset.id,
            filename: asset.filename ?? filename,
          },
          x,
          y,
          w: meta.defaultW,
          h: meta.defaultH,
        });
      } catch (error) {
        reportCardError(`Couldn't save the voice note: ${errorMessage(error)}`);
        return null;
      }
    },

    patchCardLocal: (cardId, patch) => {
      set((state) => ({
        cards: state.cards.map((card) => (card.id === cardId ? { ...card, ...patch } : card)),
      }));
    },

    saveCardPatch: async (cardId, patch, expectedRev) => {
      return saveCard(cardId, patch, expectedRev, false);
    },

    saveCardText: async (cardId, text, expectedRev) => {
      return saveCard(cardId, { body: { text } }, expectedRev, true);
    },

    deleteCard: async (cardId) => {
      const { token, cards } = get();
      const card = cards.find((item) => item.id === cardId);
      if (!token || !card) return false;
      try {
        await apiRequest<{ ok: boolean; id: string }>(
          token,
          `/api/cards/${encodeURIComponent(cardId)}?expected_rev=${card.rev}`,
          { method: "DELETE" },
        );
        set((state) => ({
          cards: state.cards
            .filter((item) => item.id !== cardId)
            .map((item) => (item.parent_id === cardId ? { ...item, parent_id: null } : item)),
          edges: state.edges.filter((edge) => edge.from_id !== cardId && edge.to_id !== cardId),
          selectedCardId: state.selectedCardId === cardId ? null : state.selectedCardId,
          ...(state.selectedCardId === cardId
            ? { selectedDiagramId: null, selectedDiagramNodeIds: [] }
            : {}),
          cardError: null,
        }));
        adjustCardCount(-1);
        return true;
      } catch (error) {
        reportCardError(`Couldn't delete the card: ${errorMessage(error)}`);
        await resyncActiveBoard();
        return false;
      }
    },

    setCamera: (camera) => set({ camera }),

    saveCamera: async (boardId, camera) => {
      const token = get().token;
      if (!token) return;
      const run = async () => {
        const board =
          get().boards.find((item) => item.id === boardId) ??
          (get().activeBoard?.id === boardId ? get().activeBoard : null);
        if (!board) return;
        try {
          const payload = await apiRequest<{ camera: Camera; rev: number }>(
            token,
            `/api/boards/${encodeURIComponent(boardId)}/camera`,
            { method: "PATCH", body: { camera, expected_rev: board.rev } },
          );
          setBoardRev(boardId, payload.rev);
        } catch (error) {
          if (error instanceof ApiError && error.code === "stale_rev") {
            try {
              const detail = await apiGet<BoardDetailResponse>(
                token,
                `/api/boards/${encodeURIComponent(boardId)}`,
              );
              setBoardRev(boardId, detail.board.rev);
              const retry = await apiRequest<{ camera: Camera; rev: number }>(
                token,
                `/api/boards/${encodeURIComponent(boardId)}/camera`,
                { method: "PATCH", body: { camera, expected_rev: detail.board.rev } },
              );
              setBoardRev(boardId, retry.rev);
              return;
            } catch {
              // Report the original failure below.
            }
          }
          if (get().activeBoard?.id === boardId) {
            reportCardError(`Couldn't save the board camera: ${errorMessage(error)}`);
          }
        }
      };
      const next = cameraSaveChain.then(run, run);
      cameraSaveChain = next.catch(() => {});
      await next;
    },

    handleChangeEvent: (event) => {
      const state = get();
      if (!state.token || event.garden_id !== state.gardenId) return;
      if (event.origin && event.origin === getClientOrigin()) return;
      if (event.actor_kind === "agent" && event.changed.cards.length > 0) {
        highlightAgentCards(event.changed.cards);
      }
      if (event.op === "template.save") {
        void apiGet<{ templates: TemplateSummary[] }>(
          state.token,
          `/api/gardens/${encodeURIComponent(event.garden_id)}/templates`,
        )
          .then((payload) => {
            if (get().gardenId === event.garden_id) set({ templates: payload.templates });
          })
          .catch(() => {});
        return;
      }
      if (event.op === "garden.settings.update") {
        void apiGet<{ settings: GardenSettingsState }>(
          state.token,
          `/api/gardens/${encodeURIComponent(event.garden_id)}/settings`,
        )
          .then((payload) => {
            if (get().gardenId === event.garden_id) set({ gardenSettings: payload.settings });
          })
          .catch(() => {});
        return;
      }
      if (event.op === "board.camera" || event.op === "board.touch") {
        if (typeof event.board_rev === "number" && event.board_id) {
          setBoardRev(event.board_id, event.board_rev);
        }
        if (event.op === "board.touch") scheduleRemoteRefresh(false);
        return;
      }
      const affectsCards =
        event.op.startsWith("cards.") ||
        event.op.startsWith("edges.") ||
        event.op.startsWith("diagrams.") ||
        event.op === "board.patch" ||
        event.op === "revert" ||
        event.op === "undo";
      scheduleRemoteRefresh(affectsCards);
    },

    undoLastChange: async () => {
      const { token, gardenId } = get();
      if (!token || !gardenId) return false;
      try {
        await apiRequest<{ ok: boolean; rev: number; reverted_rev: number }>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/undo`,
          { method: "POST" },
        );
        set({ actionError: null, cardError: null });
        await refreshFromRemote(true);
        return true;
      } catch (error) {
        set({ actionError: errorMessage(error) });
        return false;
      }
    },
  };
});
