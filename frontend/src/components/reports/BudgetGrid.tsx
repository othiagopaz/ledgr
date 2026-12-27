import { Fragment } from "react";
import { useAppStore } from "../../stores/appStore";
import { formatAmount, getLocale } from "../../utils/format";
import { periodToDateRange } from "../../utils/dateUtils";
import {
  formatCompact,
  formatShare,
  heat,
  monthLabels,
  sectionGroups,
  share,
  spendingBase,
} from "../../utils/budgetSeries";
import type {
  BudgetSeriesEnvelope,
  BudgetSeriesResponse,
} from "../../types";

interface Props {
  series: BudgetSeriesResponse;
  /** Show each figure as its share of the month's spending. */
  asShare: boolean;
}

const SECTIONS = ["expenses", "allocations"] as const;
const total = (values: number[]) => values.reduce((a, b) => a + b, 0);

/**
 * Envelopes by month: one row per parent account, tinted by size, opening into
 * its sub-accounts. Expenses and allocations share the table because together
 * they are where the income went — which is also what a share is measured
 * against (see `spendingBase`).
 */
export default function BudgetGrid({ series, asShare }: Props) {
  const currency = series.operating_currency;
  const locale = getLocale(currency);
  const expandAll = useAppStore((s) => s.budgetReportExpandAll);
  const expanded = useAppStore((s) => s.budgetReportExpanded);
  const toggleGroup = useAppStore((s) => s.toggleBudgetReportGroup);
  const setExpandAll = useAppStore((s) => s.setBudgetReportExpandAll);
  const openDrill = useAppStore((s) => s.openDrill);

  const labels = monthLabels(series.months, locale);
  const base = spendingBase(series);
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

  const cells = (row: BudgetSeriesEnvelope, max: number) => (
    <>
      {row.value.map((value, i) => {
        const tint = heat(metric(value, base[i]), max);
        const classes = [
          "budget-grid-cell",
          value !== 0 ? "report-table-drill" : "",
          tint > 0.5 ? "strong" : "",
          value < 0 ? "negative" : "",
          row.planned[i] !== 0 ? "planned" : "",
        ];
        return (
          <td
            key={series.months[i]}
            className={classes.filter(Boolean).join(" ")}
            style={{ "--heat": tint } as React.CSSProperties}
            title={`${row.label} · ${labels[i]}: ${formatAmount(value, currency)}${
              row.planned[i] !== 0
                ? ` (${formatAmount(row.planned[i], currency)} planned)`
                : ""
            }`}
            onClick={value !== 0 ? () => drill(row, i) : undefined}
          >
            {figure(value, base[i])}
          </td>
        );
      })}
      <td className="budget-grid-total">{figure(total(row.value), baseTotal)}</td>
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
            const totals = series.totals.map((t) => t[key].value);
            // One scale per section: allocations hold the occasional very
            // large figure, which would wash the expenses out.
            const max = Math.max(
              0,
              ...groups.flatMap((g) => g.value.map((v, i) => metric(v, base[i]))),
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
                        {cells(group, max)}
                      </tr>
                      {open &&
                        group.children.map((child) => (
                          <tr key={child.account} className="budget-grid-child">
                            <th className="budget-grid-name">{child.label}</th>
                            {cells(child, max)}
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
