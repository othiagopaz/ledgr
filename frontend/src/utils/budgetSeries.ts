/**
 * Shaping for the budget block of Reports → Charts: the monthly chart, the Sankey and the grid all
 * read the same `/api/budget/series` payload; this turns it into what each one
 * draws. Pure — no accounting happens here, only arranging and ratios.
 */

import type {
  BudgetBasis,
  BudgetSectionKey,
  BudgetSeriesGroup,
  BudgetSeriesMeasures,
  BudgetSeriesResponse,
  BudgetSeriesTotal,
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
// Basis — budget → planned → actual

/**
 * One figure, split into how sure it is. The three parts stack into `total`:
 * what is confirmed (or, on the `budget` basis, the plan itself), what a
 * planned transaction adds, and what only the budget still promises.
 */
export interface BudgetLayers {
  solid: number;
  planned: number;
  unposted: number;
  total: number;
}

type Figures = { value: number; planned: number; unposted: number; allocated: number };

export function layersOf(f: Figures, basis: BudgetBasis): BudgetLayers {
  if (basis === "budget") {
    return { solid: f.allocated, planned: 0, unposted: 0, total: f.allocated };
  }
  const unposted = basis === "forecast" ? f.unposted : 0;
  return {
    solid: cents(f.value - f.planned),
    planned: f.planned,
    unposted,
    total: cents(f.value + unposted),
  };
}

/** The layers of month `i` of an envelope or group. */
export function cellLayers(row: BudgetSeriesMeasures, i: number, basis: BudgetBasis): BudgetLayers {
  return layersOf(
    {
      value: row.value[i],
      planned: row.planned[i],
      unposted: row.unposted[i],
      allocated: row.allocated[i],
    },
    basis,
  );
}

/** An envelope's figure per month on a basis. */
export function basisValues(row: BudgetSeriesMeasures, basis: BudgetBasis): number[] {
  return row.value.map((_, i) => cellLayers(row, i, basis).total);
}

/**
 * What a month has left once everything is counted. Posted: the net cash flow.
 * Forecast: that, with the unposted budget still to come in and go out.
 * Budget: what the plan itself leaves unallocated.
 */
export function monthNet(t: BudgetSeriesTotal, basis: BudgetBasis): number {
  if (basis === "budget") {
    return cents(t.income.allocated - t.expenses.allocated - t.allocations.allocated);
  }
  if (basis === "posted") return t.net_cash_flow;
  return cents(
    t.net_cash_flow + t.income.unposted - t.expenses.unposted - t.allocations.unposted,
  );
}

/**
 * Spent past its budget: only an expense envelope that has one, and only where
 * transactions are what is shown.
 */
export function overBudget(row: BudgetSeriesMeasures, i: number): number {
  const over = row.value[i] - row.allocated[i];
  return row.allocated[i] > 0 && over > 0.005 ? cents(over) : 0;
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

export function periodTotals(
  series: BudgetSeriesResponse,
  basis: BudgetBasis = "posted",
): BudgetPeriodTotals {
  const of = (key: BudgetSectionKey) =>
    cents(sum(series.totals.map((t) => layersOf(t[key], basis).total)));
  const nets = series.totals.map((t) => monthNet(t, basis));
  return {
    income: of("income"),
    expenses: of("expenses"),
    allocations: of("allocations"),
    netCashFlow: cents(sum(nets)),
    closedMonths: nets.filter((n) => Math.abs(n) < 0.005).length,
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
export function spendingBase(
  series: BudgetSeriesResponse,
  basis: BudgetBasis = "posted",
): number[] {
  return series.totals.map((t) =>
    cents(layersOf(t.expenses, basis).total + layersOf(t.allocations, basis).total),
  );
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
  /**
   * Each column in its layers: the solid part, what planned transactions add,
   * and what only the budget still promises.
   */
  expenses: number;
  expenses_planned: number;
  expenses_unposted: number;
  allocations: number;
  allocations_planned: number;
  allocations_unposted: number;
  income: number;
  /** Whole figures, with their layers — what the tooltip reports. */
  total: { expenses: BudgetLayers; allocations: BudgetLayers; income: BudgetLayers };
}

export function flowRows(
  series: BudgetSeriesResponse,
  basis: BudgetBasis = "posted",
  locale?: string,
): BudgetFlowRow[] {
  const labels = monthLabels(series.months, locale);
  return series.totals.map((t, i) => {
    const expenses = layersOf(t.expenses, basis);
    const allocations = layersOf(t.allocations, basis);
    const income = layersOf(t.income, basis);
    return {
      month: t.month,
      label: labels[i],
      expenses: expenses.solid,
      expenses_planned: expenses.planned,
      expenses_unposted: expenses.unposted,
      allocations: allocations.solid,
      allocations_planned: allocations.planned,
      allocations_unposted: allocations.unposted,
      income: income.total,
      total: { expenses, allocations, income },
    };
  });
}

// ---------------------------------------------------------------------------
// The account tree

/**
 * An account in the budget's tree: a group, an account beneath it, an
 * envelope. Its figures are those of everything under it.
 */
export interface BudgetNode extends BudgetSeriesMeasures {
  account: string;
  label: string;
  children: BudgetNode[];
  /**
   * The node's own envelope, listed beside its sub-accounts (an account that
   * is budgeted itself *and* has budgeted children). Shares its parent's
   * `account`; never opens.
   */
  direct?: boolean;
}

const MEASURES = ["value", "planned", "unposted", "allocated"] as const;

/** Sort key: how much the row is on the fullest reading (posted + unposted). */
const weight = (row: BudgetSeriesMeasures) => Math.abs(sum(row.value) + sum(row.unposted));

/**
 * A group as a tree, one level per account component:
 * `Expenses:Needs` → `House` → `Rent`. The payload lists a group's envelopes
 * flat; this folds them under every account on the way down.
 */
export function budgetTree(group: BudgetSeriesGroup): BudgetNode {
  const months = group.value.length;
  const blank = (account: string, label: string): BudgetNode => ({
    account,
    label,
    value: Array(months).fill(0),
    planned: Array(months).fill(0),
    unposted: Array(months).fill(0),
    allocated: Array(months).fill(0),
    children: [],
  });
  const add = (into: BudgetSeriesMeasures, row: BudgetSeriesMeasures) => {
    for (const m of MEASURES) into[m] = into[m].map((v, i) => cents(v + row[m][i]));
  };

  const root: BudgetNode = { ...blank(group.account, group.label), ...pick(group) };
  const own = new Map<BudgetNode, BudgetSeriesMeasures>();
  for (const envelope of group.children) {
    let node = root;
    const rest = envelope.account.slice(group.account.length + 1);
    for (const part of rest ? rest.split(":") : []) {
      const account = `${node.account}:${part}`;
      let next = node.children.find((c) => c.account === account);
      if (!next) node.children.push((next = blank(account, part)));
      add(next, envelope);
      node = next;
    }
    own.set(node, envelope);
  }

  const finish = (node: BudgetNode) => {
    // Budgeted itself and above budgeted accounts: its own part is a row too.
    const self = own.get(node);
    if (self && node.children.length > 0) {
      node.children.push({
        ...blank(node.account, `${node.label} (direct)`),
        ...pick(self),
        direct: true,
      });
    }
    node.children.forEach(finish);
    node.children.sort((x, y) => weight(y) - weight(x) || x.account.localeCompare(y.account));
  };
  finish(root);
  return root;
}

function pick(row: BudgetSeriesMeasures): BudgetSeriesMeasures {
  return {
    value: [...row.value],
    planned: [...row.planned],
    unposted: [...row.unposted],
    allocated: [...row.allocated],
  };
}

/**
 * What is open before anyone clicks. Where a section's groups are a coarse
 * split (`Expenses:Needs`, `Expenses:Wants`) they start opened into the
 * accounts beneath them; a section with more than `maxOpenGroups` groups is
 * already that detailed and starts closed.
 */
export function defaultOpenAccounts(
  series: BudgetSeriesResponse,
  maxOpenGroups = 6,
): Set<string> {
  const open = new Set<string>();
  for (const key of ["expenses", "allocations"] as const) {
    const groups = sectionGroups(series, key);
    if (groups.length > maxOpenGroups) continue;
    for (const g of groups) if (budgetTree(g).children.length >= 2) open.add(g.account);
  }
  return open;
}

// ---------------------------------------------------------------------------
// Sankey

export type SankeyKind =
  | "income"      // an income source
  | "withdrawal"  // money that came back out of an account
  | "cash"        // cash drawn down, or left over
  | "pool"        // everything available
  | "expenses"
  | "allocations";

export interface BudgetSankeyNode {
  name: string;
  kind: SankeyKind;
  /**
   * True for a node that passes its money on: the pool, the two sections, and
   * any account opened into the accounts beneath it.
   */
  hub?: boolean;
  /** The account behind the node — none for the pool, the sections, cash. */
  account?: string;
  /** Has accounts beneath it that can be drawn: a click opens or closes it. */
  openable?: boolean;
  open?: boolean;
  /** What `isOpen` is asked about it: its account, or `from:<account>`. */
  openKey?: string;
  /** Its figure over the period, in its layers. */
  layers?: BudgetLayers;
}

export interface BudgetSankey {
  nodes: BudgetSankeyNode[];
  links: { source: number; target: number; value: number }[];
  /** Everything that came in — what a link's share is measured against. */
  inflow: number;
  /** How many columns the nodes fall into, sources to deepest leaf. */
  columns: number;
}

// -- Step 1: classify — what went into each account, what came back out ----

/**
 * How a section's negative figures are read. A Sankey cannot draw a negative
 * flow, so money that came back out of an account has to be told apart from
 * money that went in — and what "came back out" means depends on the section.
 */
type FlowRule =
  /** An account is its own net figure; nothing is split. */
  | "net"
  /** Envelope by envelope, over the period: a negative month nets against the others. */
  | "period"
  /** Envelope by envelope, month by month: every negative month came back out. */
  | "monthly";

const FLOW_RULE: Record<BudgetSectionKey, FlowRule> = {
  // Income is one figure per source, as it is everywhere else.
  income: "net",
  // A negative month is a refund, which undoes a purchase.
  expenses: "period",
  // A negative month is a withdrawal or a loan drawn: a funding event of its
  // own, whatever was paid in other months.
  allocations: "monthly",
};

/** An account of the budget tree with its money told apart by direction. */
export interface FlowNode {
  account: string;
  label: string;
  /** The account's own envelope, listed beside its sub-accounts. */
  direct?: boolean;
  /** What went into it, and what came back out of it — both positive. */
  into: BudgetLayers;
  out: BudgetLayers;
  children: FlowNode[];
}

export type BudgetFlows = Record<BudgetSectionKey, FlowNode[]>;

const noLayers = (): BudgetLayers => ({ solid: 0, planned: 0, unposted: 0, total: 0 });
const addLayers = (to: BudgetLayers, more: BudgetLayers, sign = 1) => {
  for (const k of ["solid", "planned", "unposted", "total"] as const) {
    to[k] = cents(to[k] + sign * more[k]);
  }
};

/**
 * Every group of every section as a tree of `FlowNode`s, on a basis. Under
 * `period` and `monthly` a parent is the sum of its envelopes, so an account's
 * sides always add up from the accounts beneath it; under `net` each account
 * stands for its own figure.
 */
export function classifyFlows(series: BudgetSeriesResponse, basis: BudgetBasis): BudgetFlows {
  const classify = (node: BudgetNode, rule: FlowRule): FlowNode => {
    const flow: FlowNode = {
      account: node.account,
      label: node.label,
      ...(node.direct ? { direct: true } : {}),
      into: noLayers(),
      out: noLayers(),
      children: node.children.map((child) => classify(child, rule)),
    };
    /** A figure goes to the side its sign says, as a positive amount. */
    const place = (l: BudgetLayers) =>
      l.total >= 0 ? addLayers(flow.into, l) : addLayers(flow.out, l, -1);
    const months = node.value.map((_, i) => cellLayers(node, i, basis));
    if (rule !== "net" && flow.children.length > 0) {
      for (const child of flow.children) {
        addLayers(flow.into, child.into);
        addLayers(flow.out, child.out);
      }
    } else if (rule === "monthly") {
      months.forEach(place);
    } else {
      const period = noLayers();
      months.forEach((l) => addLayers(period, l));
      place(period);
    }
    return flow;
  };
  const section = (key: BudgetSectionKey) =>
    sectionGroups(series, key).map((g) => classify(budgetTree(g), FLOW_RULE[key]));
  return {
    income: section("income"),
    expenses: section("expenses"),
    allocations: section("allocations"),
  };
}

// -- Step 2: draw — nodes and links, as deep as the reader opened them ------

/** One of the four ways an account appears in the diagram. */
interface FlowSide {
  kind: SankeyKind;
  /** Which of the account's two figures it is drawn by. */
  amount: "into" | "out";
  /** Set apart from the account's own key, so each side opens on its own. */
  keyPrefix: string;
  /** Before the name of the node next to the pool. */
  namePrefix: string;
}

const SIDES = {
  income: { kind: "income", amount: "into", keyPrefix: "", namePrefix: "" },
  withdrawal: { kind: "withdrawal", amount: "out", keyPrefix: "from:", namePrefix: "From " },
  expenses: { kind: "expenses", amount: "into", keyPrefix: "", namePrefix: "" },
  allocations: { kind: "allocations", amount: "into", keyPrefix: "", namePrefix: "" },
} satisfies Record<string, FlowSide>;

/**
 * The accounts a node opens into on a side — none if it cannot be opened:
 * the parts must add up to the whole, or the flows would not. (They always do
 * under `period` and `monthly`; under `net` they do unless one is negative.)
 */
function flowParts(node: FlowNode, side: FlowSide): FlowNode[] {
  if (node.direct) return [];
  const parts = node.children.filter((c) => c[side.amount].total > 0);
  const whole = sum(parts.map((c) => c[side.amount].total));
  return parts.length > 0 && Math.abs(whole - node[side.amount].total) < 0.005 ? parts : [];
}

/**
 * The diagram of a classified period:
 *
 *   sources → Available → Expenses / Allocations → groups → accounts → …
 *
 * How deep each branch goes is the reader's choice: `isOpen(key)` says which
 * nodes are opened into the accounts beneath them (see `openKey`). Sources
 * are the income and whatever came back out of an account (`From Loans`), and
 * open to the left; destinations are what went into one, and open to the
 * right. Whatever the two sides differ by is cash — drawn down if more went
 * out than came in, kept if less.
 *
 * `maxPerSection` keeps a detailed plan readable: the smallest groups past it
 * fold into one "Other" node.
 */
export function drawBudgetSankey(
  flows: BudgetFlows,
  isOpen: (key: string) => boolean = () => false,
  maxPerSection = 10,
): BudgetSankey {
  const nodes: BudgetSankeyNode[] = [];
  const links: BudgetSankey["links"] = [];
  const depth = { left: 1, right: 0 };

  /** Adds an account's node on a side; returns its index and what it opens into. */
  const place = (node: FlowNode, side: FlowSide, nextToPool: boolean) => {
    const parts = flowParts(node, side);
    const openKey = side.keyPrefix + node.account;
    const open = parts.length > 0 && isOpen(openKey);
    nodes.push({
      name: (nextToPool ? side.namePrefix : "") + node.label,
      kind: side.kind,
      account: node.account,
      layers: node[side.amount],
      ...(parts.length > 0 ? { openable: true, open, openKey } : {}),
      ...(open ? { hub: true } : {}),
    });
    return { index: nodes.length - 1, parts: open ? parts : [] };
  };
  /** A source and, if opened, the accounts that make it up, to its left. */
  const source = (node: FlowNode, side: FlowSide, level = 1): number => {
    depth.left = Math.max(depth.left, level);
    const { index, parts } = place(node, side, level === 1);
    for (const part of parts) {
      links.push({
        source: source(part, side, level + 1),
        target: index,
        value: part[side.amount].total,
      });
    }
    return index;
  };
  /** A destination and, if opened, the accounts beneath it, to its right. */
  const destination = (node: FlowNode, side: FlowSide, from: number, level = 2) => {
    depth.right = Math.max(depth.right, level);
    const { index, parts } = place(node, side, false);
    links.push({ source: from, target: index, value: node[side.amount].total });
    for (const part of parts) destination(part, side, index, level + 1);
  };

  // What came in: the income, then whatever came back out of an account.
  const feeds: { index: number; value: number }[] = [];
  for (const g of flows.income) {
    if (g.into.total > 0) feeds.push({ index: source(g, SIDES.income), value: g.into.total });
  }
  const sections = ["expenses", "allocations"] as const;
  const outflows = { expenses: [] as FlowNode[], allocations: [] as FlowNode[] };
  const folded = { expenses: 0, allocations: 0 };
  for (const key of sections) {
    for (const g of flows[key]) {
      if (g.out.total > 0) feeds.push({ index: source(g, SIDES.withdrawal), value: g.out.total });
    }
    const kept = flows[key]
      .filter((g) => g.into.total > 0)
      .sort((a, b) => b.into.total - a.into.total);
    outflows[key] = kept.slice(0, maxPerSection);
    folded[key] = cents(sum(kept.slice(maxPerSection).map((g) => g.into.total)));
  }
  const spent = (key: (typeof sections)[number]) =>
    cents(sum(outflows[key].map((g) => g.into.total)) + folded[key]);

  const gap = cents(sum(feeds.map((f) => f.value)) - spent("expenses") - spent("allocations"));
  if (gap < 0) {
    feeds.push({ index: nodes.push({ name: "From cash", kind: "cash" }) - 1, value: -gap });
  }
  const inflow = cents(sum(feeds.map((f) => f.value)));
  if (inflow <= 0) return { nodes: [], links: [], inflow: 0, columns: 0 };

  const pool = nodes.push({ name: "Available", kind: "pool", hub: true }) - 1;
  for (const f of feeds) links.push({ source: f.index, target: pool, value: f.value });

  // Where it went: each section, its groups, and what is left over.
  for (const key of sections) {
    if (spent(key) <= 0) continue;
    const name = key === "expenses" ? "Expenses" : "Allocations";
    const hub = nodes.push({ name, kind: key, hub: true }) - 1;
    links.push({ source: pool, target: hub, value: spent(key) });
    for (const g of outflows[key]) destination(g, SIDES[key], hub);
    if (folded[key] > 0) {
      depth.right = Math.max(depth.right, 2);
      const other = nodes.push({ name: `Other ${key}`, kind: key }) - 1;
      links.push({ source: hub, target: other, value: folded[key] });
    }
  }
  if (gap > 0) {
    depth.right = Math.max(depth.right, 1);
    const kept = nodes.push({ name: "Kept in cash", kind: "cash" }) - 1;
    links.push({ source: pool, target: kept, value: gap });
  }

  return { nodes, links, inflow, columns: depth.left + 1 + depth.right };
}

/**
 * Where the money came from and where it went, over the whole period:
 * `classifyFlows`, then `drawBudgetSankey`.
 */
export function buildBudgetSankey(
  series: BudgetSeriesResponse,
  basis: BudgetBasis = "posted",
  isOpen: (key: string) => boolean = () => false,
  maxPerSection = 10,
): BudgetSankey {
  return drawBudgetSankey(classifyFlows(series, basis), isOpen, maxPerSection);
}

/**
 * The nodes lit when one is pointed at: itself, the way back to the pool, and
 * everything it opens into — its money's whole path. Pointing at the pool
 * lights everything.
 */
export function sankeyPath(sankey: BudgetSankey, index: number): Set<number> {
  const pool = sankey.nodes.findIndex((n) => n.kind === "pool");
  const lit = new Set<number>([index]);
  if (index === pool) return new Set(sankey.nodes.map((_, i) => i));
  const walk = (from: number, forward: boolean) => {
    for (const l of sankey.links) {
      const [here, there] = forward ? [l.source, l.target] : [l.target, l.source];
      if (here !== from || lit.has(there)) continue;
      lit.add(there);
      // The pool joins every path: reach it, do not go through it.
      if (there !== pool) walk(there, forward);
    }
  };
  walk(index, true);
  walk(index, false);
  return lit;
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
