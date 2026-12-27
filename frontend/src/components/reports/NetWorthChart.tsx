import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ComposedChart,
  Bar,
  Cell,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
  ReferenceLine,
} from "recharts";
import { fetchNetWorthSeries } from "../../api/client";
import { useAppStore } from "../../stores/appStore";
import { useFilterParams } from "../../hooks/useFilterParams";
import { formatAmount } from "../../utils/format";
import {
  columnSides,
  mergeNetWorth,
  readableExtent,
  type NetWorthMeasures,
  type NetWorthRow,
} from "../../utils/netWorthSeries";
import { IntervalSelector } from "./IncomeExpenseChart";
import { niceScale } from "./PriceChart";
import type { ViewMode } from "../../types";

interface Props {
  mini?: boolean;
}

const NET_WORTH_COLOR = "var(--midnight-800)";

/** The component lines, over the net worth columns. */
const LINES = [
  { key: "assets", name: "Assets", color: "var(--midnight-500)" },
  { key: "liabilities", name: "Liabilities", color: "var(--midnight-300)" },
] as const;

/** Legend / tooltip name → the measure it stands for. */
const MEASURE_BY_NAME: Record<string, keyof NetWorthMeasures> = {
  "Net Worth": "net_worth",
  Assets: "assets",
  Liabilities: "liabilities",
};

/** Reading order of the summary row: what you own, what you owe, what is left. */
const SUMMARY: { key: keyof NetWorthMeasures; name: string }[] = [
  { key: "assets", name: "Assets" },
  { key: "liabilities", name: "Liabilities" },
  { key: "net_worth", name: "Net Worth" },
];

/** Planned style, shared with the Income vs Expenses chart: lighter, dashed. */
const PLANNED_BAR = {
  fillOpacity: 0.22,
  stroke: NET_WORTH_COLOR,
  strokeDasharray: "4 3",
};

