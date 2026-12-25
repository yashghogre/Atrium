import { type ReactNode, useEffect, useState } from "react";
import { type Card, apiBlob } from "./api";
import { useAtrium } from "./store";

interface ObjectUrlState {
  url: string | null;
  mime: string;
  loading: boolean;
  error: boolean;
}

/** Fetch Asset bytes with the daemon token and expose them through a cleaned-up blob URL. */
function useAssetObjectUrl(assetId: string | undefined): ObjectUrlState {
  const token = useAtrium((state) => state.token);
  const [state, setState] = useState<ObjectUrlState>({
    url: null,
    mime: "",
    loading: true,
    error: false,
  });

  useEffect(() => {
    if (!token || !assetId) {
      setState({ url: null, mime: "", loading: false, error: true });
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setState({ url: null, mime: "", loading: true, error: false });
    void (async () => {
      try {
        const blob = await apiBlob(token, `/api/assets/${encodeURIComponent(assetId)}`);
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ url: objectUrl, mime: blob.type, loading: false, error: false });
      } catch {
        if (!cancelled) setState({ url: null, mime: "", loading: false, error: true });
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, assetId]);

  return state;
}

function LoadingOrError({ loading, error }: { loading: boolean; error: boolean }) {
  if (error) {
    return (
      <div className="mediaFallback" role="status">
        Couldn't load media
      </div>
    );
  }
  if (loading) {
    return (
      <div className="mediaFallback" role="status">
        Loading media…
      </div>
    );
  }
  return null;
}

export function MediaBody({ card }: { card: Card }) {
  const { url, mime, loading, error } = useAssetObjectUrl(card.body.asset_id);
  const filename = card.body.filename ?? "";
  const caption = card.body.text ?? "";

  if (card.kind === "file/pdf") {
    const displayName = filename || "File";
    const isPdf = mime === "application/pdf" || /\.pdf$/i.test(filename);
    const kindLabel = isPdf ? "PDF" : "FILE";
    return (
      <div className="fileBody">
        <div className="fileHeader">
          <span className="fileIcon" aria-hidden="true">
            {kindLabel}
          </span>
          <span className="fileName" title={displayName}>
            {displayName}
          </span>
          {url ? (
            <a
              className="fileOpen"
              href={url}
              target="_blank"
              rel="noreferrer"
              data-card-control
              onPointerDown={(event) => event.stopPropagation()}
            >
              Open
            </a>
          ) : null}
        </div>
        {isPdf && url ? (
          <iframe className="pdfPreview" title={`Preview of ${displayName}`} src={url} />
        ) : (
          <div className="fileHint">
            {error
              ? "Couldn't load file"
              : loading
                ? "Loading file…"
                : (mime || "File").replace("application/", "")}
          </div>
        )}
        {caption ? <p className="mediaCaption">{caption}</p> : null}
      </div>
    );
  }

  let preview: ReactNode;
  if (error || loading || !url) {
    preview = <LoadingOrError loading={loading} error={error} />;
  } else if (card.kind === "voice") {
    preview = (
      // biome-ignore lint/a11y/useMediaCaption: voice notes have no caption track and no transcript in v0.1.0
      <audio
        className="mediaAudio"
        src={url}
        controls
        preload="metadata"
        aria-label="Voice note audio"
        data-card-control
      />
    );
  } else if (card.kind === "video") {
    // biome-ignore lint/a11y/useMediaCaption: user-uploaded videos have no caption track in v0.1.0
    preview = <video className="mediaVideo" src={url} controls preload="metadata" />;
  } else {
    const alt =
      caption ||
      filename ||
      (card.kind === "gif" ? "GIF" : card.kind === "sticker" ? "Sticker" : "Image");
    preview = <img className="mediaImage" src={url} alt={alt} draggable={false} />;
  }

  return (
    <div className="mediaBody">
      <div className="mediaFrame">{preview}</div>
      {caption ? <p className="mediaCaption">{caption}</p> : null}
    </div>
  );
}
