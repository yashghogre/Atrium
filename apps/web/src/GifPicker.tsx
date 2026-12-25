import { useEffect, useState } from "react";
import {
  apiBlob,
  apiGet,
  apiRequest,
  type AssetMeta,
  type GifCacheResponse,
  type GifPackItem,
  type GifPackResponse,
  type GifSearchResponse,
  type GifSearchResult,
} from "./api";
import { kindMeta } from "./cardKinds";
import { useAtrium } from "./store";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function useBlobPreview(token: string | null, path: string): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    void (async () => {
      try {
        const blob = await apiBlob(token, path);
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
  }, [token, path]);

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
  const preview = useBlobPreview(
    token,
    `/api/gif-pack/items/${encodeURIComponent(item.id)}/preview`,
  );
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

function AssetGifTile({
  asset,
  token,
  disabled,
  onPick,
}: {
  asset: AssetMeta;
  token: string | null;
  disabled: boolean;
  onPick: () => void;
}) {
  const preview = useBlobPreview(token, `/api/assets/${encodeURIComponent(asset.id)}`);
  const name = asset.filename ?? asset.id.slice(0, 12);
  return (
    <button
      type="button"
      className="gifTile"
      aria-label={`Use GIF asset ${name}`}
      disabled={disabled}
      onClick={onPick}
    >
      <span className="gifThumb">
        {preview ? <img src={preview} alt="" draggable={false} /> : null}
      </span>
      <span className="gifName">{name}</span>
      <span className="gifAssetSize">{sizeLabel(asset.size)}</span>
    </button>
  );
}

export function GifPicker({
  onClose,
  getPlacement,
  onPickAsset,
}: {
  onClose: () => void;
  getPlacement?: (width: number, height: number) => { x: number; y: number };
  /** When set, picks resolve to a cached Asset id for a diagram Decoration instead of adding a Card. */
  onPickAsset?: (assetId: string) => Promise<string | null>;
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
  const [assets, setAssets] = useState<AssetMeta[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const decorationMode = onPickAsset !== undefined;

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
          setPackError(errorText(error));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (!decorationMode || !token || !gardenId) return;
    let cancelled = false;
    setAssetsLoading(true);
    void apiGet<{ assets: AssetMeta[] }>(
      token,
      `/api/gardens/${encodeURIComponent(gardenId)}/assets?mime=image/gif`,
    )
      .then((payload) => {
        if (!cancelled) setAssets(payload.assets);
      })
      .catch((error) => {
        if (!cancelled) setActionError(errorText(error));
      })
      .finally(() => {
        if (!cancelled) setAssetsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [decorationMode, token, gardenId]);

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
      setSearchError(errorText(error));
    } finally {
      setSearching(false);
    }
  }

  async function finishAssetPick(assetId: string): Promise<void> {
    if (!onPickAsset) return;
    setActionError(null);
    const error = await onPickAsset(assetId);
    if (error) setActionError(error);
    else onClose();
  }

  async function pickPack(item: GifPackItem): Promise<void> {
    if (busy || !token || !gardenId) return;
    setBusy(true);
    setActionError(null);
    if (onPickAsset) {
      try {
        const payload = await apiRequest<GifCacheResponse>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/gif-pack/${encodeURIComponent(item.id)}/cache`,
          { method: "POST" },
        );
        await finishAssetPick(payload.asset.id);
      } catch (error) {
        setActionError(errorText(error));
      }
      setBusy(false);
      return;
    }
    if (!getPlacement) {
      setBusy(false);
      return;
    }
    const meta = kindMeta("sticker");
    const position = getPlacement(meta.defaultW, meta.defaultH);
    const error = await addGifFromPack(item.id, position.x, position.y);
    setBusy(false);
    if (error) setActionError(error);
    else onClose();
  }

  async function pickResult(result: GifSearchResult): Promise<void> {
    if (busy || !token || !gardenId) return;
    setBusy(true);
    setActionError(null);
    if (onPickAsset) {
      try {
        const payload = await apiRequest<GifCacheResponse>(
          token,
          `/api/gardens/${encodeURIComponent(gardenId)}/gifs/cache`,
          { method: "POST", body: { source: { id: result.id, url: result.url } } },
        );
        await finishAssetPick(payload.asset.id);
      } catch (error) {
        setActionError(errorText(error));
      }
      setBusy(false);
      return;
    }
    if (!getPlacement) {
      setBusy(false);
      return;
    }
    const meta = kindMeta("gif");
    const position = getPlacement(meta.defaultW, meta.defaultH);
    const error = await addGifFromProvider(
      { id: result.id, url: result.url },
      position.x,
      position.y,
    );
    setBusy(false);
    if (error) setActionError(error);
    else onClose();
  }

  async function pickAsset(asset: AssetMeta): Promise<void> {
    if (busy) return;
    setBusy(true);
    await finishAssetPick(asset.id);
    setBusy(false);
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
            <span className="gifSub">
              {decorationMode
                ? "GIF Decorations from Assets, local pack and online search"
                : "Local pack and online search"}
            </span>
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

          {decorationMode ? (
            <section className="gifSection" aria-label="From Assets">
              <h3>From Assets</h3>
              {assetsLoading ? (
                <p className="gifHint">Loading GIF Assets…</p>
              ) : assets.length > 0 ? (
                <div className="gifGrid">
                  {assets.map((asset) => (
                    <AssetGifTile
                      key={asset.id}
                      asset={asset}
                      token={token}
                      disabled={busy}
                      onPick={() => void pickAsset(asset)}
                    />
                  ))}
                </div>
              ) : (
                <p className="gifHint">No GIF Assets in this Garden yet.</p>
              )}
            </section>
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
