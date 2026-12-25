import { useEffect, useRef } from "react";
import type { Card } from "./api";
import { findFrameForCard } from "./frameGeometry";
import { useAtrium } from "./store";

export function PortalCard({ card }: { card: Card }) {
  const selected = useAtrium((state) => state.selectedCardId === card.id);
  const agentChanged = useAtrium((state) => state.highlightedCardIds.includes(card.id));
  const targetId = card.body.target_board_id ?? null;
  const target = useAtrium((state) => state.boards.find((board) => board.id === targetId) ?? null);
  const stopDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => stopDragRef.current?.();
  }, []);

  const title = target?.title ?? (card.body.text || "Missing board");

  function onPointerDown(event: React.PointerEvent<HTMLElement>): void {
    if (event.button !== 0) return;
    const element = event.target as Element;
    if (element.closest("button, [data-card-control]")) return;
    event.stopPropagation();
    const store = useAtrium.getState();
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
          void state.saveCardPatch(card.id, patch);
        }
        return;
      }
      if (targetId) void useAtrium.getState().selectBoard(targetId);
    };
    stopDragRef.current?.();
    stopDragRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  return (
    <article
      className="card card-portal"
      style={{
        left: card.x,
        top: card.y,
        width: card.w,
        height: card.h,
        transform: `rotate(${card.rot}deg)`,
        zIndex: selected ? 10000 : card.z + 2,
      }}
      aria-label={`Portal card: ${title}`}
      data-card-id={card.id}
      data-selected={selected ? "true" : undefined}
      data-agent-changed={agentChanged ? "true" : undefined}
      onPointerDown={onPointerDown}
    >
      <span className="portalIcon" aria-hidden="true">
        →
      </span>
      <div className="portalBody">
        <b className="portalTitle">{title}</b>
        {card.body.text && card.body.text !== title ? (
          <span className="portalLabel">{card.body.text}</span>
        ) : null}
        {target ? (
          <em className="portalMeta">
            {target.space === "archive" ? "Archived board" : `${target.space} board`}
          </em>
        ) : null}
      </div>
      <span className="portalArrow" aria-hidden="true">
        →
      </span>
      {selected ? (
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
      ) : null}
    </article>
  );
}
