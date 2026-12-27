import { Fragment } from "react";
import { useAppStore } from "../../stores/appStore";
import { formatAmount, getLocale } from "../../utils/format";
import { periodToDateRange } from "../../utils/dateUtils";
import {
  basisValues,
  cellLayers,
  formatCompact,
  formatShare,
  heat,
  layersOf,
  monthLabels,
  overBudget,
  sectionGroups,
  share,
  spendingBase,
} from "../../utils/budgetSeries";
import type {
  BudgetBasis,
  BudgetSectionKey,
  BudgetSeriesEnvelope,
  BudgetSeriesResponse,
} from "../../types";

interface Props {
  series: BudgetSeriesResponse;
  /** Show each figure as its share of the month's spending. */
  asShare: boolean;
  /** Posted, forecast or the budget alone — see `BudgetBasis`. */
  basis: BudgetBasis;
}

const SECTIONS = ["expenses", "allocations"] as const;
const total = (values: number[]) => values.reduce((a, b) => a + b, 0);

/**
 * Envelopes by month: one row per parent account, tinted by size, opening into
 * its sub-accounts. Expenses and allocations share the table because together
 * they are where the income went — which is also what a share is measured
 * against (see `spendingBase`).
 */
export default function BudgetGrid({ series, asShare, basis }: Props) {
  const currency = series.operating_currency;
  const locale = getLocale(currency);
  const expandAll = useAppStore((s) => s.budgetReportExpandAll);
  const expanded = useAppStore((s) => s.budgetReportExpanded);
  const toggleGroup = useAppStore((s) => s.toggleBudgetReportGroup);
  const setExpandAll = useAppStore((s) => s.setBudgetReportExpandAll);
  const openDrill = useAppStore((s) => s.openDrill);

  const labels = monthLabels(series.months, locale);
  const base = spendingBase(series, basis);
  const baseTotal = total(base);
  const isOpen = (account: string) => expanded[account] ?? expandAll;
  const anyOpen = SECTIONS.some((key) =>
    sectionGroups(series, key).some((g) => g.children.length > 0 && isOpen(g.account)),
  );

  const figure = (value: number, against: number) =>
    asShare ? formatShare(share(value, against), locale) : formatCompact(value, locale);
  /** What the tint follows: the share in share mode, the amount otherwise. */
  const metric = (value: number, against: number) =>
    asShare ? (share(value, against) ?? 0) : value;

  const drill = (row: BudgetSeriesEnvelope, i: number) => {
    const { from_date, to_date } = periodToDateRange(series.months[i]);
    openDrill({
      account: row.account,
      fromDate: from_date,
      toDate: to_date,
      label: `${row.account.split(":").slice(1).join(":")} · ${series.months[i]}`,
    });
  };

  const cells = (row: BudgetSeriesEnvelope, key: BudgetSectionKey, max: number) => (
    <>
      {row.value.map((posted, i) => {
        const layers = cellLayers(row, i, basis);
        const value = layers.total;
        // Mostly budget with nothing behind it yet: drawn hollow, like the
        // outline in the chart — the size is a promise, not a fact.
        const hollow = Math.abs(layers.unposted) > Math.abs(value) / 2;
        const tint = heat(metric(value, base[i]), max) * (hollow ? 0.3 : 1);
        // Past its budget — a reading of transactions, so not on the plan itself.
        const over = key === "expenses" && basis !== "budget" ? overBudget(row, i) : 0;
        // Only transactions can be opened; a cell holding budget alone has none.
        const drillable = posted !== 0;
        const classes = [
          "budget-grid-cell",
          drillable ? "report-table-drill" : "",
          tint > 0.5 ? "strong" : "",
          value < 0 ? "negative" : "",
          layers.unposted !== 0 ? "unposted" : layers.planned !== 0 ? "planned" : "",
          hollow ? "hollow" : "",
          over > 0 ? "over" : "",
        ];
        const detail = [
          layers.planned !== 0 ? `${formatAmount(layers.planned, currency)} planned` : "",
          layers.unposted !== 0
            ? `${formatAmount(layers.unposted, currency)} budgeted, not posted`
            : "",
          over > 0
            ? `${formatAmount(over, currency)} over a budget of ${formatAmount(row.allocated[i], currency)}`
            : "",
        ].filter(Boolean);
        return (
          <td
            key={series.months[i]}
            className={classes.filter(Boolean).join(" ")}
            style={{ "--heat": tint } as React.CSSProperties}
            title={`${row.label} · ${labels[i]}: ${formatAmount(value, currency)}${
              detail.length ? ` (${detail.join(", ")})` : ""
            }`}
            onClick={drillable ? () => drill(row, i) : undefined}
          >
            {figure(value, base[i])}
          </td>
        );
      })}
      <td className="budget-grid-total">
        {figure(total(basisValues(row, basis)), baseTotal)}
      </td>
    </>
  );

  return (
    <div className="budget-grid-wrap">
      <table className="budget-grid">
        <thead>
          <tr>
            <th className="budget-grid-name">
              <button
                type="button"
                className="budget-link-btn"
                onClick={() => setExpandAll(!anyOpen)}
              >
                {anyOpen ? "Collapse all" : "Expand all"}
              </button>
            </th>
            {labels.map((label, i) => (
              <th key={series.months[i]}>{label}</th>
            ))}
            <th className="budget-grid-total">Total</th>
          </tr>
        </thead>
        <tbody>
          {SECTIONS.map((key) => {
            const groups = sectionGroups(series, key);
            if (groups.length === 0) return null;
            const totals = series.totals.map((t) => layersOf(t[key], basis).total);
            // One scale per section: allocations hold the occasional very
            // large figure, which would wash the expenses out.
            const max = Math.max(
              0,
              ...groups.flatMap((g) => basisValues(g, basis).map((v, i) => metric(v, base[i]))),
            );
            return (
              <Fragment key={key}>
                <tr className="budget-grid-section">
                  <th className="budget-grid-name">
                    {key === "expenses" ? "Expenses" : "Allocations"}
                  </th>
                  {totals.map((value, i) => (
                    <td key={series.months[i]}>{figure(value, base[i])}</td>
                  ))}
                  <td className="budget-grid-total">{figure(total(totals), baseTotal)}</td>
                </tr>
                {groups.map((group) => {
                  const open = group.children.length > 0 && isOpen(group.account);
                  return (
                    <Fragment key={group.account}>
                      <tr>
                        <th className="budget-grid-name">
                          {group.children.length > 0 ? (
                            <button
                              type="button"
                              className="budget-grid-toggle"
                              aria-expanded={open}
                              onClick={() => toggleGroup(group.account)}
                            >
                              <span className={open ? "chevron open" : "chevron"} aria-hidden="true">
                                ›
                              </span>
                              {group.label}
                            </button>
                          ) : (
                            <span className="budget-grid-leaf">{group.label}</span>
                          )}
                        </th>
                        {cells(group, key, max)}
                      </tr>
                      {open &&
                        group.children.map((child) => (
                          <tr key={child.account} className="budget-grid-child">
                            <th className="budget-grid-name">{child.label}</th>
                            {cells(child, key, max)}
                          </tr>
                        ))}
                    </Fragment>
                  );
                })}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
