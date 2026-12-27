import { useQuery } from "@tanstack/react-query";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fetchBudgetSeries } from "../../api/client";
import { useAppStore } from "../../stores/appStore";
import { useFilterParams } from "../../hooks/useFilterParams";
import { formatAmount, getLocale } from "../../utils/format";
import {
  buildBudgetSankey,
  flowRows,
  formatShare,
  periodTotals,
  share,
  type BudgetFlowRow,
  type BudgetLayers,
} from "../../utils/budgetSeries";
import type { BudgetBasis } from "../../types";
import BudgetGrid from "./BudgetGrid";
import BudgetSankey from "./BudgetSankey";
import { niceScale } from "./PriceChart";

const EXPENSES = "var(--midnight-800)";
const ALLOCATIONS = "var(--midnight-400)";
/** Planned style, shared with the other charts: lighter, dashed. */
const PLANNED = { fillOpacity: 0.22, strokeDasharray: "4 3" };
/** Budgeted with nothing posted yet: an outline only, dotted. */
const UNPOSTED = { fillOpacity: 0.04, strokeDasharray: "1 3", strokeLinecap: "round" as const };

const BASES: { key: BudgetBasis; label: string; hint: string }[] = [
  { key: "posted", label: "Posted", hint: "Only what has a transaction" },
  { key: "forecast", label: "Forecast", hint: "Posted, plus the budget still unposted in open months" },
  { key: "budget", label: "Budget", hint: "The plan alone: the envelopes' amounts" },
];

/** The income of a month: a tick across its column, not a bar of its own. */
function IncomeTick({ cx, cy }: { cx?: number; cy?: number }) {
  if (cx == null || cy == null) return null;
  return (
    <line
      x1={cx - 15}
      x2={cx + 15}
      y1={cy}
      y2={cy}
      stroke="var(--color-text-primary)"
      strokeWidth={2}
      strokeLinecap="round"
    />
  );
}

/**
 * Reports → Charts, the budget block: the Budget page shows one month; this
 * shows the period, month by month — where the income went, how it flowed, and
 * each envelope over time.
 *
 * One figure, three layers — `budget → planned → actual`. What is confirmed is
 * solid; what a planned transaction adds is lighter and dashed; what only the
 * budget still promises, in a month that has not closed, is a dotted outline.
 * The basis switch picks how much of that counts.
 *
 * It follows the global period and the Planned toggle. Account / tag / payee
 * filters narrow the transactions that count, as in every other report; under
 * them income no longer equals expenses + allocations, and the block says so.
 */
