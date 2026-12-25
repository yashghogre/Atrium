import { useEffect, useRef, useState } from "react";
import type { Card } from "./api";
import { kindMeta } from "./cardKinds";
import { ConflictBanner } from "./ConflictBanner";
import { statusForColumnTitle } from "./status";
import { useAtrium } from "./store";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function FrameCard({ card }: { card: Card }) {
  const meta = kindMeta("frame");
  const cards = useAtrium((state) => state.cards);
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
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const stopDragRef = useRef<(() => void) | null>(null);

  const title = (card.body.text ?? "").trim();
  const displayTitle = title || "Frame";
  const columnStatus = statusForColumnTitle(title);
  const count = columnStatus
    ? cards.filter((item) => item.status === columnStatus).length
    : cards.filter((item) => item.parent_id === card.id).length;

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

  useEffect(() => {
    if (!editingRef.current) {
      baseTextRef.current = card.body.text ?? "";
      baseRevRef.current = card.rev;
      return;
    }
    if ((card.body.text ?? "") === baseTextRef.current) {
      baseRevRef.current = card.rev;
      return;
    }
    if (draftRef.current === baseTextRef.current) {
      baseTextRef.current = card.body.text ?? "";
      baseRevRef.current = card.rev;
      draftRef.current = card.body.text ?? "";
      setDraft(card.body.text ?? "");
      setConflict(false);
      return;
    }
    setConflict(true);
  }, [card.body.text, card.rev]);

  function beginEdit(): void {
    if (editingRef.current) return;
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
    if (conflictRef.current) return;
    const text = draftRef.current;
    if (text === baseTextRef.current) {
      editingRef.current = false;
      setEditing(false);
      setConflict(false);
      return;
    }
    savingRef.current = true;
    const ok = await useAtrium.getState().saveCardText(card.id, text, baseRevRef.current);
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
    if (target.closest("textarea, input, button, [data-card-control]")) return;
    event.stopPropagation();
    const store = useAtrium.getState();
    store.selectCard(card.id);
    const startX = event.clientX;
    const startY = event.clientY;
    const origX = card.x;
    const origY = card.y;
    const zoom = store.camera.z || 1;
    const members = store.cards
      .filter((item) => item.parent_id === card.id)
      .map((item) => ({ id: item.id, x: item.x, y: item.y }));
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
      const dxw = Math.round(dx / zoom);
      const dyw = Math.round(dy / zoom);
      const state = useAtrium.getState();
      state.patchCardLocal(card.id, { x: origX + dxw, y: origY + dyw });
      for (const member of members) {
        state.patchCardLocal(member.id, { x: member.x + dxw, y: member.y + dyw });
      }
    };
    const onUp = () => {
      cleanup();
      if (moved) {
        const latest = useAtrium.getState().cards.find((item) => item.id === card.id);
        if (latest) {
          void useAtrium.getState().saveCardPatch(card.id, { x: latest.x, y: latest.y });
        }
      }
    };
    stopDragRef.current?.();
    stopDragRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function onDoubleClick(event: React.MouseEvent<HTMLElement>): void {
    const target = event.target as Element;
    if (target.closest("textarea, input, button")) return;
    event.stopPropagation();
    beginEdit();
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
        w: clamp(Math.round(origW + deltaW), meta.minW, 2400),
        h: clamp(Math.round(origH + deltaH), meta.minH, 2400),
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

  return (
    <article
      className="frame-card"
      style={{
        left: card.x,
        top: card.y,
        width: card.w,
        height: card.h,
        transform: `rotate(${card.rot}deg)`,
      }}
      aria-label={`Frame card${title ? `: ${title}` : ""}`}
      data-card-id={card.id}
      data-selected={selected ? "true" : undefined}
      data-agent-changed={agentChanged ? "true" : undefined}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
    >
      {editing ? (
        <textarea
          ref={editorRef}
          className="frameTitleEditor"
          aria-label="Edit frame title"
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
      ) : (
        <section className="frameCardHead" aria-label={`${title || "Untitled frame"} frame`}>
          <h3 className="frameCardTitle">{displayTitle}</h3>
          <span className="frameCardCount">{count}</span>
        </section>
      )}
      {editing && conflict ? (
        <ConflictBanner onShowAgent={showAgentVersion} onKeepMine={keepMine} />
      ) : null}
      {selected ? (
        <>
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
