import { useEffect, useMemo, useRef, useState } from "react";
import { apiGet, type CardKind, type CardStatus } from "./api";
import { kindMeta } from "./cardKinds";
import { STATUS_LABELS } from "./status";
import { useAtrium } from "./store";

interface SearchResultItem {
  kind: "board" | "card";
  id: string;
  board_id: string;
  board_title: string;
  board_space: string;
  card_kind: string | null;
  status: CardStatus | null;
  tags: string[];
  snippet: string;
}

interface SearchResponseData {
  garden_id: string;
  query: string;
  counts: { boards: number; cards: number; total: number };
  results: SearchResultItem[];
}

interface FlatOption {
  key: string;
  type: "board" | "card";
  result: SearchResultItem;
}

interface CardGroup {
  boardId: string;
  boardTitle: string;
  items: FlatOption[];
}

const EMPTY_COUNTS = { boards: 0, cards: 0, total: 0 };
const SEARCH_DEBOUNCE_MS = 120;
const HIGHLIGHT_MS = 1800;

let highlightTimer: number | null = null;
let highlightFrame = 0;
let highlightElement: HTMLElement | null = null;

/** Briefly ring the Card element on the board after jumping to a search result. */
function highlightCard(cardId: string): void {
  if (highlightTimer !== null) window.clearTimeout(highlightTimer);
  if (highlightFrame !== 0) window.cancelAnimationFrame(highlightFrame);
  highlightElement?.removeAttribute("data-search-hit");
  highlightElement = null;
  highlightTimer = null;

  let attempts = 0;
  const apply = () => {
    const element = document.querySelector<HTMLElement>(`[data-card-id="${cardId}"]`);
    if (!element) {
      attempts += 1;
      if (attempts < 30) highlightFrame = window.requestAnimationFrame(apply);
      return;
    }
    highlightElement = element;
    element.setAttribute("data-search-hit", "true");
    highlightTimer = window.setTimeout(() => {
      element.removeAttribute("data-search-hit");
      if (highlightElement === element) highlightElement = null;
      highlightTimer = null;
    }, HIGHLIGHT_MS);
  };
  highlightFrame = window.requestAnimationFrame(() => {
    highlightFrame = window.requestAnimationFrame(apply);
  });
}

function spaceLabel(space: string): string {
  return space ? space.charAt(0).toUpperCase() + space.slice(1) : "";
}

function cardKindLabel(kind: string): string {
  const meta = kindMeta(kind as CardKind);
  return meta.kind === kind ? meta.label : kind;
}

function queryTerms(query: string): string[] {
  const matches = query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return [...new Set(matches)];
}

function HighlightedSnippet({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0 || text.length === 0) return <>{text}</>;
  const escaped = terms
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .filter((term) => term.length > 0);
  if (escaped.length === 0) return <>{text}</>;
  const pattern = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(pattern);
  const nodes: Array<{ key: string; mark: boolean; text: string }> = [];
  let offset = 0;
  for (const [index, part] of parts.entries()) {
    nodes.push({ key: `${offset}:${part}`, mark: index % 2 === 1, text: part });
    offset += part.length;
  }
  return (
    <>
      {nodes.map((node) =>
        node.mark ? (
          <mark key={node.key} className="searchMark">
            {node.text}
          </mark>
        ) : (
          <span key={node.key}>{node.text}</span>
        ),
      )}
    </>
  );
}

async function openCardResult(result: SearchResultItem): Promise<void> {
  const store = useAtrium.getState();
  await store.selectBoard(result.board_id);
  const afterBoard = useAtrium.getState();
  if (afterBoard.activeBoard?.id !== result.board_id) return;
  const card = afterBoard.cards.find((item) => item.id === result.id);
  if (!card) return;
  afterBoard.selectCard(card.id);

  const canvas = document.querySelector(".canvas");
  const rect = canvas?.getBoundingClientRect();
  const width = rect?.width ?? window.innerWidth;
  const height = rect?.height ?? window.innerHeight;
  // Keep the centred Card clear of the slide-in inspector on the right.
  const inspectorInset = width > 760 ? 300 : 0;
  const targetX = (width - inspectorInset) / 2;
  const targetY = height / 2;
  const zoom = afterBoard.camera.z || 1;
  const camera = {
    x: targetX - (card.x + card.w / 2) * zoom,
    y: targetY - (card.y + card.h / 2) * zoom,
    z: zoom,
  };
  afterBoard.setCamera(camera);
  void afterBoard.saveCamera(result.board_id, camera);
  highlightCard(card.id);
}

