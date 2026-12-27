/**
 * Shaping for Reports → Budget: the monthly chart, the Sankey and the grid all
 * read the same `/api/budget/series` payload; this turns it into what each one
 * draws. Pure — no accounting happens here, only arranging and ratios.
 */

import type {
  BudgetSectionKey,
  BudgetSeriesGroup,
  BudgetSeriesResponse,
} from "../types";

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const cents = (value: number) => Math.round(value * 100) / 100;

export function sectionGroups(
  series: BudgetSeriesResponse,
  key: BudgetSectionKey,
): BudgetSeriesGroup[] {
  return series.sections.find((s) => s.key === key)?.groups ?? [];
}

// ---------------------------------------------------------------------------
// Months

/** "Jan", or "Jan 26" when the period spans more than one year. */
export function monthLabels(months: string[], locale = "en-US"): string[] {
  const years = new Set(months.map((m) => m.slice(0, 4)));
  return months.map((m) => {
    const date = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1);
    const name = date.toLocaleString(locale, { month: "short" }).replace(".", "");
    const label = name.charAt(0).toUpperCase() + name.slice(1);
    return years.size > 1 ? `${label} ${m.slice(2, 4)}` : label;
  });
}

// ---------------------------------------------------------------------------
// Period totals

export interface BudgetPeriodTotals {
  income: number;
  expenses: number;
  allocations: number;
  netCashFlow: number;
  /** Months whose cash closed at zero, out of `months`. */
  closedMonths: number;
  months: number;
}

export function periodTotals(series: BudgetSeriesResponse): BudgetPeriodTotals {
  return {
    income: cents(sum(series.totals.map((t) => t.income.value))),
    expenses: cents(sum(series.totals.map((t) => t.expenses.value))),
    allocations: cents(sum(series.totals.map((t) => t.allocations.value))),
    netCashFlow: cents(sum(series.totals.map((t) => t.net_cash_flow))),
    closedMonths: series.totals.filter((t) => Math.abs(t.net_cash_flow) < 0.005).length,
    months: series.totals.length,
  };
}

// ---------------------------------------------------------------------------
// Share of the spending

/**
 * What a month's shares are measured against: everything that left the pool,
 * expenses plus allocations. In a month that closed at zero that is the
 * income; unlike the income it still means something under a filter.
 */
export function spendingBase(series: BudgetSeriesResponse): number[] {
  return series.totals.map((t) => cents(t.expenses.value + t.allocations.value));
}

/** `value / base`, or null when there is no base to be a share of. */
export function share(value: number, base: number): number | null {
  return base > 0 ? value / base : null;
}

// ---------------------------------------------------------------------------
// Monthly chart

export interface BudgetFlowRow {
  month: string;
  label: string;
  /** Confirmed part of each column, and what planned adds to it. */
  expenses: number;
  expenses_planned: number;
  allocations: number;
  allocations_planned: number;
  income: number;
  /** Whole figures — what the tooltip reports. */
  total: { expenses: number; allocations: number; income: number };
}

export function flowRows(series: BudgetSeriesResponse, locale?: string): BudgetFlowRow[] {
  const labels = monthLabels(series.months, locale);
  return series.totals.map((t, i) => ({
    month: t.month,
    label: labels[i],
    expenses: cents(t.expenses.value - t.expenses.planned),
    expenses_planned: t.expenses.planned,
    allocations: cents(t.allocations.value - t.allocations.planned),
    allocations_planned: t.allocations.planned,
    income: t.income.value,
    total: {
      expenses: t.expenses.value,
      allocations: t.allocations.value,
      income: t.income.value,
    },
  }));
}

// ---------------------------------------------------------------------------
// Sankey

export type SankeyKind =
  | "income"      // an income source
  | "withdrawal"  // an allocation that, net, gave money back
  | "cash"        // cash drawn down, or left over
  | "pool"        // everything available
  | "expenses"
  | "allocations";

export interface BudgetSankeyNode {
  name: string;
  kind: SankeyKind;
  /** True for the two section nodes and the pool — the diagram's spine. */
  hub?: boolean;
}

export interface BudgetSankey {
  nodes: BudgetSankeyNode[];
  links: { source: number; target: number; value: number }[];
  /** Everything that came in — what a link's share is measured against. */
  inflow: number;
}

/**
 * Where the money came from and where it went, over the whole period.
 *
 *   sources → Available → Expenses / Allocations → their groups
 *
 * A Sankey cannot draw a negative flow, and it does not need to: an allocation
 * group that is net negative over the period *gave money back* (a withdrawal,
 * a loan drawn), so it is a source on the left, beside the income. Whatever
 * the two sides differ by is cash — drawn down if more went out than came in,
 * kept if less.
 *
 * `maxPerSection` keeps the right-hand column readable: the smallest groups
 * past it fold into one "Other" node.
 */
