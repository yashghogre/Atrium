import { useEffect, useRef, useState } from "react";
import type { Card } from "./api";
import { isMediaKind, kindMeta } from "./cardKinds";
import { cardAccent } from "./cardStyle";
import { ChartSvg } from "./ChartCard";
import { chartDataFromBody, chartTypeLabel } from "./charts";
import { ConflictBanner } from "./ConflictBanner";
import { DiagramEditor } from "./DiagramEditor";
import { findFrameForCard } from "./frameGeometry";
import { MediaBody } from "./MediaCard";
import { STATUS_LABELS } from "./status";
import { useAtrium } from "./store";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function withContentKeys(values: string[]): Array<{ key: string; value: string }> {
  const counts = new Map<string, number>();
  return values.map((value) => {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    return { key: `${value}\u0000${count}`, value };
  });
}

function splitTableLine(line: string): Array<{ key: string; value: string }> {
  return withContentKeys(line.split("|").map((cell) => cell.trim()));
}

function TableText({ text }: { text: string }) {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  const rows = withContentKeys(lines);
  const header = rows[0];
  if (!header) return null;
  return (
    <table className="tableText" aria-label="Table card content">
      <thead>
        <tr>
          {splitTableLine(header.value).map((cell) => (
            <th key={cell.key}>{cell.value}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.slice(1).map((row) => (
          <tr key={row.key}>
            {splitTableLine(row.value).map((cell) => (
              <td key={cell.key}>{cell.value}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CardText({ kind, text }: { kind: Card["kind"]; text: string }) {
  if (!text) return <span className="cardPlaceholder">Double-click to edit</span>;
  if (kind === "code") {
    return (
      <pre className="codeText">
        <code>{text}</code>
      </pre>
    );
  }
  if (kind === "table") return <TableText text={text} />;
  if (kind === "heading") return <h3 className="headingText">{text}</h3>;
  if (kind === "link") return <p className="cardText linkText">{text}</p>;
  return <p className="cardText">{text}</p>;
}

export function TextCard({ card }: { card: Card }) {
  const meta = kindMeta(card.kind);
  const accent = cardAccent(card.style);
  const media = isMediaKind(card.kind);
  const chart = card.kind === "chart";
  const chartData = chart ? chartDataFromBody(card.body) : null;
  const diagram = card.kind === "diagram";
  const locked = media || chart || diagram;
  const selected = useAtrium((state) => state.selectedCardId === card.id);
  const agentChanged = useAtrium((state) => state.highlightedCardIds.includes(card.id));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(card.body.text ?? "");
  const [conflict, setConflict] = useState(false);
  const editingRef = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const conflictRef = useRef(conflict);
  conflictRef.current = conflict;
  const baseTextRef = useRef(card.body.text ?? "");
  const baseRevRef = useRef(card.rev);
  const savingRef = useRef(false);
  const rootRef = useRef<HTMLElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const stopDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => stopDragRef.current?.();
  }, []);

  useEffect(() => {
    if (!editing) return;
    const editor = editorRef.current;
    if (editor) {
      editor.focus();
      editor.select();
    }
  }, [editing]);

  // Keep the editor honest when the Card changes elsewhere (live WebSocket refresh).
  useEffect(() => {
    if (!editingRef.current) {
      baseTextRef.current = card.body.text ?? "";
      baseRevRef.current = card.rev;
      return;
    }
    if ((card.body.text ?? "") === baseTextRef.current) {
      // No text change yet (for example a status edit): adopt the latest revision.
      baseRevRef.current = card.rev;
      return;
    }
    if (draftRef.current === baseTextRef.current) {
      // The editor had no unsaved text, so adopt the incoming version silently.
      baseTextRef.current = card.body.text ?? "";
      baseRevRef.current = card.rev;
      draftRef.current = card.body.text ?? "";
      setDraft(card.body.text ?? "");
      setConflict(false);
      return;
    }
    // Unsaved text stays in the editor; the banner offers the explicit choice.
    setConflict(true);
  }, [card.body.text, card.rev]);

  function beginEdit(): void {
    if (locked || editingRef.current) return;
    editingRef.current = true;
    baseTextRef.current = card.body.text ?? "";
    baseRevRef.current = card.rev;
    draftRef.current = card.body.text ?? "";
    setDraft(card.body.text ?? "");
    setConflict(false);
    setEditing(true);
  }

  async function commitEdit(): Promise<void> {
    if (!editingRef.current || savingRef.current) return;
    if (conflictRef.current) {
      // Saving before choosing would silently overwrite the other version.
      return;
    }
    const text = draftRef.current;
    if (text === baseTextRef.current) {
      editingRef.current = false;
      setEditing(false);
      setConflict(false);
      return;
    }
    const store = useAtrium.getState();
    savingRef.current = true;
    const ok = await store.saveCardText(card.id, text, baseRevRef.current);
    savingRef.current = false;
    if (!editingRef.current) return;
    if (ok) {
      baseTextRef.current = text;
      editingRef.current = false;
      setEditing(false);
      setConflict(false);
      return;
    }
    const latest = useAtrium.getState().cards.find((item) => item.id === card.id);
    if (latest && latest.body.text !== baseTextRef.current) setConflict(true);
  }

  function cancelEdit(): void {
    editingRef.current = false;
    setEditing(false);
    setConflict(false);
    baseTextRef.current = card.body.text ?? "";
    baseRevRef.current = card.rev;
    draftRef.current = card.body.text ?? "";
    setDraft(card.body.text ?? "");
  }

  function showAgentVersion(): void {
    baseTextRef.current = card.body.text ?? "";
    baseRevRef.current = card.rev;
    draftRef.current = card.body.text ?? "";
    setDraft(card.body.text ?? "");
    setConflict(false);
    editorRef.current?.focus();
  }

  function keepMine(): void {
    baseTextRef.current = card.body.text ?? "";
    baseRevRef.current = card.rev;
    setConflict(false);
    editorRef.current?.focus();
  }

  function onEditorKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      void commitEdit();
    }
  }

  function onPointerDown(event: React.PointerEvent<HTMLElement>): void {
    if (event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest("textarea, input, button, video, audio, iframe, a, [data-card-control]")) {
      return;
    }
    event.stopPropagation();
    const store = useAtrium.getState();
    const wasSelected = store.selectedCardId === card.id;
    const wasEditing = editingRef.current;
    store.selectCard(card.id);
    const startX = event.clientX;
    const startY = event.clientY;
    const origX = card.x;
    const origY = card.y;
    const zoom = store.camera.z || 1;
    let moved = false;

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      stopDragRef.current = null;
    };
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      if (!moved) return;
      useAtrium.getState().patchCardLocal(card.id, {
        x: Math.round(origX + dx / zoom),
        y: Math.round(origY + dy / zoom),
      });
    };
    const onUp = () => {
      cleanup();
      if (moved) {
        const state = useAtrium.getState();
        const latest = state.cards.find((item) => item.id === card.id);
        if (latest) {
          const frameId = findFrameForCard(state.cards, latest);
          const patch = { x: latest.x, y: latest.y } as {
            x: number;
            y: number;
            parent_id?: string | null;
          };
          if ((latest.parent_id ?? null) !== frameId) patch.parent_id = frameId;
          void useAtrium.getState().saveCardPatch(card.id, patch);
        }
      } else if (wasSelected && !wasEditing && !locked) {
        beginEdit();
      }
    };
    stopDragRef.current?.();
    stopDragRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function onDoubleClick(event: React.MouseEvent<HTMLElement>): void {
    if (locked) return;
    const target = event.target as Element;
    if (target.closest("textarea, input, button")) return;
    event.stopPropagation();
    beginEdit();
  }

  function startRotate(event: React.PointerEvent<HTMLButtonElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    useAtrium.getState().selectCard(card.id);
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const startAngle = (Math.atan2(event.clientY - cy, event.clientX - cx) * 180) / Math.PI;
    const startRot = card.rot;

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      stopDragRef.current = null;
    };
    const onMove = (ev: PointerEvent) => {
      const angle = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI;
      let rot = startRot + (angle - startAngle);
      while (rot > 180) rot -= 360;
      while (rot <= -180) rot += 360;
      if (Math.abs(rot) < 2) rot = 0;
      useAtrium.getState().patchCardLocal(card.id, { rot: Math.round(rot * 10) / 10 });
    };
    const onUp = () => {
      cleanup();
      const latest = useAtrium.getState().cards.find((item) => item.id === card.id);
      if (latest) void useAtrium.getState().saveCardPatch(card.id, { rot: latest.rot });
    };
    stopDragRef.current?.();
    stopDragRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function startResize(event: React.PointerEvent<HTMLButtonElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const store = useAtrium.getState();
    store.selectCard(card.id);
    const startX = event.clientX;
    const startY = event.clientY;
    const origW = card.w;
    const origH = card.h;
    const rot = (card.rot * Math.PI) / 180;
    const zoom = store.camera.z || 1;

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      stopDragRef.current = null;
    };
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
      const deltaW = dx * Math.cos(rot) + dy * Math.sin(rot);
      const deltaH = -dx * Math.sin(rot) + dy * Math.cos(rot);
      useAtrium.getState().patchCardLocal(card.id, {
        w: clamp(Math.round(origW + deltaW), meta.minW, 1600),
        h: clamp(Math.round(origH + deltaH), meta.minH, 1600),
      });
    };
    const onUp = () => {
      cleanup();
      const latest = useAtrium.getState().cards.find((item) => item.id === card.id);
      if (latest) {
        void useAtrium.getState().saveCardPatch(card.id, { w: latest.w, h: latest.h });
      }
    };
    stopDragRef.current?.();
    stopDragRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  const labelText = chartData
    ? `${chartTypeLabel(chartData.chartType).toLowerCase()} chart`
    : media
      ? (card.body.text ?? "") || card.body.filename || ""
      : (card.body.text ?? "");
  const editor = (
    <textarea
      ref={editorRef}
      className="cardEditor"
      aria-label={`Edit ${meta.label.toLowerCase()} text`}
      value={draft}
      spellCheck={false}
      onChange={(event) => {
        draftRef.current = event.target.value;
        setDraft(event.target.value);
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onBlur={() => void commitEdit()}
      onKeyDown={onEditorKeyDown}
    />
  );
  const deviceFrame = card.body.frame ?? "phone";

  return (
    <article
      ref={rootRef}
      className={`card card-${card.kind.replace("/", "-")}`}
      style={{
        left: card.x,
        top: card.y,
        width: card.w,
        height: card.h,
        transform: `rotate(${card.rot}deg)`,
        zIndex: selected ? 10000 : card.z + 2,
        borderColor: accent.color ?? undefined,
      }}
      aria-label={`${meta.label} card${labelText ? `: ${labelText}` : ""}`}
      data-card-id={card.id}
      data-accent={accent.id === "default" ? undefined : accent.id}
      data-selected={selected ? "true" : undefined}
      data-agent-changed={agentChanged ? "true" : undefined}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
    >
      {meta.kind !== "heading" ? <div className="cardKicker">{meta.label}</div> : null}
      <div className="cardBody">
        {diagram ? (
          <DiagramEditor card={card} />
        ) : media ? (
          <MediaBody card={card} />
        ) : chartData ? (
          <ChartSvg data={chartData} />
        ) : card.kind === "device" ? (
          <div className={`deviceFrame deviceFrame-${deviceFrame}`} data-device-frame={deviceFrame}>
            <div className="deviceBezel">
              <span className="deviceNotch" aria-hidden="true" />
              <div className="deviceScreen">
                {editing ? editor : <CardText kind={card.kind} text={card.body.text ?? ""} />}
              </div>
            </div>
          </div>
        ) : editing ? (
          editor
        ) : (
          <CardText kind={card.kind} text={card.body.text ?? ""} />
        )}
      </div>
      {editing && conflict ? (
        <ConflictBanner onShowAgent={showAgentVersion} onKeepMine={keepMine} />
      ) : null}
      {card.status || card.tags.length > 0 || card.source_paths.length > 0 ? (
        <div className="cardMeta">
          {card.status ? (
            <span className="cardStatus" data-status={card.status}>
              {STATUS_LABELS[card.status]}
            </span>
          ) : null}
          {card.tags.map((tag) => (
            <span key={tag} className="cardTag">
              #{tag}
            </span>
          ))}
          {card.source_paths[0] ? (
            <span className="cardSource">
              {card.source_paths[0]}
              {card.verified_commit ? ` @ ${card.verified_commit.slice(0, 7)}` : ""}
            </span>
          ) : null}
        </div>
      ) : null}
      {selected ? (
        <>
          <button
            type="button"
            className="handle handle-rotate"
            aria-label="Rotate card"
            title="Drag to rotate"
            data-card-control
            onPointerDown={startRotate}
          />
          <button
            type="button"
            className="handle handle-resize"
            aria-label="Resize card"
            title="Drag to resize"
            data-card-control
            onPointerDown={startResize}
          />
          <button
            type="button"
            className="handle handle-delete"
            aria-label="Delete card"
            title="Delete card"
            data-card-control
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              void useAtrium.getState().deleteCard(card.id);
            }}
          >
            ×
          </button>
        </>
      ) : null}
    </article>
  );
}
