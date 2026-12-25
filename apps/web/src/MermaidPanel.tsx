import { useEffect, useState } from "react";

interface MermaidPanelProps {
  source: string;
  readOnly: boolean;
  onApply?: (source: string) => Promise<string | null>;
  onClose: () => void;
}

/** `<>` Mermaid panel: view + Copy, or Edit the source and Apply it to the graph. */
export function MermaidPanel({ source, readOnly, onApply, onClose }: MermaidPanelProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(source);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!editing) {
      setDraft(source);
      setError(null);
    }
  }, [source, editing]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copySource(): Promise<void> {
    setError(null);
    try {
      await navigator.clipboard.writeText(editing ? draft : source);
      setCopied(true);
    } catch (copyError) {
      const message = copyError instanceof Error ? copyError.message : String(copyError);
      setError(`Couldn't copy the Mermaid source: ${message}`);
    }
  }

  async function applySource(): Promise<void> {
    if (!onApply || applying) return;
    setApplying(true);
    setError(null);
    const result = await onApply(draft);
    setApplying(false);
    if (result) {
      setError(result);
      return;
    }
    setEditing(false);
  }

  function startEditing(): void {
    setDraft(source);
    setError(null);
    setEditing(true);
  }

  function cancelEditing(): void {
    setDraft(source);
    setError(null);
    setEditing(false);
  }

  return (
    <section
      className="diagramMermaidPanel"
      aria-label="Mermaid panel"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="mermaidPanelBar">
        <span className="mermaidPanelTitle">Mermaid</span>
        <button
          type="button"
          className="diagramTool"
          aria-label="Copy Mermaid"
          onClick={() => void copySource()}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        {!readOnly && !editing ? (
          <button
            type="button"
            className="diagramTool"
            aria-label="Edit Mermaid"
            onClick={startEditing}
          >
            Edit
          </button>
        ) : null}
        {editing ? (
          <>
            <button
              type="button"
              className="diagramTool"
              aria-label="Apply Mermaid"
              disabled={applying}
              onClick={() => void applySource()}
            >
              {applying ? "Applying…" : "Apply"}
            </button>
            <button
              type="button"
              className="diagramTool"
              aria-label="Cancel Mermaid edit"
              onClick={cancelEditing}
            >
              Cancel
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="diagramTool"
          aria-label="Close Mermaid panel"
          onClick={onClose}
        >
          Close
        </button>
      </div>
      {error ? (
        <div className="diagramError mermaidPanelError" role="alert">
          {error}
        </div>
      ) : null}
      {editing ? (
        <textarea
          className="mermaidPanelText"
          aria-label="Mermaid source"
          value={draft}
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value);
            setCopied(false);
          }}
        />
      ) : (
        <section className="mermaidPanelPre" aria-label="Mermaid source">
          <pre className="mermaidPanelCode">{source}</pre>
        </section>
      )}
    </section>
  );
}