export function buildBudgetSankey(
  series: BudgetSeriesResponse,
  maxPerSection = 10,
): BudgetSankey {
  const total = (g: BudgetSeriesGroup) => cents(sum(g.value));

  const sources: { name: string; kind: SankeyKind; value: number }[] = [];
  for (const g of sectionGroups(series, "income")) {
    if (total(g) > 0) sources.push({ name: g.label, kind: "income", value: total(g) });
  }

  const outflows: Record<"expenses" | "allocations", { name: string; value: number }[]> = {
    expenses: [],
    allocations: [],
  };
  for (const key of ["expenses", "allocations"] as const) {
    const kept: { name: string; value: number }[] = [];
    for (const g of sectionGroups(series, key)) {
      const value = total(g);
      if (value > 0) kept.push({ name: g.label, value });
      else if (value < 0) {
        sources.push({ name: `From ${g.label}`, kind: "withdrawal", value: -value });
      }
    }
    kept.sort((a, b) => b.value - a.value);
    const rest = kept.slice(maxPerSection);
    outflows[key] = kept.slice(0, maxPerSection);
    if (rest.length) {
      outflows[key].push({
        name: `Other ${key}`,
        value: cents(sum(rest.map((r) => r.value))),
      });
    }
  }

  const spent = {
    expenses: cents(sum(outflows.expenses.map((o) => o.value))),
    allocations: cents(sum(outflows.allocations.map((o) => o.value))),
  };
  const gap = cents(sum(sources.map((s) => s.value)) - spent.expenses - spent.allocations);
  if (gap < 0) sources.push({ name: "From cash", kind: "cash", value: -gap });
  const inflow = cents(sum(sources.map((s) => s.value)));
  if (inflow <= 0) return { nodes: [], links: [], inflow: 0 };

  const nodes: BudgetSankeyNode[] = [];
  const links: BudgetSankey["links"] = [];
  const add = (node: BudgetSankeyNode) => nodes.push(node) - 1;

  const sourceIds = sources.map((s) => add({ name: s.name, kind: s.kind }));
  const pool = add({ name: "Available", kind: "pool", hub: true });
  sources.forEach((s, i) => links.push({ source: sourceIds[i], target: pool, value: s.value }));

  for (const key of ["expenses", "allocations"] as const) {
    if (spent[key] <= 0) continue;
    const hub = add({ name: key === "expenses" ? "Expenses" : "Allocations", kind: key, hub: true });
    links.push({ source: pool, target: hub, value: spent[key] });
    for (const o of outflows[key]) {
      links.push({ source: hub, target: add({ name: o.name, kind: key }), value: o.value });
    }
  }
  if (gap > 0) {
    links.push({ source: pool, target: add({ name: "Kept in cash", kind: "cash" }), value: gap });
  }

  return { nodes, links, inflow };
}

// ---------------------------------------------------------------------------
// Display

/** A figure short enough for a grid cell: "5,6k", "412", "·" for nothing. */
export function formatCompact(value: number, locale = "en-US"): string {
  const abs = Math.abs(value);
  if (abs < 0.5) return "·";
  if (abs < 1000) return Math.round(value).toLocaleString(locale);
  const digits = abs < 100_000 ? 1 : 0;
  return (
    (value / 1000).toLocaleString(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }) + "k"
  );
}

/** "27%", "4,2%" below ten, "–" when there is nothing to be a share of. */
export function formatShare(value: number | null, locale = "en-US"): string {
  if (value === null) return "–";
  const pct = value * 100;
  if (pct === 0) return "·";
  // Too small to print as a figure, but not nothing.
  if (Math.abs(pct) < 0.05) return "<" + (0.1).toLocaleString(locale) + "%";
  // One decimal below ten — decided on the rounded figure, so 9,96 reads
  // "10%" and not "10,0%".
  const digits = Math.abs(Math.round(pct * 10) / 10) < 10 ? 1 : 0;
  return (
    pct.toLocaleString(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }) + "%"
  );
}

/**
 * How strongly to tint a cell, 0–1. Square-root scaled, so the one very large
 * figure of a section does not leave every other cell looking empty.
 */
export function heat(value: number, max: number): number {
  if (!(value > 0) || !(max > 0)) return 0;
  return 0.06 + 0.78 * Math.sqrt(Math.min(1, value / max));
}
