import { useEffect, useState } from "react";
import type { Card, CardPatch, CardStatus } from "./api";
import { kindMeta } from "./cardKinds";
import { CARD_ACCENTS, cardAccent } from "./cardStyle";
import { ChartFields } from "./ChartEditor";
import { CARD_STATUSES, STATUS_LABELS } from "./status";
import { useAtrium } from "./store";

function StatusField({ card }: { card: Card }) {
  return (
    <label className="inspectorField">
      <span>Status</span>
      <select
        aria-label="Status"
        value={card.status ?? ""}
        onChange={(event) => {
          const next = event.target.value;
          void useAtrium
            .getState()
            .saveCardPatch(card.id, { status: next ? (next as CardStatus) : null });
        }}
      >
        <option value="">No status</option>
        {CARD_STATUSES.map((status) => (
          <option key={status} value={status}>
            {STATUS_LABELS[status]}
          </option>
        ))}
      </select>
    </label>
  );
}

function TagsField({ card }: { card: Card }) {
  const serverValue = card.tags.join(", ");
  const [draft, setDraft] = useState(serverValue);

  useEffect(() => {
    setDraft(serverValue);
  }, [serverValue]);

  async function commit(): Promise<void> {
    const tags = draft
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    const same = tags.length === card.tags.length && tags.every((tag, i) => tag === card.tags[i]);
    if (same) {
      setDraft(serverValue);
      return;
    }
    const ok = await useAtrium.getState().saveCardPatch(card.id, { tags });
    if (!ok) setDraft(serverValue);
  }

  return (
    <label className="inspectorField">
      <span>Tags</span>
      <input
        aria-label="Tags"
        value={draft}
        placeholder="comma separated"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(serverValue);
          }
        }}
      />
    </label>
  );
}

function SourcePathField({ card }: { card: Card }) {
  const current = card.source_paths[0] ?? "";
  const [draft, setDraft] = useState(current);

  useEffect(() => {
    setDraft(current);
  }, [current]);

  async function commit(): Promise<void> {
    const value = draft.trim();
    if (value === current) {
      setDraft(current);
      return;
    }
    const patch: CardPatch = value ? { source_paths: [value] } : { source_paths: [] };
    const ok = await useAtrium.getState().saveCardPatch(card.id, patch);
    if (!ok) setDraft(current);
  }

  return (
    <label className="inspectorField">
      <span>Source path or document</span>
      <input
        aria-label="Source path or document"
        value={draft}
        placeholder="src/app.ts or docs/spec.md"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(current);
          }
        }}
      />
    </label>
  );
}

function VerifiedCommitField({ card }: { card: Card }) {
  const current = card.verified_commit ?? "";
  const [draft, setDraft] = useState(current);

  useEffect(() => {
    setDraft(current);
  }, [current]);

  async function commit(): Promise<void> {
    const value = draft.trim();
    if (value === current) {
      setDraft(current);
      return;
    }
    const ok = await useAtrium
      .getState()
      .saveCardPatch(card.id, { verified_commit: value ? value : null });
    if (!ok) setDraft(current);
  }

  return (
    <label className="inspectorField">
      <span>Verified commit</span>
      <input
        aria-label="Verified commit"
        value={draft}
        placeholder="commit hash or ref"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(current);
          }
        }}
      />
    </label>
  );
}

function FrameField({ card, frames }: { card: Card; frames: Card[] }) {
  return (
    <label className="inspectorField">
      <span>Frame</span>
      <select
        aria-label="Frame"
        value={card.parent_id ?? ""}
        onChange={(event) => {
          const next = event.target.value;
          void useAtrium.getState().saveCardPatch(card.id, { parent_id: next || null });
        }}
      >
        <option value="">No frame</option>
        {frames.map((frame) => (
          <option key={frame.id} value={frame.id}>
            {(frame.body.text ?? "").trim() || "Untitled frame"}
          </option>
        ))}
      </select>
      {frames.length === 0 ? (
        <small className="inspectorHint">No frames on this board.</small>
      ) : null}
    </label>
  );
}

