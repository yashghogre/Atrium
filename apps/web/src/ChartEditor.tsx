import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { Card, ChartData, ChartType } from "./api";
import {
  CHART_TYPES,
  type ChartDraftRow,
  MAX_CHART_ROWS,
  chartDataFromBody,
  draftFromChartData,
  validateChartDraft,
} from "./charts";
import { useAtrium } from "./store";

interface EditorRow extends ChartDraftRow {
  id: number;
}

interface EditorDraft {
  chartType: ChartType;
  columns: [string, string];
  rows: EditorRow[];
}

function sameChartData(left: ChartData, right: ChartData): boolean {
  return (
    left.chartType === right.chartType &&
    left.columns[0] === right.columns[0] &&
    left.columns[1] === right.columns[1] &&
    left.rows.length === right.rows.length &&
    left.rows.every(
      (row, index) =>
        row.label === right.rows[index]?.label && row.value === right.rows[index]?.value,
    )
  );
}

/** Inline Chart data editor in the slide-in inspector: type, columns and rows. */
export function ChartFields({ card }: { card: Card }) {
  const serverData = chartDataFromBody(card.body);
  const serverRef = useRef(serverData);
  serverRef.current = serverData;
  const nextRowIdRef = useRef(1);

  function toEditorDraft(data: ChartData, previousRows: EditorRow[] = []): EditorDraft {
    const draft = draftFromChartData(data);
    return {
      chartType: draft.chartType,
      columns: draft.columns,
      rows: draft.rows.map((row, index) => ({
        id: previousRows[index]?.id ?? nextRowIdRef.current++,
        ...row,
      })),
    };
  }

  const [draft, setDraft] = useState<EditorDraft>(() => toEditorDraft(serverData));
  const draftRef = useRef<EditorDraft>(draft);
  draftRef.current = draft;
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Capture the revision when the inspector editing session begins; never fall back to the
  // latest store revision, so concurrent agent edits surface as stale instead of overwriting.
  const baseRevRef = useRef(card.rev);
  const cardIdRef = useRef(card.id);
  const validation = validateChartDraft(draft);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the inspected Card changes
  useEffect(() => {
    if (cardIdRef.current === card.id) return;
    cardIdRef.current = card.id;
    baseRevRef.current = card.rev;
    const data = chartDataFromBody(card.body);
    serverRef.current = data;
    const next = toEditorDraft(data);
    draftRef.current = next;
    setDraft(next);
  }, [card.id, card.rev, card.body]);

  /** Save attempts run in order so rapid edits never race on expected_rev. */
  function persist(data: ChartData): void {
    queueRef.current = queueRef.current.then(async () => {
      const state = useAtrium.getState();
      const latest = state.cards.find((item) => item.id === card.id);
      if (!latest) return;
      if (sameChartData(chartDataFromBody(latest.body), data)) return;
      const expectedRev = baseRevRef.current;
      const ok = await state.saveCardPatch(card.id, { body: data }, expectedRev);
      if (ok) {
        const saved = useAtrium.getState().cards.find((item) => item.id === card.id);
        if (saved) baseRevRef.current = saved.rev;
      }
    });
  }

  function clearTimer(): void {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  /** Valid text edits apply live after a short pause; Enter or blur saves at once. */
  function schedulePersist(): void {
    clearTimer();
    if (!validateChartDraft(draftRef.current).ok) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const latest = validateChartDraft(draftRef.current);
      if (latest.ok) persist(latest.data);
    }, 200);
  }

  function updateDraft(next: EditorDraft): void {
    draftRef.current = next;
    setDraft(next);
  }

  function applyDraft(next: EditorDraft): void {
    clearTimer();
    updateDraft(next);
    const parsed = validateChartDraft(next);
    if (parsed.ok) persist(parsed.data);
  }

  function commitDraft(): void {
    clearTimer();
    const parsed = validateChartDraft(draftRef.current);
    if (parsed.ok) persist(parsed.data);
  }

  function resetDraft(): void {
    clearTimer();
    updateDraft(toEditorDraft(serverRef.current, draftRef.current.rows));
  }

  function onFieldKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      resetDraft();
      event.currentTarget.blur();
    }
  }

  function updateColumn(index: 0 | 1, value: string): void {
    const current = draftRef.current;
    const columns: [string, string] =
      index === 0 ? [value, current.columns[1]] : [current.columns[0], value];
    updateDraft({ ...current, columns });
    schedulePersist();
  }

  function updateRow(index: number, patch: Partial<ChartDraftRow>): void {
    const current = draftRef.current;
    updateDraft({
      ...current,
      rows: current.rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    });
    schedulePersist();
  }

  function addRow(): void {
    const current = draftRef.current;
    if (current.rows.length >= MAX_CHART_ROWS) return;
    applyDraft({
      ...current,
      rows: [...current.rows, { id: nextRowIdRef.current++, label: "New row", value: "1" }],
    });
  }

  function removeRow(index: number): void {
    const current = draftRef.current;
    applyDraft({
      ...current,
      rows: current.rows.filter((_, rowIndex) => rowIndex !== index),
    });
  }

  return (
    <fieldset className="inspectorGroup chartFields">
      <legend>Chart data</legend>
      <label className="inspectorField">
        <span>Chart type</span>
        <select
          aria-label="Chart type"
          value={draft.chartType}
          onChange={(event) =>
            applyDraft({ ...draftRef.current, chartType: event.target.value as ChartType })
          }
        >
          {CHART_TYPES.map((type) => (
            <option key={type.id} value={type.id}>
              {type.label}
            </option>
          ))}
        </select>
      </label>
      <div className="inspectorRow">
        <label className="inspectorField">
          <span>Label column</span>
          <input
            aria-label="Label column"
            value={draft.columns[0]}
            onChange={(event) => updateColumn(0, event.target.value)}
            onBlur={commitDraft}
            onKeyDown={onFieldKeyDown}
          />
        </label>
        <label className="inspectorField">
          <span>Value column</span>
          <input
            aria-label="Value column"
            value={draft.columns[1]}
            onChange={(event) => updateColumn(1, event.target.value)}
            onBlur={commitDraft}
            onKeyDown={onFieldKeyDown}
          />
        </label>
      </div>
      <table className="chartRows" aria-label="Chart rows">
        <thead>
          <tr>
            <th scope="col">{draft.columns[0].trim() || "Label"}</th>
            <th scope="col">{draft.columns[1].trim() || "Value"}</th>
            <th scope="col" aria-label="Row actions" />
          </tr>
        </thead>
        <tbody>
          {draft.rows.map((row, index) => (
            <tr key={row.id}>
              <td>
                <input
                  aria-label={`Label for row ${index + 1}`}
                  value={row.label}
                  onChange={(event) => updateRow(index, { label: event.target.value })}
                  onBlur={commitDraft}
                  onKeyDown={onFieldKeyDown}
                />
              </td>
              <td>
                <input
                  aria-label={`Value for row ${index + 1}`}
                  inputMode="decimal"
                  value={row.value}
                  onChange={(event) => updateRow(index, { value: event.target.value })}
                  onBlur={commitDraft}
                  onKeyDown={onFieldKeyDown}
                />
              </td>
              <td>
                <button
                  type="button"
                  className="chartRemoveRow"
                  aria-label={`Remove row ${index + 1}`}
                  onClick={() => removeRow(index)}
                >
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="chartRowActions">
        <button
          type="button"
          className="chartAddRow"
          aria-label="Add row"
          onClick={addRow}
          disabled={draft.rows.length >= MAX_CHART_ROWS}
        >
          Add row
        </button>
      </div>
      {!validation.ok ? (
        <p className="chartValidation" role="alert">
          {validation.error}
        </p>
      ) : null}
    </fieldset>
  );
}
