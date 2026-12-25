import type { ReactNode } from "react";
import type { ChartData, ChartRow } from "./api";
import { describeChart, formatChartValue } from "./charts";

const CHART_WIDTH = 360;
const CHART_HEIGHT = 220;
const CHART_COLORS = [
  "#8ce99a",
  "#7fb8ff",
  "#c8b8ff",
  "#f0c56b",
  "#f08bb5",
  "#6fc7e8",
  "#f5a97f",
  "#a6e3a1",
];
const LABEL_COLOR = "#b9b9c9";
const VALUE_COLOR = "#f0f0f6";
const AXIS_COLOR = "#3a3a4a";
const GRID_COLOR = "#262631";

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function colorAt(index: number): string {
  return CHART_COLORS[index % CHART_COLORS.length] as string;
}

/** Stable DOM keys for duplicate labels: include the row's occurrence count. */
function keyedRows(rows: ChartRow[]): Array<{ key: string; row: ChartRow; index: number }> {
  const seen = new Map<string, number>();
  return rows.map((row, index) => {
    const base = `${row.label}\u0000${row.value}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: `${base}\u0000${count}`, row, index };
  });
}

interface Scale {
  top: number;
  plotWidth: number;
  plotHeight: number;
  zeroY: number;
  y: (value: number) => number;
  slotWidth: number;
}

function makeScale(rows: ChartRow[]): Scale {
  const left = 16;
  const right = 14;
  const top = 24;
  const bottom = 36;
  const plotWidth = CHART_WIDTH - left - right;
  const plotHeight = CHART_HEIGHT - top - bottom;
  const values = rows.map((row) => row.value);
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (min === max) {
    min = 0;
    max = 1;
  }
  const y = (value: number) => top + ((max - value) / (max - min)) * plotHeight;
  return {
    top,
    plotWidth,
    plotHeight,
    zeroY: y(0),
    y,
    slotWidth: plotWidth / Math.max(1, rows.length),
  };
}

function ChartFrame({ data, children }: { data: ChartData; children: ReactNode }) {
  const description = describeChart(data);
  return (
    <figure className="chartFigure">
      <svg
        className="chartSvg"
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        role="img"
        aria-label={description}
        preserveAspectRatio="xMidYMid meet"
      >
        <title>{description}</title>
        <desc>
          {`${data.columns[0]} and ${data.columns[1]} for ${data.rows.length} ${
            data.rows.length === 1 ? "row" : "rows"
          }.`}
        </desc>
        {children}
      </svg>
    </figure>
  );
}

function BarChart({ data }: { data: ChartData }) {
  const scale = makeScale(data.rows);
  return (
    <ChartFrame data={data}>
      <line
        x1={16}
        x2={CHART_WIDTH - 12}
        y1={round(scale.zeroY)}
        y2={round(scale.zeroY)}
        stroke={AXIS_COLOR}
        strokeWidth={1}
      />
      {keyedRows(data.rows).map(({ key, row, index }) => {
        const slotX = 16 + index * scale.slotWidth;
        const barWidth = Math.min(46, scale.slotWidth * 0.62);
        const x = slotX + (scale.slotWidth - barWidth) / 2;
        const valueY = scale.y(row.value);
        const y = Math.min(valueY, scale.zeroY);
        const height = Math.abs(scale.zeroY - valueY);
        const centerX = round(slotX + scale.slotWidth / 2);
        const valueTextY =
          row.value >= 0
            ? Math.max(12, round(y) - 5)
            : Math.min(CHART_HEIGHT - 30, round(y + height) + 11);
        return (
          <g key={key}>
            <rect
              x={round(x)}
              y={round(y)}
              width={round(barWidth)}
              height={round(Math.max(height, 1))}
              rx={3}
              fill={colorAt(index)}
            >
              <title>{`${row.label}: ${formatChartValue(row.value)}`}</title>
            </rect>
            <text
              x={centerX}
              y={valueTextY}
              textAnchor="middle"
              fontSize={10}
              fontWeight={650}
              fill={VALUE_COLOR}
            >
              {formatChartValue(row.value)}
            </text>
            <text
              x={centerX}
              y={CHART_HEIGHT - 12}
              textAnchor="middle"
              fontSize={10}
              fill={LABEL_COLOR}
            >
              {row.label}
            </text>
          </g>
        );
      })}
    </ChartFrame>
  );
}

function LineChart({ data }: { data: ChartData }) {
  const scale = makeScale(data.rows);
  const points = keyedRows(data.rows).map(({ key, row, index }) => ({
    key,
    row,
    index,
    x: round(16 + index * scale.slotWidth + scale.slotWidth / 2),
    y: round(scale.y(row.value)),
  }));
  const polyline = points.map((point) => `${point.x},${point.y}`).join(" ");
  return (
    <ChartFrame data={data}>
      {[0.25, 0.5, 0.75].map((fraction) => {
        const y = round(scale.top + scale.plotHeight * fraction);
        return (
          <line
            key={fraction}
            x1={16}
            x2={CHART_WIDTH - 12}
            y1={y}
            y2={y}
            stroke={GRID_COLOR}
            strokeWidth={1}
          />
        );
      })}
      <line
        x1={16}
        x2={CHART_WIDTH - 12}
        y1={round(scale.zeroY)}
        y2={round(scale.zeroY)}
        stroke={AXIS_COLOR}
        strokeWidth={1}
      />
      {points.length > 1 ? (
        <polyline
          points={polyline}
          fill="none"
          stroke="#8ce99a"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ) : null}
      {points.map(({ key, row, index, x, y }) => (
        <g key={key}>
          <circle cx={x} cy={y} r={4} fill={colorAt(index)} stroke="#10141c" strokeWidth={1.5}>
            <title>{`${row.label}: ${formatChartValue(row.value)}`}</title>
          </circle>
          <text
            x={x}
            y={Math.max(12, y - 9)}
            textAnchor="middle"
            fontSize={10}
            fontWeight={650}
            fill={VALUE_COLOR}
          >
            {formatChartValue(row.value)}
          </text>
          <text x={x} y={CHART_HEIGHT - 12} textAnchor="middle" fontSize={10} fill={LABEL_COLOR}>
            {row.label}
          </text>
        </g>
      ))}
    </ChartFrame>
  );
}

function PieChart({ data }: { data: ChartData }) {
  const total = data.rows.reduce((sum, row) => sum + row.value, 0);
  const positive = data.rows.filter((row) => row.value > 0);
  const singlePositiveIndex = data.rows.findIndex((row) => row.value > 0);
  const cx = 104;
  const cy = 110;
  const radius = 78;
  const rowStep = Math.min(22, 176 / Math.max(1, data.rows.length));
  const legendStart = Math.max(28, cy - ((data.rows.length - 1) * rowStep) / 2);
  let angle = -Math.PI / 2;
  const slices = keyedRows(data.rows).map(({ key, row, index }) => {
    const fraction = total > 0 ? row.value / total : 0;
    const start = angle;
    const end = angle + fraction * Math.PI * 2;
    angle = end;
    return { key, row, index, fraction, start, end };
  });
  return (
    <ChartFrame data={data}>
      {positive.length === 1 ? (
        <circle cx={cx} cy={cy} r={radius} fill={colorAt(Math.max(0, singlePositiveIndex))}>
          <title>{`${positive[0]?.label ?? ""}: ${formatChartValue(positive[0]?.value ?? 0)}`}</title>
        </circle>
      ) : (
        slices
          .filter((slice) => slice.row.value > 0)
          .map(({ key, row, index, start, end }) => {
            const x1 = cx + radius * Math.cos(start);
            const y1 = cy + radius * Math.sin(start);
            const x2 = cx + radius * Math.cos(end);
            const y2 = cy + radius * Math.sin(end);
            const largeArc = end - start > Math.PI ? 1 : 0;
            const path = `M ${cx} ${cy} L ${round(x1)} ${round(y1)} A ${radius} ${radius} 0 ${largeArc} 1 ${round(x2)} ${round(y2)} Z`;
            return (
              <path key={key} d={path} fill={colorAt(index)} stroke="#10141c" strokeWidth={1}>
                <title>{`${row.label}: ${formatChartValue(row.value)}`}</title>
              </path>
            );
          })
      )}
      {keyedRows(data.rows).map(({ key, row, index }) => {
        const y = legendStart + index * rowStep;
        const percent = total > 0 ? Math.round((row.value / total) * 100) : 0;
        return (
          <g key={key}>
            <circle cx={204} cy={round(y - 3)} r={4.5} fill={colorAt(index)} />
            <text x={214} y={round(y)} fontSize={10} fill={LABEL_COLOR}>
              {row.label}
            </text>
            <text
              x={CHART_WIDTH - 8}
              y={round(y)}
              textAnchor="end"
              fontSize={10}
              fontWeight={650}
              fill={VALUE_COLOR}
            >
              {`${formatChartValue(row.value)} (${percent}%)`}
            </text>
          </g>
        );
      })}
    </ChartFrame>
  );
}

export function ChartSvg({ data }: { data: ChartData }) {
  if (data.chartType === "pie") return <PieChart data={data} />;
  if (data.chartType === "line") return <LineChart data={data} />;
  return <BarChart data={data} />;
}