export default function NetWorthChart({ mini }: Props) {
  const [interval, setInterval] = useState("monthly");
  const currency = useAppStore((s) => s.operatingCurrency);
  const viewMode = useAppStore((s) => s.viewMode);
  const filters = useFilterParams();

  const backendMode: string = viewMode === "combined" ? "comparative" : "actual";

  const { data, isLoading } = useQuery({
    queryKey: ["net-worth", interval, viewMode, filters],
    queryFn: () => fetchNetWorthSeries(interval, backendMode as ViewMode, filters),
  });

  const series = data?.series || [];
  const planned = data?.planned_series || [];
  const showPlanned = viewMode === "combined" && planned.length > 0;

  if (isLoading) return <div className="report-loading">Loading...</div>;
  if (series.length === 0 && planned.length === 0)
    return <div className="report-empty">No data</div>;

  // One mark per measure. In the combined view each *is* actual + planned;
  // actual only is one press of the global Planned toggle away, so the two are
  // never drawn side by side — that doubled every series and buried the chart.
  const allData = mergeNetWorth(series, planned, showPlanned);

  const displayData = mini ? allData.slice(-6) : allData;

  const formatTick = (value: number) => {
    if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(0)}k`;
    return value.toFixed(0);
  };

  const latest = displayData[displayData.length - 1];
  const hasPlanned = displayData.some(
    (row) =>
      row.planned.net_worth !== 0 ||
      row.planned.assets !== 0 ||
      row.planned.liabilities !== 0,
  );

  // Net worth is the headline: columns on the left axis, which carries nothing
  // else (and starts at zero, as columns must). Assets and liabilities are its
  // components — several times larger, on opposite sides of zero — so they
  // ride a right axis of their own as lines. On one shared axis they squeeze
  // net worth into a sliver and a doubling reads as flat.
  const sides = columnSides(displayData.map((r) => r.total.net_worth));
  // A side of zero with nothing visible on it is left off the axis.
  const netDomain: [number | "auto", number | "auto"] = [
    sides.negative ? "auto" : 0,
    sides.positive || !sides.negative ? "auto" : 0,
  ];
  const partsScale = niceScale(
    readableExtent(displayData.flatMap((r) => [r.total.assets, r.total.liabilities])),
  );

  return (
    <div className="report-chart">
      {!mini && (
        <div className="report-chart-controls">
          <IntervalSelector value={interval} onChange={setInterval} />
        </div>
      )}
      <ResponsiveContainer width="100%" height={mini ? 200 : 320}>
        <ComposedChart
          data={displayData}
          margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
          stackOffset="sign"
        >
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" />
          <XAxis
            dataKey="period"
            tick={{ fontSize: 11, fill: "var(--text-secondary)" }}
            axisLine={{ stroke: "var(--border)" }}
            tickLine={false}
          />
          <YAxis
            yAxisId="net"
            domain={netDomain}
            allowDataOverflow
            tickFormatter={formatTick}
            tick={{ fontSize: 11, fill: "var(--text-secondary)" }}
            axisLine={false}
            tickLine={false}
            width={50}
          />
          <YAxis
            yAxisId="parts"
            orientation="right"
            hide={mini}
            domain={partsScale.domain}
            ticks={partsScale.ticks}
            tickFormatter={formatTick}
            tick={{ fontSize: 11, fill: "var(--midnight-400)" }}
            axisLine={false}
            tickLine={false}
            width={50}
          />
          <ReferenceLine yAxisId="net" y={0} stroke="var(--border)" />
          <Tooltip
            // A measure's actual and planned marks share a name: list it once,
            // with the combined amount rather than the first mark's.
            payloadUniqBy={(entry) => entry.name}
            formatter={(value: unknown, name: unknown, item) => {
              const row = item?.payload as NetWorthRow | undefined;
              const key = MEASURE_BY_NAME[String(name)];
              const total = row && key ? row.total[key] : Number(value);
              return [formatAmount(total, currency), String(name ?? "")];
            }}
            contentStyle={{
              background: "var(--bg-secondary)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              fontSize: 12,
            }}
            labelStyle={{ color: "var(--text-primary)", fontWeight: 600 }}
          />
          {!mini && (
            <Legend
              wrapperStyle={{ fontSize: 11 }}
              payloadUniqBy={(entry) => entry.value}
            />
          )}
          <Bar
            yAxisId="net"
            dataKey="net_worth"
            name="Net Worth"
            fill={NET_WORTH_COLOR}
            stackId="net"
            radius={[2, 2, 0, 0]}
            maxBarSize={38}
          >
            {/* Where planned entries lower net worth there is nothing to
                stack, so the whole column takes the planned style. */}
            {displayData.map((row) => (
              <Cell key={row.period} {...(row.net_worth_cut ? PLANNED_BAR : {})} />
            ))}
          </Bar>
          {hasPlanned && (
            <Bar
              yAxisId="net"
              dataKey="net_worth_planned"
              name="Net Worth"
              fill={NET_WORTH_COLOR}
              {...PLANNED_BAR}
              stackId="net"
              radius={[2, 2, 0, 0]}
              maxBarSize={38}
            />
          )}
          {LINES.map((m) => (
            <Line
              key={m.key}
              yAxisId="parts"
              type="monotone"
              dataKey={m.key}
              name={m.name}
              stroke={m.color}
              strokeWidth={1.75}
              dot={false}
              activeDot={{ r: 3 }}
            />
          ))}
          {hasPlanned &&
            LINES.map((m) => (
              <Line
                key={`${m.key}_planned`}
                yAxisId="parts"
                type="monotone"
                dataKey={`${m.key}_planned`}
                name={m.name}
                stroke={m.color}
                strokeWidth={1.75}
                strokeDasharray="5 5"
                dot={false}
                activeDot={{ r: 3 }}
              />
            ))}
        </ComposedChart>
      </ResponsiveContainer>
      {!mini && (
        <div className="report-chart-note report-chart-note-below">
          Columns show Net Worth (left axis); lines show Assets and Liabilities
          (right axis, scaled independently).
          {hasPlanned &&
            " Lighter, dashed marks include planned transactions — press P for actual only."}
        </div>
      )}
      {!mini && latest && (
        <div className="report-summary-row">
          {SUMMARY.map((m) => {
            const value = latest.total[m.key];
            const plannedPart = latest.planned[m.key];
            const tone =
              m.key === "assets"
                ? "positive"
                : m.key === "liabilities"
                  ? "negative"
                  : value >= 0
                    ? "positive"
                    : "negative";
            return (
              <div key={m.key} className="report-summary-item">
                <span className="report-summary-label">{m.name}</span>
                <span className={`report-summary-value ${tone}`}>
                  {formatAmount(value, currency)}
                </span>
                {plannedPart !== 0 && (
                  <span className="report-summary-planned">
                    {plannedPart > 0 ? "+" : "−"}
                    {formatAmount(Math.abs(plannedPart), currency)} planned
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
