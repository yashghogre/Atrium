import type { CardBody, ChartData, ChartRow, ChartType } from "./api";

export const CHART_TYPES: readonly { id: ChartType; label: string }[] = [
  { id: "bar", label: "Bar" },
  { id: "line", label: "Line" },
  { id: "pie", label: "Pie" },
];

export const DEFAULT_CHART_DATA: ChartData = {
  chartType: "bar",
  columns: ["Stage", "Count"],
  rows: [
    { label: "Plan", value: 4 },
    { label: "Build", value: 7 },
    { label: "Review", value: 3 },
  ],
};

export const MAX_CHART_ROWS = 100;
export const MAX_CHART_TEXT_LENGTH = 80;

export function cloneChartData(data: ChartData): ChartData {
  return {
    chartType: data.chartType,
    columns: [data.columns[0], data.columns[1]],
    rows: data.rows.map((row) => ({ label: row.label, value: row.value })),
  };
}

export function chartDataFromBody(body: CardBody): ChartData {
  const type = body.chartType;
  const columns = body.columns;
  const rows = body.rows;
  if (
    (type === "bar" || type === "line" || type === "pie") &&
    Array.isArray(columns) &&
    columns.length === 2 &&
    Array.isArray(rows)
  ) {
    return {
      chartType: type,
      columns: [columns[0] ?? "", columns[1] ?? ""],
      rows: rows.map((row) => ({ label: row.label, value: row.value })),
    };
  }
  return cloneChartData(DEFAULT_CHART_DATA);
}

export function formatChartValue(value: number): string {
  if (Object.is(value, -0)) return "0";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

export function chartTypeLabel(type: ChartType): string {
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/** Accessible one-line summary of the chart's type, columns and rows. */
export function describeChart(data: ChartData): string {
  const points = data.rows.map((row) => `${row.label} ${formatChartValue(row.value)}`).join(", ");
  return `${chartTypeLabel(data.chartType)} chart of ${data.columns[1]} by ${data.columns[0]}: ${points}`;
}

export interface ChartDraftRow {
  label: string;
  value: string;
}

export interface ChartDraft {
  chartType: ChartType;
  columns: [string, string];
  rows: ChartDraftRow[];
}

export function draftFromChartData(data: ChartData): ChartDraft {
  return {
    chartType: data.chartType,
    columns: [data.columns[0], data.columns[1]],
    rows: data.rows.map((row) => ({ label: row.label, value: String(row.value) })),
  };
}

export type ChartDraftResult = { ok: true; data: ChartData } | { ok: false; error: string };

/** Mirror the server's strict Chart data rules so invalid drafts never get saved. */
export function validateChartDraft(draft: ChartDraft): ChartDraftResult {
  const [rawLabelColumn, rawValueColumn] = draft.columns;
  if (
    rawLabelColumn.length > MAX_CHART_TEXT_LENGTH ||
    rawValueColumn.length > MAX_CHART_TEXT_LENGTH
  ) {
    return {
      ok: false,
      error: `Column names must be ${MAX_CHART_TEXT_LENGTH} characters or fewer.`,
    };
  }
  const labelColumn = rawLabelColumn.trim();
  const valueColumn = rawValueColumn.trim();
  if (!labelColumn || !valueColumn) {
    return { ok: false, error: "Both column names are required." };
  }
  if (draft.rows.length === 0) {
    return { ok: false, error: "Add at least one row." };
  }
  if (draft.rows.length > MAX_CHART_ROWS) {
    return { ok: false, error: `A chart can have at most ${MAX_CHART_ROWS} rows.` };
  }
  const rows: ChartRow[] = [];
  for (const [index, row] of draft.rows.entries()) {
    if (row.label.length > MAX_CHART_TEXT_LENGTH) {
      return {
        ok: false,
        error: `Row ${index + 1} label must be ${MAX_CHART_TEXT_LENGTH} characters or fewer.`,
      };
    }
    const label = row.label.trim();
    if (!label) {
      return { ok: false, error: `Row ${index + 1} needs a label.` };
    }
    const rawValue = row.value.trim();
    const value = Number(rawValue);
    if (rawValue === "" || !Number.isFinite(value)) {
      return { ok: false, error: `Row ${index + 1} needs a numeric value.` };
    }
    rows.push({ label, value });
  }
  if (draft.chartType === "pie") {
    for (const [index, row] of rows.entries()) {
      if (row.value < 0) {
        return {
          ok: false,
          error: `Pie chart values must be zero or greater (row ${index + 1}).`,
        };
      }
    }
    const total = rows.reduce((sum, row) => sum + row.value, 0);
    if (!Number.isFinite(total) || total <= 0) {
      return { ok: false, error: "A pie chart needs at least one positive value." };
    }
  }
  return {
    ok: true,
    data: { chartType: draft.chartType, columns: [labelColumn, valueColumn], rows },
  };
}
