import { useEffect, useState } from "react";

interface MermaidImportDialogProps {
  onClose: () => void;
  /** Returns an error message, or null when the diagram was imported. */
  onSubmit: (input: { source: string; title: string }) => Promise<string | null>;
}

/** Import Mermaid text as a new Diagram Card on the active Board. */
export function MermaidImportDialog({ onClose, onSubmit }: MermaidImportDialogProps) {
  const [title, setTitle] = useState("");
  const [source, setSource] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function submit(): Promise<void> {
    if (busy) return;
    if (source.trim().length === 0) {
      setError("Paste Mermaid source to import.");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await onSubmit({ source, title });
    setBusy(false);
    if (result) {
      setError(result);
      return;
    }
    onClose();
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
        className="gifPicker mermaidImportDialog"
        role="dialog"
        aria-modal="true"
        aria-label="Import Mermaid"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <header className="gifHead">
          <div>
            <h2 className="gifTitle">Import Mermaid</h2>
            <span className="gifSub">
              Flowchart, architecture, sequence, ER, class or BPMN source
            </span>
          </div>
          <button
            type="button"
            className="inspectorClose"
            aria-label="Close Mermaid import"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <form
          className="gifBody mermaidImportForm"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="settingsField">
            <span>Title</span>
            <input
              aria-label="Diagram title"
              value={title}
              placeholder="Untitled diagram"
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="settingsField">
            <span>Mermaid source</span>
            <textarea
              aria-label="Mermaid source"
              rows={10}
              value={source}
              spellCheck={false}
              placeholder={'flowchart TB\n  a["Start"] --> b["Done"]'}
              onChange={(event) => setSource(event.target.value)}
            />
          </label>
          {error ? (
            <p className="gifError" role="alert">
              {error}
            </p>
          ) : null}
          <div className="settingsActions">
            <button type="submit" className="settingsPrimary" disabled={busy}>
              {busy ? "Importing…" : "Import"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
