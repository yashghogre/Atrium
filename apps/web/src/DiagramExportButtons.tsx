import { useState } from "react";
import { apiDownload } from "./api";
import { triggerBlobDownload } from "./ExportMenu";

const DIAGRAM_FORMATS = [
  { format: "drawio", label: "draw.io", fallback: "drawio" },
  { format: "vsdx", label: "Visio", fallback: "vsdx" },
  { format: "pptx", label: "PowerPoint", fallback: "pptx" },
];

/** Download the current Diagram read-only as draw.io XML or rendered-image Office files. */
export function DiagramExportButtons({
  token,
  diagramId,
}: {
  token: string | null;
  diagramId: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runExport(format: string, fallback: string): Promise<void> {
    if (!token || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { blob, filename } = await apiDownload(
        token,
        `/api/diagrams/${encodeURIComponent(diagramId)}/export/${format}`,
        `atrium-diagram.${fallback}`,
      );
      triggerBlobDownload(blob, filename);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="diagramExport" aria-label="Export diagram">
      {DIAGRAM_FORMATS.map((option) => (
        <button
          key={option.format}
          type="button"
          className="diagramTool"
          aria-label={`Export diagram as ${option.label}`}
          disabled={!token || busy}
          onClick={() => void runExport(option.format, option.fallback)}
        >
          ⇩ {option.label}
        </button>
      ))}
      {error ? (
        <span className="exportError" role="alert">
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}
