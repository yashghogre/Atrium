import { z } from "zod";

export const CHART_TYPES = ["bar", "line", "pie"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export const MAX_CHART_ROWS = 100;
export const MAX_CHART_TEXT_LENGTH = 80;

export interface ChartRow {
  label: string;
  value: number;
}

export interface ChartData {
  chartType: ChartType;
  columns: [string, string];
  rows: ChartRow[];
}

/** Default valid bar chart used when a new Chart card is inserted in the UI. */
export const DEFAULT_CHART_DATA: ChartData = {
  chartType: "bar",
  columns: ["Stage", "Count"],
  rows: [
    { label: "Plan", value: 4 },
    { label: "Build", value: 7 },
    { label: "Review", value: 3 },
  ],
};

const chartNameSchema = z
  .string()
  .max(MAX_CHART_TEXT_LENGTH)
  .transform((value) => value.trim())
  .refine((value) => value.length > 0, {
    message: "Chart labels and column names must not be empty.",
  });

const chartRowSchema = z
  .object({
    label: chartNameSchema,
    value: z.number().finite(),
  })
  .strict();

/**
 * Strict inline Chart data: one label column and one numeric value column.
 * Rows are `{ label, value }` pairs; empty rows, non-finite values and extra
 * fields are rejected. Pie charts reject negative values and need a positive total.
 */
export const chartDataSchema = z
  .object({
    chartType: z.enum(CHART_TYPES),
    columns: z.array(chartNameSchema).length(2),
    rows: z.array(chartRowSchema).min(1).max(MAX_CHART_ROWS),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.chartType !== "pie") return;
    data.rows.forEach((row, index) => {
      if (row.value < 0) {
        ctx.addIssue({
          code: "custom",
          path: ["rows", index, "value"],
          message: "Pie chart values must be zero or greater.",
        });
      }
    });
    const total = data.rows.reduce((sum, row) => sum + row.value, 0);
    if (!Number.isFinite(total) || total <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["rows"],
        message: "Pie chart needs a finite positive total.",
      });
    }
  })
  .transform(
    (data): ChartData => ({
      chartType: data.chartType,
      columns: [data.columns[0] as string, data.columns[1] as string],
      rows: data.rows,
    }),
  );
