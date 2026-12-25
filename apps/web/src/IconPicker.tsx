import { useEffect, useRef, useState } from "react";
import { apiGet, apiRequest, type IconData, type IconSearchResult } from "./api";

interface IconPickerProps {
  token: string;
  gardenId: string;
  onPick: (icon: IconData) => void;
  onClose: () => void;
}

interface IconSearchResponse {
  query: string;
  icons: IconSearchResult[];
}

interface CustomIconResponse {
  icon: {
    id: string;
    name: string;
    icon: string;
    source: "custom";
    svg: string;
    viewBox: string;
    body: string;
    createdAt: string;
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function IconPicker({ token, gardenId, onPick, onClose }: IconPickerProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<IconSearchResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const seq = ++searchSeq.current;
    setLoading(true);
    apiGet<IconSearchResponse>(
      token,
      `/api/gardens/${encodeURIComponent(gardenId)}/icons?q=${encodeURIComponent(query)}&limit=60`,
    )
      .then((payload) => {
        if (cancelled || seq !== searchSeq.current) return;
        setResults(payload.icons);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled || seq !== searchSeq.current) return;
        setError(errorText(err));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, gardenId, query]);

  async function uploadFile(file: File): Promise<void> {
    setUploading(true);
    setError(null);
    try {
      const svg = await file.text();
      const baseName = file.name.replace(/\.svg$/i, "").trim() || "Custom icon";
      const payload = await apiRequest<CustomIconResponse>(
        token,
        `/api/gardens/${encodeURIComponent(gardenId)}/icons`,
        { method: "POST", body: { name: baseName, svg } },
      );
      const created = payload.icon;
      onPick({
        name: created.icon,
        label: created.name,
        body: created.body,
        viewBox: created.viewBox,
        source: "custom",
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="iconPicker" role="dialog" aria-label="Icon picker">
      <div className="iconPickerHeader">
        <input
          className="iconPickerSearch"
          type="search"
          aria-label="Search icons"
          placeholder="Search icons (postgres, docker, cloud…)"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            }
          }}
        />
        <button
          type="button"
          className="diagramTool"
          aria-label="Close icon picker"
          onClick={onClose}
        >
          Close
        </button>
      </div>
      <div className="iconPickerResults">
        {loading ? <div className="iconPickerEmpty">Searching icons…</div> : null}
        {!loading && results.length === 0 ? (
          <div className="iconPickerEmpty">No icons match.</div>
        ) : null}
        {results.map((icon) => (
          <button
            key={icon.name}
            type="button"
            className="iconOption"
            aria-label={`Use icon ${icon.label}`}
            title={icon.name}
            onClick={() => onPick(icon)}
          >
            <span className="iconOptionPreview" aria-hidden="true">
              <svg
                viewBox={icon.viewBox || "0 0 24 24"}
                width="24"
                height="24"
                // biome-ignore lint/security/noDangerouslySetInnerHtml: catalog and sanitized custom icon markup
                dangerouslySetInnerHTML={{ __html: icon.body }}
              />
            </span>
            <span className="iconOptionMeta">
              <span className="iconOptionLabel">{icon.label}</span>
              <span className="iconOptionName">{icon.name}</span>
            </span>
          </button>
        ))}
      </div>
      <label className="iconUpload">
        <span>Upload custom SVG</span>
        <input
          type="file"
          accept=".svg,image/svg+xml"
          aria-label="Upload custom SVG"
          disabled={uploading}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void uploadFile(file);
          }}
        />
      </label>
      {uploading ? <div className="iconPickerEmpty">Uploading custom icon…</div> : null}
      {error ? (
        <div className="diagramError" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
