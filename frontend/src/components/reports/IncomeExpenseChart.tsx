import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
  ReferenceLine,
} from "recharts";
import { fetchIncomeExpenseSeries } from "../../api/client";
import { useAppStore } from "../../stores/appStore";
import { useFilterParams } from "../../hooks/useFilterParams";
import { formatAmount } from "../../utils/format";
import {
  mergeIncomeExpense,
  type IncomeExpenseRow,
} from "../../utils/incomeExpenseSeries";
import type { ViewMode } from "../../types";

interface Props {
  mini?: boolean;
}

export default function IncomeExpenseChart({ mini }: Props) {
  const [interval, setInterval] = useState("monthly");
  const currency = useAppStore((s) => s.operatingCurrency);
  const viewMode = useAppStore((s) => s.viewMode);
  const filters = useFilterParams();

  // When combined, fetch comparative to get actual + planned separately
  const backendMode: string = viewMode === "combined" ? "comparative" : "actual";

  const { data, isLoading } = useQuery({
    queryKey: ["income-expense", interval, viewMode, filters],
    queryFn: () => fetchIncomeExpenseSeries(interval, backendMode as ViewMode, filters),
  });

  const series = data?.series || [];
  const planned = data?.planned_series || [];
  const showPlanned = viewMode === "combined" && planned.length > 0;

  if (isLoading) return <div className="report-loading">Loading...</div>;
  if (series.length === 0 && planned.length === 0)
    return <div className="report-empty">No data</div>;

  // One bar per measure. In the combined view the bar is actual + planned, the
  // planned part stacked on top in a lighter, dashed style; actual only is one
  // press of the global Planned toggle away, so planned gets no series of its
  // own in the legend or the tooltip.
  const allData = mergeIncomeExpense(series, planned, showPlanned);

  const displayData = mini ? allData.slice(-6) : allData;
  const hasPlannedPart = displayData.some(
    (row) => row.planned_income !== 0 || row.planned_expenses !== 0,
  );

  const formatTick = (value: number) => {
    if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(0)}k`;
    return value.toFixed(0);
  };

  return (
    <div className="report-chart">
      {!mini && (
        <div className="report-chart-controls">
          <IntervalSelector value={interval} onChange={setInterval} />
        </div>
      )}
      <ResponsiveContainer width="100%" height={mini ? 200 : 320}>
        <BarChart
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
            tickFormatter={formatTick}
            tick={{ fontSize: 11, fill: "var(--text-secondary)" }}
            axisLine={false}
            tickLine={false}
            width={50}
          />
          <ReferenceLine y={0} stroke="var(--border)" />
          <Tooltip
            // A measure's actual and planned parts share a name: list it once,
            // with the whole bar's amount rather than the first part's.
            payloadUniqBy={(entry) => entry.name}
            formatter={(value: unknown, name: unknown, item) => {
              const row = item?.payload as IncomeExpenseRow | undefined;
              const total =
                name === "Income" ? row?.total_income : row?.total_expenses;
              const absVal = Math.abs(Number(total ?? value));
              return [formatAmount(absVal, currency), String(name ?? "")];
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
            dataKey="income"
            name="Income"
            fill="var(--midnight-800)"
            stackId="a"
            radius={[2, 2, 0, 0]}
          />
          <Bar
            dataKey="expenses"
            name="Expenses"
            fill="var(--midnight-300)"
            stackId="a"
            radius={[0, 0, 2, 2]}
          />
          {hasPlannedPart && (
            <>
              <Bar
                dataKey="planned_income"
                name="Income"
                fill="var(--midnight-800)"
                fillOpacity={0.22}
                stroke="var(--midnight-800)"
                strokeDasharray="4 3"
                stackId="a"
                radius={[2, 2, 0, 0]}
              />
              <Bar
                dataKey="planned_expenses"
                name="Expenses"
                fill="var(--midnight-300)"
                fillOpacity={0.22}
                stroke="var(--midnight-300)"
                strokeDasharray="4 3"
                stackId="a"
                radius={[0, 0, 2, 2]}
              />
            </>
          )}
        </BarChart>
      </ResponsiveContainer>
      {!mini && hasPlannedPart && (
        <div className="report-chart-note report-chart-note-below">
          Lighter, dashed parts are planned transactions — press P for actual only.
        </div>
      )}
    </div>
  );
}

export function IntervalSelector({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="interval-selector">
      {["monthly", "quarterly", "yearly"].map((opt) => (
        <button
          key={opt}
          className={`interval-btn ${value === opt ? "active" : ""}`}
          onClick={() => onChange(opt)}
        >
          {opt.charAt(0).toUpperCase() + opt.slice(1)}
        </button>
      ))}
    </div>
  );
}
