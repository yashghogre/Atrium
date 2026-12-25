import { useEffect, useState } from "react";
import {
  apiBlob,
  apiGet,
  type GifPackItem,
  type GifPackResponse,
  type GifSearchResponse,
  type GifSearchResult,
} from "./api";
import { kindMeta } from "./cardKinds";
import { useAtrium } from "./store";

function usePackPreview(token: string | null, itemId: string): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    void (async () => {
      try {
        const blob = await apiBlob(
          token,
          `/api/gif-pack/items/${encodeURIComponent(itemId)}/preview`,
        );
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      } catch {
        if (!cancelled) setUrl(null);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, itemId]);

  return url;
}

function PackTile({
  item,
  token,
  disabled,
  onPick,
}: {
  item: GifPackItem;
  token: string | null;
  disabled: boolean;
  onPick: () => void;
}) {
  const preview = usePackPreview(token, item.id);
  return (
    <button
      type="button"
      className="gifTile"
      aria-label={`Add ${item.name} from the local pack`}
      title={item.tags.map((tag) => `#${tag}`).join(" ")}
      disabled={disabled}
      onClick={onPick}
    >
      <span className="gifThumb">
        {preview ? <img src={preview} alt="" draggable={false} /> : null}
      </span>
      <span className="gifName">{item.name}</span>
    </button>
  );
}

export function GifPicker({
  onClose,
  getPlacement,
}: {
  onClose: () => void;
  getPlacement: (width: number, height: number) => { x: number; y: number };
}) {
  const token = useAtrium((state) => state.token);
  const gardenId = useAtrium((state) => state.gardenId);
  const settings = useAtrium((state) => state.settings);
  const settingsLoaded = useAtrium((state) => state.settingsLoaded);
  const loadSettings = useAtrium((state) => state.loadSettings);
  const addGifFromPack = useAtrium((state) => state.addGifFromPack);
  const addGifFromProvider = useAtrium((state) => state.addGifFromProvider);

  const [packEnabled, setPackEnabled] = useState(false);
  const [packItems, setPackItems] = useState<GifPackItem[]>([]);
  const [packError, setPackError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GifSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchedFor, setSearchedFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void (async () => {
      try {
        const payload = await apiGet<GifPackResponse>(token, "/api/gif-pack");
        if (cancelled) return;
        setPackEnabled(payload.enabled);
        setPackItems(payload.items);
        setPackError(null);
      } catch (error) {
        if (!cancelled) {
          setPackError(error instanceof Error ? error.message : String(error));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const configured = settings.gifProvider.configured;

  async function runSearch(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!token || !gardenId) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchError("Enter a search term.");
      return;
    }
    setSearching(true);
    setSearchError(null);
    setActionError(null);
    setSearchedFor(trimmed);
    try {
      const params = new URLSearchParams({ query: trimmed, limit: "12" });
      const payload = await apiGet<GifSearchResponse>(
        token,
        `/api/gardens/${encodeURIComponent(gardenId)}/gifs/search?${params.toString()}`,
      );
      setResults(payload.results);
    } catch (error) {
      setResults([]);
      setSearchError(error instanceof Error ? error.message : String(error));
    } finally {
      setSearching(false);
    }
  }

  async function pickPack(item: GifPackItem): Promise<void> {
    if (busy) return;
    const meta = kindMeta("gif");
    const position = getPlacement(meta.defaultW, meta.defaultH);
    setBusy(true);
    setActionError(null);
    const error = await addGifFromPack(item.id, position.x, position.y);
    setBusy(false);
    if (error) setActionError(error);
    else onClose();
  }

  async function pickResult(result: GifSearchResult): Promise<void> {
    if (busy) return;
    const meta = kindMeta("gif");
    const position = getPlacement(meta.defaultW, meta.defaultH);
    setBusy(true);
    setActionError(null);
    const error = await addGifFromProvider(
      { id: result.id, url: result.url },
      position.x,
      position.y,
    );
    setBusy(false);
    if (error) setActionError(error);
    else onClose();
  }

  return (
    <div
      className="gifScrim"
      role="presentation"
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="gifPicker"
        role="dialog"
        aria-modal="true"
        aria-label="GIF picker"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <header className="gifHead">
          <div>
            <h2 className="gifTitle">GIF picker</h2>
            <span className="gifSub">Local pack and online search</span>
          </div>
          <button
            type="button"
            className="inspectorClose"
            aria-label="Close GIF picker"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="gifBody">
          {packError ? (
            <p className="gifError" role="alert">
              {packError}
            </p>
          ) : null}

          <section className="gifSection" aria-label="Local pack">
            <h3>Local pack</h3>
            {packEnabled ? (
              <div className="gifGrid">
                {packItems.map((item) => (
                  <PackTile
                    key={item.id}
                    item={item}
                    token={token}
                    disabled={busy}
                    onPick={() => void pickPack(item)}
                  />
                ))}
              </div>
            ) : (
              <p className="gifHint">
                The local GIF pack is off. Turn it on in Settings to add stickers and GIFs here.
              </p>
            )}
          </section>

          <section className="gifSection" aria-label="Online search">
            <h3>Online search</h3>
            {!settingsLoaded ? (
              <p className="gifHint">Checking GIF settings…</p>
            ) : configured ? (
              <>
                <form className="gifSearchForm" onSubmit={(event) => void runSearch(event)}>
                  <input
                    type="search"
                    className="gifSearchInput"
                    aria-label="Search GIFs"
                    placeholder="Search Giphy GIFs"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <button type="submit" className="settingsPrimary" disabled={searching}>
                    Search
                  </button>
                </form>
                {searching ? <p className="gifHint">Searching Giphy…</p> : null}
                {searchError ? (
                  <p className="gifError" role="alert">
                    {searchError}
                  </p>
                ) : null}
                {!searching && !searchError && searchedFor && results.length === 0 ? (
                  <p className="gifHint">No GIFs found for “{searchedFor}”.</p>
                ) : null}
                {results.length > 0 ? (
                  <div className="gifGrid">
                    {results.map((result) => (
                      <button
                        key={result.id}
                        type="button"
                        className="gifTile"
                        aria-label={`Add GIF: ${result.title}`}
                        disabled={busy}
                        onClick={() => void pickResult(result)}
                      >
                        <span className="gifThumb">
                          <img src={result.previewUrl} alt="" loading="lazy" />
                        </span>
                        <span className="gifName">{result.title}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </>
            ) : (
              <p className="gifPrompt">Add a Giphy API key in Settings to search online GIFs.</p>
            )}
          </section>

          {actionError ? (
            <p className="gifError" role="alert">
              {actionError}
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
