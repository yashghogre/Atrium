import { useEffect, useRef, useState } from "react";
import type { Camera, CardKind } from "./api";
import { CARD_KINDS, kindMeta } from "./cardKinds";
import { FrameCard } from "./FrameCard";
import { StatusSummary } from "./StatusSummary";
import { useAtrium } from "./store";
import { TextCard } from "./TextCard";

const EMPTY_COPY: Record<string, string> = {
  map: "Your Garden's pinned overview will live here.",
  inbox: "Quick captures and unfiled agent findings land here.",
  brain: "Boards that explain how parts of the system work will live here.",
  work: "Plans, research and decisions will live here.",
  archive: "Finished Boards move here and stay searchable.",
};

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

function roundCamera(camera: Camera): Camera {
  return {
    x: Math.round(camera.x * 100) / 100,
    y: Math.round(camera.y * 100) / 100,
    z: Math.round(camera.z * 1000) / 1000,
  };
}

export function BoardCanvas() {
  const activeBoard = useAtrium((state) => state.activeBoard);
  const cards = useAtrium((state) => state.cards);
  const camera = useAtrium((state) => state.camera);
  const cardError = useAtrium((state) => state.cardError);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const boardId = activeBoard?.id ?? "";
  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{ boardId: string; camera: Camera } | null>(null);
  const applyZoomRef = useRef<(z: number, x: number, y: number, immediate?: boolean) => void>(
    () => {},
  );

  function flushCamera(): void {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending) return;
    void useAtrium.getState().saveCamera(pending.boardId, pending.camera);
  }

  function scheduleCamera(next: Camera, immediate = false): void {
    const id = boardIdRef.current;
    if (!id) return;
    const rounded = roundCamera(next);
    useAtrium.getState().setCamera(rounded);
    cameraRef.current = rounded;
    pendingRef.current = { boardId: id, camera: rounded };
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    if (immediate) {
      flushCamera();
      return;
    }
    timerRef.current = setTimeout(flushCamera, 180);
  }

  function applyZoom(nextZ: number, screenX: number, screenY: number, immediate = false): void {
    const current = cameraRef.current;
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZ));
    const ratio = z / current.z;
    scheduleCamera(
      {
        x: screenX - (screenX - current.x) * ratio,
        y: screenY - (screenY - current.y) * ratio,
        z,
      },
      immediate,
    );
  }

  function zoomByFactor(factor: number): void {
    const rect = canvasRef.current?.getBoundingClientRect();
    const cx = (rect?.width ?? window.innerWidth) / 2;
    const cy = (rect?.height ?? window.innerHeight) / 2;
    applyZoom(cameraRef.current.z * factor, cx, cy, true);
  }

  function resetZoom(): void {
    const rect = canvasRef.current?.getBoundingClientRect();
    const cx = (rect?.width ?? window.innerWidth) / 2;
    const cy = (rect?.height ?? window.innerHeight) / 2;
    applyZoom(1, cx, cy, true);
  }
  applyZoomRef.current = applyZoom;

  useEffect(() => {
    if (!boardId) return;
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending) void useAtrium.getState().saveCamera(pending.boardId, pending.camera);
    };
  }, [boardId]);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target as Element | null;
      if (target?.closest("[role='menu'], [role='toolbar'], .zoompill")) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * 0.0015);
      applyZoomRef.current(cameraRef.current.z * factor, sx, sy);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing) return;
      if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setMenuOpen(true);
        return;
      }
      if (event.key === "Escape") {
        if (menuOpenRef.current) {
          setMenuOpen(false);
        } else {
          useAtrium.getState().selectCard(null);
        }
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        const selected = useAtrium.getState().selectedCardId;
        if (selected) {
          event.preventDefault();
          void useAtrium.getState().deleteCard(selected);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function onCanvasPointerDown(event: React.PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 && event.button !== 1) return;
    const target = event.target as Element;
    if (
      target.closest(
        "[data-card], button, textarea, input, [role='menu'], [role='toolbar'], .zoompill, .statusSummary",
      )
    ) {
      return;
    }
    if (menuOpenRef.current) setMenuOpen(false);
    if (event.button === 0) useAtrium.getState().selectCard(null);
    const start = { x: event.clientX, y: event.clientY, camera: cameraRef.current };
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 2) moved = true;
      if (!moved) return;
      const next = { x: start.camera.x + dx, y: start.camera.y + dy, z: start.camera.z };
      const rounded = roundCamera(next);
      useAtrium.getState().setCamera(rounded);
      cameraRef.current = rounded;
      pendingRef.current = { boardId: boardIdRef.current, camera: rounded };
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (moved) flushCamera();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function createAtViewport(kind: CardKind): void {
    const board = useAtrium.getState().activeBoard;
    if (!board) return;
    const meta = kindMeta(kind);
    const rect = canvasRef.current?.getBoundingClientRect();
    const width = rect?.width ?? window.innerWidth;
    const height = rect?.height ?? window.innerHeight;
    const cam = cameraRef.current;
    const centerX = (width / 2 - cam.x) / cam.z;
    const centerY = (height / 2 - cam.y) / cam.z;
    const existing = useAtrium.getState().cards;
    const x = Math.round(centerX - meta.defaultW / 2);
    let y = Math.round(centerY - meta.defaultH / 2);
    // Never drop a new card on top of an existing one: stack below the card it would cover.
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const hit = existing.find(
        (card) =>
          x < card.x + card.w + 16 &&
          x + meta.defaultW + 16 > card.x &&
          y < card.y + card.h + 16 &&
          y + meta.defaultH + 16 > card.y,
      );
      if (!hit) break;
      y = Math.round(hit.y + hit.h + 24);
    }
    setMenuOpen(false);
    void useAtrium.getState().createCard({
      kind,
      body: { text: meta.defaultText },
      x,
      y,
      w: meta.defaultW,
      h: meta.defaultH,
    });
  }

  if (!activeBoard) return null;

  const zoomPercent = `${Math.round(camera.z * 100)}%`;

  return (
    <div className="canvas" ref={canvasRef} onPointerDown={onCanvasPointerDown}>
      {cards.length === 0 ? (
        <section className="emptyState" aria-label={`${activeBoard.title} board`}>
          <h2>This board is empty</h2>
          <p>{EMPTY_COPY[activeBoard.space] ?? "Cards will appear here."}</p>
        </section>
      ) : null}
      <div
        className="world"
        style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})` }}
      >
        {cards.map((card) =>
          card.kind === "frame" ? (
            <FrameCard key={card.id} card={card} />
          ) : (
            <TextCard key={card.id} card={card} />
          ),
        )}
      </div>

      <StatusSummary cards={cards} />

      {cardError ? (
        <div className="boardAlert" role="alert">
          {cardError}
        </div>
      ) : null}

      <div className="dock" role="toolbar" aria-label="Board tools">
        <button
          type="button"
          className="dockBtn"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span aria-hidden="true">+</span> Insert card
        </button>
      </div>

      {menuOpen ? (
        <div className="insertMenu" role="menu" aria-label="Insert card">
          {CARD_KINDS.map((meta) => (
            <button
              key={meta.kind}
              type="button"
              role="menuitem"
              className="insertItem"
              aria-label={meta.label}
              onClick={() => createAtViewport(meta.kind)}
            >
              <span className="insertName">{meta.label}</span>
              <span className="insertHint" aria-hidden="true">
                {meta.hint}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <fieldset className="zoompill" aria-label="Board zoom">
        <button type="button" aria-label="Zoom out" onClick={() => zoomByFactor(1 / 1.25)}>
          −
        </button>
        <button type="button" aria-label="Reset zoom" onClick={resetZoom}>
          {zoomPercent}
        </button>
        <button type="button" aria-label="Zoom in" onClick={() => zoomByFactor(1.25)}>
          +
        </button>
      </fieldset>
    </div>
  );
}