function NumberField({
  card,
  field,
  label,
}: {
  card: Card;
  field: "w" | "h" | "rot";
  label: string;
}) {
  const current = card[field];
  const [draft, setDraft] = useState(String(current));

  useEffect(() => {
    setDraft(String(current));
  }, [current]);

  async function commit(): Promise<void> {
    const value = Number(draft);
    if (draft.trim() === "" || !Number.isFinite(value) || value === current) {
      setDraft(String(current));
      return;
    }
    const ok = await useAtrium.getState().saveCardPatch(card.id, { [field]: value });
    if (!ok) setDraft(String(current));
  }

  return (
    <label className="inspectorField">
      <span>{label}</span>
      <input
        type="number"
        aria-label={label}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(String(current));
          }
        }}
      />
    </label>
  );
}

function DeviceFrameField({ card }: { card: Card }) {
  const frame = card.body.frame ?? "phone";
  return (
    <label className="inspectorField">
      <span>Device frame</span>
      <select
        aria-label="Device frame"
        value={frame}
        onChange={(event) => {
          void useAtrium.getState().saveCardPatch(card.id, {
            body: { frame: event.target.value as "phone" | "tablet" | "desktop" },
          });
        }}
      >
        <option value="phone">Phone</option>
        <option value="tablet">Tablet</option>
        <option value="desktop">Desktop</option>
      </select>
    </label>
  );
}

function AccentField({ card }: { card: Card }) {
  const accent = cardAccent(card.style);
  return (
    <label className="inspectorField">
      <span>Accent</span>
      <select
        aria-label="Accent"
        value={accent.id}
        onChange={(event) => {
          const next = event.target.value;
          void useAtrium
            .getState()
            .saveCardPatch(card.id, { style: { accent: next === "default" ? null : next } });
        }}
      >
        {CARD_ACCENTS.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function InspectorPanel({ card, frames }: { card: Card; frames: Card[] }) {
  const selectCard = useAtrium((state) => state.selectCard);
  const deleteCard = useAtrium((state) => state.deleteCard);
  return (
    <aside className="inspector" aria-label="Card inspector">
      <header className="inspectorHead">
        <div>
          <h2 className="inspectorTitle">Card</h2>
          <span className="inspectorKind">{kindMeta(card.kind).label}</span>
        </div>
        <button
          type="button"
          className="inspectorClose"
          aria-label="Close inspector"
          onClick={() => selectCard(null)}
        >
          ×
        </button>
      </header>
      <div className="inspectorBody">
        {card.kind === "chart" ? <ChartFields card={card} /> : null}
        {card.kind === "device" ? <DeviceFrameField card={card} /> : null}
        <StatusField card={card} />
        <TagsField card={card} />
        <fieldset className="inspectorGroup">
          <legend>Source link</legend>
          <SourcePathField card={card} />
          <VerifiedCommitField card={card} />
        </fieldset>
        <FrameField card={card} frames={frames} />
        <fieldset className="inspectorGroup">
          <legend>Size and rotation</legend>
          <div className="inspectorRow">
            <NumberField card={card} field="w" label="Width" />
            <NumberField card={card} field="h" label="Height" />
          </div>
          <NumberField card={card} field="rot" label="Rotation" />
        </fieldset>
        <AccentField card={card} />
      </div>
      <footer className="inspectorFoot">
        <button
          type="button"
          className="inspectorDelete"
          aria-label="Delete selected card"
          onClick={() => void deleteCard(card.id)}
        >
          Delete card
        </button>
      </footer>
    </aside>
  );
}

/** Slide-in properties for the selected Card; hidden when nothing is selected. */
export function Inspector() {
  const selectedCardId = useAtrium((state) => state.selectedCardId);
  const cards = useAtrium((state) => state.cards);
  const card = selectedCardId ? cards.find((item) => item.id === selectedCardId) : undefined;
  if (!card) return null;
  const frames = cards.filter((item) => item.kind === "frame" && item.id !== card.id);
  return <InspectorPanel key={card.id} card={card} frames={frames} />;
}
