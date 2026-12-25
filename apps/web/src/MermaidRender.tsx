import mermaid from "mermaid";
import { useEffect, useRef, useState } from "react";

let renderCounter = 0;

mermaid.initialize({
  startOnLoad: false,
  theme: "dark",
  securityLevel: "strict",
});

/** Render imported read-only Mermaid source as an offline dark-theme SVG. */
export function MermaidRender({
  source,
  diagramId,
  diagramType,
}: {
  source: string;
  diagramId: string;
  diagramType: string;
}) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const renderIdRef = useRef("");
  if (!renderIdRef.current) {
    renderCounter += 1;
    renderIdRef.current = `atrium-mermaid-${diagramId.replace(/[^A-Za-z0-9_-]/g, "")}-${renderCounter}`;
  }

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSvg(null);
    mermaid.render(renderIdRef.current, source).then(
      (result) => {
        if (!cancelled) setSvg(result.svg);
      },
      (renderError: unknown) => {
        if (cancelled) return;
        const message = renderError instanceof Error ? renderError.message : String(renderError);
        setError(message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source]);

  return (
    <div
      className="diagramCanvas mermaidRenderWrap"
      data-mermaid-type={diagramType}
      data-mermaid-svg={svg ? "rendered" : undefined}
    >
      {error ? (
        <div className="diagramError mermaidRenderError" role="alert">
          Couldn&#39;t render this {diagramType} diagram: {error}
        </div>
      ) : svg ? (
        <div
          className="mermaidRender"
          role="img"
          aria-label={`${diagramType} diagram`}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: Mermaid renders sanitized SVG with securityLevel strict
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="diagramLoading" role="status">
          Rendering {diagramType} diagram…
        </div>
      )}
    </div>
  );
}
