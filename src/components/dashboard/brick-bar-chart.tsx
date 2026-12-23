import { Fragment, memo, useMemo, useState, type MouseEvent } from "react";

import { roundedRectPath } from "@/components/dashboard/chart-paths";
import { ChartTooltip, ChartTooltipRow } from "@/components/dashboard/chart-tooltip";
import { useMeasure } from "@/hooks/use-measure";
import { cn } from "@/lib/utils";

export type BrickDatum = {
  key: string;
  label: string;
  primary: number;
  secondary: number;
};

const BRICK_H = 4;
const BRICK_GAP = 2;
const UNIT = BRICK_H + BRICK_GAP;
const AXIS_W = 38;
const LABEL_H = 22;
const BRICK_R = 1.5;

function niceCeil(value: number): number {
  if (value <= 0) return 4;
  const exp = Math.floor(Math.log10(value));
  const base = Math.pow(10, exp);
  for (const m of [1, 2, 2.5, 4, 5, 8, 10]) {
    if (m * base >= value) return m * base;
  }
  return 10 * base;
}

const BrickAxis = memo(function BrickAxis({
  width,
  chartH,
  rows,
  axisMax,
  formatValue,
}: {
  width: number;
  chartH: number;
  rows: number;
  axisMax: number;
  formatValue: (n: number) => string;
}) {
  return (
    <>
      {[0.25, 0.5, 0.75, 1].map((f) => {
        const y = chartH - f * rows * UNIT + BRICK_GAP;
        return (
          <Fragment key={f}>
            <line
              x1={AXIS_W}
              x2={width}
              y1={y}
              y2={y}
              strokeDasharray="2 5"
              className="stroke-border"
            />
            <text
              x={AXIS_W - 8}
              y={y + 3}
              textAnchor="end"
              className="fill-muted-foreground text-[0.625rem] tabular-nums"
            >
              {formatValue(f * axisMax)}
            </text>
          </Fragment>
        );
      })}
      <text
        x={AXIS_W - 8}
        y={chartH + 3}
        textAnchor="end"
        className="fill-muted-foreground text-[0.625rem] tabular-nums"
      >
        0
      </text>
    </>
  );
});

type BrickColumn = { primary: string; secondary: string };

export function brickColumn(
  datum: BrickDatum,
  x: number,
  barW: number,
  chartH: number,
  rows: number,
  axisMax: number,
): BrickColumn {
  const total = datum.primary + datum.secondary;
  const totalUnits = total <= 0 ? 0 : Math.max(1, Math.round((total / axisMax) * rows));
  const primaryUnits =
    datum.primary <= 0
      ? 0
      : Math.max(1, Math.min(totalUnits, Math.round((datum.primary / axisMax) * rows)));
  const column = { primary: "", secondary: "" };
  for (let i = 0; i < totalUnits; i++) {
    column[i < primaryUnits ? "primary" : "secondary"] += roundedRectPath(
      x,
      chartH - BRICK_H - i * UNIT,
      barW,
      BRICK_H,
      BRICK_R,
    );
  }
  return column;
}

const BrickLabels = memo(function BrickLabels({
  data,
  slot,
  height,
  labelEvery,
}: {
  data: BrickDatum[];
  slot: number;
  height: number;
  labelEvery: number;
}) {
  return data.map((d, idx) =>
    idx % labelEvery === 0 ? (
      <text
        key={d.key}
        x={AXIS_W + idx * slot + slot / 2}
        y={height - 6}
        textAnchor="middle"
        className="fill-muted-foreground text-[0.625rem]"
      >
        {d.label}
      </text>
    ) : null,
  );
});

export function BrickBarChart({
  data,
  height = 260,
  primaryLabel,
  secondaryLabel,
  formatValue,
  className,
}: {
  data: BrickDatum[];
  height?: number;
  primaryLabel: string;
  secondaryLabel: string;
  formatValue: (n: number) => string;
  className?: string;
}) {
  const [ref, { width }] = useMeasure<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const chartW = Math.max(0, width - AXIS_W);
  const chartH = height - LABEL_H;
  const rows = Math.max(4, Math.floor(chartH / UNIT));
  const maxVal = Math.max(...data.map((d) => d.primary + d.secondary), 0);
  const axisMax = niceCeil(maxVal);

  const slot = data.length > 0 ? chartW / data.length : 0;
  const barW = Math.max(3, Math.min(15, slot * 0.62));
  const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(chartW / 88))));

  const columns = useMemo(
    () =>
      data.map((d, idx) =>
        brickColumn(d, AXIS_W + idx * slot + (slot - barW) / 2, barW, chartH, rows, axisMax),
      ),
    [data, slot, barW, chartH, rows, axisMax],
  );
  const hovered = hover !== null ? data[hover] : null;
  const hoveredColumn = hover !== null ? columns[hover] : null;
  const resting = columns.filter((column) => column !== hoveredColumn);

  const onPointer = (event: MouseEvent<SVGRectElement>) => {
    const plot = event.currentTarget.getBoundingClientRect();
    const index = Math.floor(((event.clientX - plot.left) / plot.width) * data.length);
    setHover(Math.min(data.length - 1, Math.max(0, index)));
  };

  return (
    <div ref={ref} className={cn("relative w-full select-none", className)} style={{ height }}>
      {width > 0 && data.length > 0 ? (
        <svg width={width} height={height} className="block">
          <BrickAxis width={width} chartH={chartH} rows={rows} axisMax={axisMax} formatValue={formatValue} />
          <path d={resting.map((c) => c.primary).join("")} className="fill-foreground/[0.22]" />
          <path d={resting.map((c) => c.secondary).join("")} className="fill-foreground/80" />
          {hoveredColumn ? (
            <>
              <path d={hoveredColumn.primary} className="fill-foreground/40" />
              <path d={hoveredColumn.secondary} className="fill-foreground" />
            </>
          ) : null}
          <BrickLabels data={data} slot={slot} height={height} labelEvery={labelEvery} />
          <rect
            x={AXIS_W}
            y={0}
            width={chartW}
            height={chartH}
            fill="transparent"
            onMouseEnter={onPointer}
            onMouseMove={onPointer}
            onMouseLeave={() => setHover(null)}
          />
        </svg>
      ) : null}

      {hovered && hover !== null ? (
        <ChartTooltip
          x={AXIS_W + hover * slot + slot / 2}
          y={chartH - Math.min(rows, Math.round(((hovered.primary + hovered.secondary) / axisMax) * rows)) * UNIT - 10}
          containerWidth={width}
        >
          <div className="mb-1 text-[0.6875rem] font-medium">{hovered.label}</div>
          <ChartTooltipRow
            swatchClassName="bg-foreground/[0.22]"
            label={primaryLabel}
            value={formatValue(hovered.primary)}
          />
          <ChartTooltipRow
            swatchClassName="bg-foreground/80"
            label={secondaryLabel}
            value={formatValue(hovered.secondary)}
          />
        </ChartTooltip>
      ) : null}
    </div>
  );
}