export default function BudgetReport() {
  const viewMode = useAppStore((s) => s.viewMode);
  const asShare = useAppStore((s) => s.budgetReportShare);
  const setAsShare = useAppStore((s) => s.setBudgetReportShare);
  const chosenBasis = useAppStore((s) => s.budgetReportBasis);
  const setBasis = useAppStore((s) => s.setBudgetReportBasis);
  const filters = useFilterParams();

  const { data, isLoading } = useQuery({
    queryKey: ["budget-series", viewMode, filters],
    queryFn: () => fetchBudgetSeries(viewMode, filters),
  });

  if (isLoading) return <div className="report-loading">Loading...</div>;
  if (!data || data.months.length === 0) return <div className="report-empty">No data</div>;

  const currency = data.operating_currency;
  const locale = getLocale(currency);
  // A tag or a payee has no budget: only what is posted can be shown.
  const basis: BudgetBasis = data.budget_applies ? chosenBasis : "posted";
  const totals = periodTotals(data, basis);
  const rows = flowRows(data, basis, locale);
  const sankey = buildBudgetSankey(data, basis);
  const hasPlanned = rows.some((r) => r.expenses_planned !== 0 || r.allocations_planned !== 0);
  const hasUnposted = rows.some((r) => r.expenses_unposted !== 0 || r.allocations_unposted !== 0);
  // Under a filter there may be no income to be a share of: say nothing then.
  const ofIncome = (value: number) =>
    totals.income > 0 ? `${formatShare(share(value, totals.income), locale)} of income` : "";

  // Round axis steps over everything drawn: both stacks (an allocation can
  // hang below zero) and the income ticks.
  const drawn = rows.flatMap((r) => {
    const parts = [r.total.expenses.total, r.total.allocations.total];
    return [
      0,
      r.total.income.total,
      parts.filter((v) => v > 0).reduce((a, b) => a + b, 0),
      parts.filter((v) => v < 0).reduce((a, b) => a + b, 0),
    ];
  });
  const fitted = niceScale(drawn);
  // The fit pads both ends; with nothing below zero the axis starts there.
  const floor = Math.min(...drawn) < 0 ? fitted.domain[0] : 0;
  const scale = {
    domain: [floor, fitted.domain[1]],
    ticks: fitted.ticks.filter((t) => t >= floor),
  };

  const formatTick = (value: number) =>
    Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(0)}k` : value.toFixed(0);

  return (
    <>
      <div className="report-section">
        <div className="report-chart-controls budget-controls">
          {data.budget_applies && (
            <div className="interval-selector" role="group" aria-label="Basis">
              {BASES.map((b) => (
                <button
                  key={b.key}
                  type="button"
                  className={basis === b.key ? "interval-btn active" : "interval-btn"}
                  aria-pressed={basis === b.key}
                  title={b.hint}
                  onClick={() => setBasis(b.key)}
                >
                  {b.label}
                </button>
              ))}
            </div>
          )}
          <div className="interval-selector" role="group" aria-label="Figures">
            <button
              type="button"
              className={asShare ? "interval-btn" : "interval-btn active"}
              aria-pressed={!asShare}
              onClick={() => setAsShare(false)}
            >
              Amounts
            </button>
            <button
              type="button"
              className={asShare ? "interval-btn active" : "interval-btn"}
              aria-pressed={asShare}
              onClick={() => setAsShare(true)}
            >
              % of spending
            </button>
          </div>
        </div>
        {data.filtered && (
          <div className="report-chart-note">
            A filter is on: only the transactions it matches count here, so income no longer
            equals expenses + allocations.
            {!data.budget_applies && " A tag or payee has no budget, so only what is posted shows."}
          </div>
        )}
        {data.capped && (
          <div className="report-chart-note">Showing the most recent {data.months.length} months.</div>
        )}
        <div className="report-summary-row budget-summary">
          <div className="report-summary-item">
            <span className="report-summary-label">Income</span>
            <span className="report-summary-value">{formatAmount(totals.income, currency)}</span>
            <span className="report-summary-planned">
              {basis === "budget" ? "budgeted" : basis === "forecast" ? "received + expected" : "cash received"}
            </span>
          </div>
          <div className="report-summary-item">
            <span className="report-summary-label">Expenses</span>
            <span className="report-summary-value">{formatAmount(totals.expenses, currency)}</span>
            <span className="report-summary-planned">{ofIncome(totals.expenses)}</span>
          </div>
          <div className="report-summary-item">
            <span className="report-summary-label">Allocations</span>
            <span className="report-summary-value">{formatAmount(totals.allocations, currency)}</span>
            <span className="report-summary-planned">{ofIncome(totals.allocations)}</span>
          </div>
          {!data.filtered && (
            <div className="report-summary-item">
              <span className="report-summary-label">
                {basis === "budget" ? "Unallocated" : "Net cash flow"}
              </span>
              <span className="report-summary-value">{formatAmount(totals.netCashFlow, currency)}</span>
              <span className="report-summary-planned">
                {totals.closedMonths} of {totals.months} months closed at zero
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="report-section">
        <h3 className="report-section-title">Where the income went</h3>
        <div className="budget-legend">
          <span><i style={{ background: EXPENSES }} />Expenses</span>
          <span><i style={{ background: ALLOCATIONS }} />Allocations</span>
          <span><i className="tick" />Income</span>
          {hasPlanned && <span className="style-key"><i className="planned" />Planned</span>}
          {hasUnposted && (
            <span className="style-key"><i className="unposted" />Budgeted, not posted</span>
          )}
        </div>
        <div className="report-chart">
          <ResponsiveContainer width="100%" height={300}>
            <ComposedChart
              data={rows}
              margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
              stackOffset="sign"
            >
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: "var(--text-secondary)" }}
                axisLine={{ stroke: "var(--border)" }}
                tickLine={false}
              />
              <YAxis
                domain={scale.domain}
                ticks={scale.ticks}
                tickFormatter={formatTick}
                tick={{ fontSize: 11, fill: "var(--text-secondary)" }}
                axisLine={false}
                tickLine={false}
                width={50}
              />
              <ReferenceLine y={0} stroke="var(--border)" />
              <Tooltip
                cursor={{ fill: "var(--color-bg-secondary)" }}
                content={({ active, payload }) => {
                  const row = active ? (payload?.[0]?.payload as BudgetFlowRow | undefined) : undefined;
                  if (!row) return null;
                  const spent = row.total.expenses.total + row.total.allocations.total;
                  const line = (name: string, of: BudgetLayers, against: number | null) => (
                    <>
                      <div className="budget-tooltip-row">
                        <span>{name}</span>
                        <span>
                          {formatAmount(of.total, currency)}
                          {against !== null && ` · ${formatShare(share(of.total, against), locale)}`}
                        </span>
                      </div>
                      {of.planned !== 0 && (
                        <div className="budget-tooltip-row sub">
                          <span>planned</span>
                          <span>{formatAmount(of.planned, currency)}</span>
                        </div>
                      )}
                      {of.unposted !== 0 && (
                        <div className="budget-tooltip-row sub">
                          <span>budgeted, not posted</span>
                          <span>{formatAmount(of.unposted, currency)}</span>
                        </div>
                      )}
                    </>
                  );
                  return (
                    <div className="budget-tooltip">
                      <div className="budget-tooltip-title">{row.month}</div>
                      {line("Income", row.total.income, null)}
                      {line("Expenses", row.total.expenses, spent)}
                      {line("Allocations", row.total.allocations, spent)}
                    </div>
                  );
                }}
              />
              {/* Always all six, in stacking order: a layer mounted later
                  would be stacked last, above the allocations. An empty layer
                  draws nothing. */}
              <Bar dataKey="expenses" stackId="a" fill={EXPENSES} maxBarSize={26} />
              <Bar
                dataKey="expenses_planned"
                stackId="a"
                fill={EXPENSES}
                stroke={EXPENSES}
                {...PLANNED}
                maxBarSize={26}
              />
              <Bar
                dataKey="expenses_unposted"
                stackId="a"
                fill={EXPENSES}
                stroke={EXPENSES}
                {...UNPOSTED}
                maxBarSize={26}
              />
              <Bar dataKey="allocations" stackId="a" fill={ALLOCATIONS} maxBarSize={26} />
              <Bar
                dataKey="allocations_planned"
                stackId="a"
                fill={ALLOCATIONS}
                stroke={ALLOCATIONS}
                {...PLANNED}
                maxBarSize={26}
              />
              <Bar
                dataKey="allocations_unposted"
                stackId="a"
                fill={ALLOCATIONS}
                stroke={ALLOCATIONS}
                {...UNPOSTED}
                maxBarSize={26}
              />
              <Line
                dataKey="income"
                stroke="none"
                dot={<IncomeTick />}
                activeDot={false}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
          <div className="report-chart-note report-chart-note-below">
            A column that reaches its tick spent the whole income. An allocation below zero is
            money taken back out to cover the month.
            {hasPlanned &&
              " Lighter, dashed parts are planned transactions — press P for actual only."}
            {hasUnposted &&
              " Dotted outlines are budget with nothing posted yet, in months still open."}
          </div>
        </div>
      </div>

      {sankey.links.length > 0 && (
        <div className="report-section">
          <h3 className="report-section-title">Flow over the period</h3>
          <BudgetSankey series={data} basis={basis} asShare={asShare} />
          <div className="report-chart-note report-chart-note-below">
            Click an account marked + to open it into the accounts beneath it, – to close it; any
            other account for its transactions. Point at one to follow its money.
            {sankey.nodes.some((n) => n.kind === "withdrawal") &&
              " A dashed “From” on the left is money taken back out of an allocation in some month — a loan drawn, a withdrawal. What went in stays on the right in full, so Allocations here is more than the net figure in the summary."}
          </div>
        </div>
      )}

      <div className="report-section">
        <h3 className="report-section-title">Envelopes by month</h3>
        <BudgetGrid series={data} asShare={asShare} basis={basis} />
        <div className="report-chart-note report-chart-note-below">
          Darker = more spent. Click a figure for its transactions.
          {asShare && " Shares are of the month's expenses + allocations."}
          {hasPlanned && " Dashed cells include planned transactions."}
          {hasUnposted && " Dotted cells include budget not posted yet; pale ones are mostly that."}
          {basis !== "budget" && " A red corner marks an expense past its budget."}
        </div>
      </div>
    </>
  );
}
