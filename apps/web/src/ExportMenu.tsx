import { useEffect, useRef, useState } from "react";
import { apiDownload } from "./api";
import { useAtrium } from "./store";

type ExportScope = "board" | "garden";

interface FormatOption {
  format: string;
  label: string;
  hint: string;
  fallback: string;
}

const FORMATS: FormatOption[] = [
  { format: "png", label: "PNG", hint: "image", fallback: "png" },
  { format: "svg", label: "SVG", hint: "image", fallback: "svg" },
  { format: "pdf", label: "PDF", hint: "document", fallback: "pdf" },
  { format: "md", label: "Markdown", hint: "snapshot", fallback: "md" },
  { format: "canvas", label: "JSON Canvas", hint: ".canvas", fallback: "canvas" },
  { format: "mmd", label: "Mermaid (.mmd)", hint: "zip", fallback: "mmd.zip" },
  { format: "excalidraw", label: "Excalidraw", hint: ".excalidraw", fallback: "excalidraw" },
  { format: "drawio", label: "draw.io", hint: "editable shapes", fallback: "drawio" },
  { format: "vsdx", label: "Visio", hint: "rendered images", fallback: "vsdx" },
  { format: "pptx", label: "PowerPoint", hint: "rendered images", fallback: "pptx" },
];

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Export menu in the top bar: download the active Board or the whole Garden read-only. */
export function ExportMenu() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  async function runExport(scope: ExportScope, option: FormatOption): Promise<void> {
    if (busy) return;
    const state = useAtrium.getState();
    const token = state.token;
    const boardId = state.activeBoard?.id;
    const gardenId = state.gardenId;
    if (!token) {
      setError("The daemon token is not available.");
      return;
    }
    if (scope === "board" && !boardId) {
      setError("Open a Board before exporting it.");
      return;
    }
    if (!gardenId) {
      setError("No Garden is selected.");
      return;
    }
    const path =
      scope === "board"
        ? `/api/boards/${encodeURIComponent(boardId as string)}/export/${option.format}`
        : `/api/gardens/${encodeURIComponent(gardenId)}/export/${option.format}`;
    setBusy(true);
    setError(null);
    try {
      const { blob, filename } = await apiDownload(
        token,
        path,
        `atrium-${scope}.${option.fallback}`,
      );
      triggerBlobDownload(blob, filename);
      setOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  const renderGroup = (scope: ExportScope, heading: string) => (
    <div>
      <div className="exportHead" role="presentation">
        {heading}
      </div>
      {FORMATS.map((option) => (
        <button
          key={`${scope}-${option.format}`}
          type="button"
          role="menuitem"
          className="exportItem"
          aria-label={`Export ${scope} as ${option.label}`}
          onClick={() => void runExport(scope, option)}
        >
          <b>{option.label}</b>
          <span>{option.hint}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className="exportWrap" ref={wrapRef}>
      <button
        type="button"
        className="exportTrigger"
        aria-label="Export"
        title="Export this Board or the whole Garden"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setError(null);
          setOpen((value) => !value);
        }}
      >
        <span aria-hidden="true">⇩</span> Export
      </button>
      {open ? (
        <div className="exportMenu" role="menu" aria-label="Export">
          {error ? (
            <p className="exportError" role="alert">
              {error}
            </p>
          ) : null}
          {renderGroup("board", "This board")}
          <hr className="exportDivider" />
          {renderGroup("garden", "Whole garden")}
        </div>
      ) : null}
    </div>
  );
}