/** Current-Garden command palette opened by the visible Search button, Meta+K or Ctrl+K. */
export function SearchPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const token = useAtrium((state) => state.token);
  const gardenId = useAtrium((state) => state.gardenId);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [counts, setCounts] = useState(EMPTY_COUNTS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const trimmed = query.trim();
  const terms = useMemo(() => queryTerms(trimmed), [trimmed]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "k") return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
          return;
        }
      }
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        onOpenChange(true);
      } else {
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setResults([]);
    setCounts(EMPTY_COUNTS);
    setLoading(false);
    setError(null);
    setActiveIndex(0);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(focusTimer);
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!gardenId) return;
    setQuery("");
    setResults([]);
    setCounts(EMPTY_COUNTS);
    setError(null);
    setActiveIndex(0);
  }, [gardenId]);

  useEffect(() => {
    if (!open) return;
    if (!token || !gardenId || trimmed.length === 0) {
      setResults([]);
      setCounts(EMPTY_COUNTS);
      setLoading(false);
      setError(null);
      setActiveIndex(0);
      return;
    }
    let cancelled = false;
    setResults([]);
    setCounts(EMPTY_COUNTS);
    setLoading(true);
    setError(null);
    setActiveIndex(0);
    const timer = window.setTimeout(async () => {
      try {
        const payload = await apiGet<SearchResponseData>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/search?q=${encodeURIComponent(trimmed)}&limit=20`,
        );
        if (cancelled) return;
        setResults(payload.results);
        setCounts(payload.counts);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setResults([]);
        setCounts(EMPTY_COUNTS);
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, token, gardenId, trimmed]);

  const { boardOptions, cardGroups, options, optionIndex } = useMemo(() => {
    const boards: FlatOption[] = [];
    const groups: CardGroup[] = [];
    for (const result of results) {
      if (result.kind === "board") {
        boards.push({ key: `board:${result.id}`, type: "board", result });
      } else {
        let group = groups.find((item) => item.boardId === result.board_id);
        if (!group) {
          group = {
            boardId: result.board_id,
            boardTitle: result.board_title,
            items: [],
          };
          groups.push(group);
        }
        group.items.push({ key: `card:${result.id}`, type: "card", result });
      }
    }
    const flat = [...boards, ...groups.flatMap((group) => group.items)];
    return {
      boardOptions: boards,
      cardGroups: groups,
      options: flat,
      optionIndex: new Map(flat.map((option, index) => [option.key, index])),
    };
  }, [results]);

  function choose(option: FlatOption): void {
    onOpenChange(false);
    if (option.type === "board") {
      void useAtrium.getState().selectBoard(option.result.id);
      return;
    }
    void openCardResult(option.result);
  }

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown") {
      if (options.length === 0) return;
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % options.length);
      return;
    }
    if (event.key === "ArrowUp") {
      if (options.length === 0) return;
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + options.length) % options.length);
      return;
    }
    if (event.key === "Enter") {
      const active = options[Math.min(activeIndex, options.length - 1)];
      if (!active) return;
      event.preventDefault();
      choose(active);
    }
  }

  if (!open) return null;

  const hasQuery = trimmed.length > 0;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dark backdrop closes the search palette
    <div
      className="searchOverlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false);
      }}
    >
      <section
        className="searchPalette"
        role="dialog"
        aria-modal="true"
        aria-label="Search this Garden"
      >
        <header className="searchHead">
          <span className="searchIcon" aria-hidden="true">
            ⌕
          </span>
          <input
            ref={inputRef}
            className="searchInput"
            type="text"
            role="combobox"
            aria-expanded={true}
            aria-controls="search-results"
            aria-activedescendant={options.length > 0 ? `search-option-${activeIndex}` : undefined}
            aria-autocomplete="list"
            aria-label="Search current Garden"
            placeholder="Search Boards, Cards, statuses and tags…"
            value={query}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
          />
          <kbd className="searchKbd">Esc</kbd>
        </header>
        <div className="searchBody" id="search-results" role="listbox" aria-label="Search results">
          {!hasQuery ? (
            <p className="searchHint">Search Boards, Cards, statuses and tags in this Garden.</p>
          ) : error ? (
            <p className="searchError" role="alert">
              {error}
            </p>
          ) : options.length === 0 ? (
            <p className="searchHint">
              {loading ? "Searching…" : `No matches for “${trimmed}” in this Garden.`}
            </p>
          ) : (
            <>
              {boardOptions.length > 0 ? (
                <fieldset className="searchGroup" aria-label="Boards">
                  <div className="searchGroupHeading" aria-hidden="true">
                    Boards
                  </div>
                  {boardOptions.map((option) => {
                    const index = optionIndex.get(option.key) ?? 0;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        id={`search-option-${index}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={index === activeIndex}
                        className="searchOption"
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => choose(option)}
                      >
                        <span className="searchOptionTitle">{option.result.board_title}</span>
                        <span className="searchOptionMeta">
                          <span>Board</span>
                          <span>{spaceLabel(option.result.board_space)}</span>
                        </span>
                      </button>
                    );
                  })}
                </fieldset>
              ) : null}
              {cardGroups.map((group) => (
                <fieldset
                  key={group.boardId}
                  className="searchGroup"
                  aria-label={`Cards on board ${group.boardTitle}`}
                >
                  <div className="searchGroupHeading" aria-hidden="true">
                    {group.boardTitle}
                  </div>
                  {group.items.map((option) => {
                    const result = option.result;
                    const index = optionIndex.get(option.key) ?? 0;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        id={`search-option-${index}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={index === activeIndex}
                        className="searchOption"
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => choose(option)}
                      >
                        <span className="searchOptionSnippet">
                          <HighlightedSnippet text={result.snippet} terms={terms} />
                        </span>
                        <span className="searchOptionMeta">
                          <span>{result.card_kind ? cardKindLabel(result.card_kind) : "Card"}</span>
                          {result.status ? (
                            <span className="searchStatus" data-status={result.status}>
                              {STATUS_LABELS[result.status]}
                            </span>
                          ) : null}
                          {result.tags.map((tag) => (
                            <span key={tag} className="searchTag">
                              #{tag}
                            </span>
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </fieldset>
              ))}
            </>
          )}
        </div>
        <footer className="searchFoot">
          <span>↑↓ move · Enter open · Esc close</span>
          {hasQuery && counts.total > 0 ? (
            <span>
              {counts.total} {counts.total === 1 ? "match" : "matches"}
            </span>
          ) : null}
        </footer>
      </section>
    </div>
  );
}
