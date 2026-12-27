/**
 * Row shaping for the Net Worth chart.
 *
 * The backend answers two running series — actual and planned — each with a
 * point only for the periods that had transactions of that kind.  The chart
 * draws **one mark per measure**: with the planned layer on, each is actual +
 * planned.  Actual-only is what the global Planned toggle is for, so the chart
 * never draws the two side by side.
 *
 * - Net worth, the headline, is a column: its actual part solid, what planned
 *   entries add stacked on top in a lighter, dashed style.
 * - Assets and liabilities, its components, are lines: solid for as long as
 *   nothing planned weighs in, dashed from there on.
 */

import type { NetWorthPoint } from "../types";

export type NetWorthMeasures = Pick<
  NetWorthPoint,
  "assets" | "liabilities" | "net_worth"
>;

export interface NetWorthRow {
  period: string;
  /** Solid stretch of a line — null once planned entries are part of it. */
  assets: number | null;
  liabilities: number | null;
  /** Dashed stretch — starts on the last solid point, so the two connect. */
  assets_planned: number | null;
  liabilities_planned: number | null;
  /** Net worth column: the solid part, and what planned adds on top of it. */
  net_worth: number;
  net_worth_planned: number;
  /** Planned entries *lower* net worth here, so there is nothing to stack:
   *  the column is the combined figure and is drawn planned-style as a whole. */
  net_worth_cut: boolean;
  /** What the line shows for this period. */
  total: NetWorthMeasures;
  /** The planned part of `total` (all zero on the solid stretch). */
  planned: NetWorthMeasures;
}

const ZERO: NetWorthMeasures = { assets: 0, liabilities: 0, net_worth: 0 };
const NONE = { assets: null, liabilities: null };

/** Split a column into the part the actual balance already covers and the
 *  part planned entries add beyond it. */
function columnParts(actual: number, total: number) {
  const sameSide = actual !== 0 && Math.sign(actual) === Math.sign(total);
  if (!sameSide) return { solid: 0, added: total };
  if (Math.abs(total) >= Math.abs(actual)) return { solid: actual, added: total - actual };
  return { solid: total, added: 0 };
}

const isZero = (m: NetWorthMeasures) =>
  m.assets === 0 && m.liabilities === 0 && m.net_worth === 0;

/**
 * One row per period across both series.
 *
 * Both series are cumulative, so a period missing from one of them keeps that
 * series' last known value: a future month with only planned entries still
 * stands on today's actual balance, and a month with no planned entry still
 * carries everything planned before it.
 */
export function mergeNetWorth(
  series: NetWorthPoint[],
  planned: NetWorthPoint[],
  withPlanned: boolean,
): NetWorthRow[] {
  const actualByPeriod = new Map(series.map((p) => [p.period, p]));
  const plannedByPeriod = new Map(
    (withPlanned ? planned : []).map((p) => [p.period, p]),
  );
  const periods = Array.from(
    new Set([...actualByPeriod.keys(), ...plannedByPeriod.keys()]),
  ).sort();

  let actual: NetWorthMeasures = ZERO;
  let plan: NetWorthMeasures = ZERO;
  const merged = periods.map((period) => {
    actual = actualByPeriod.get(period) ?? actual;
    plan = plannedByPeriod.get(period) ?? plan;
    return {
      period,
      column: columnParts(actual.net_worth, actual.net_worth + plan.net_worth),
      total: {
        assets: actual.assets + plan.assets,
        liabilities: actual.liabilities + plan.liabilities,
        net_worth: actual.net_worth + plan.net_worth,
      },
      planned: {
        assets: plan.assets,
        liabilities: plan.liabilities,
        net_worth: plan.net_worth,
      },
    };
  });

  // A line goes dashed at the first period carrying anything planned. The
  // dashed stretch starts one point earlier, on the last solid one, or the
  // two would be drawn with a gap between them.
  const firstPlanned = merged.findIndex((row) => !isZero(row.planned));
  const split = firstPlanned === -1 ? merged.length : firstPlanned;

  return merged.map(({ column, ...row }, i) => {
    const solid = i < split ? row.total : NONE;
    const dashed = i >= split - 1 && split < merged.length ? row.total : NONE;
    return {
      ...row,
      assets: solid.assets,
      liabilities: solid.liabilities,
      assets_planned: dashed.assets,
      liabilities_planned: dashed.liabilities,
      net_worth: column.solid,
      net_worth_planned: column.added,
      net_worth_cut: row.planned.net_worth !== 0 && column.added === 0,
    };
  });
}

/**
 * The value range a *line* axis should cover so a series reads as it moved.
 *
 * Net worth shares its chart with assets and liabilities, which are several
 * times larger and sit on opposite sides of zero; on one common axis a net
 * worth that doubled is nearly flat. So net worth gets its own axis (columns,
 * anchored at zero as columns must be) and the component lines get this one,
 * fitted to them — with two guard rails, so a tight fit never overstates a
 * change:
 *
 * - a series that already comes close to zero keeps zero as its baseline;
 * - a series that barely moved keeps a band of at least a fifth of its size
 *   around it, so a 1% wobble does not fill the chart.
 *
 * Returns `[low, high]` to hand to the tick scale, or `[]` for no data.
 */
export function readableExtent(values: number[]): number[] {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return [];
  let lo = Math.min(...finite);
  let hi = Math.max(...finite);

  if (lo > 0 && lo < NEAR_ZERO * hi) lo = 0;
  if (hi < 0 && hi > NEAR_ZERO * lo) hi = 0;

  const minSpan = MIN_BAND * Math.max(Math.abs(lo), Math.abs(hi));
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  return [lo, hi];
}

const NEAR_ZERO = 0.35;
const MIN_BAND = 0.2;

/**
 * Which sides of zero a *column* axis has to show.
 *
 * Columns are anchored at zero, so one stray value on the other side — a net
 * worth a few hundred below zero in its first month, against six figures above
 * it later — makes the axis reserve a whole tick step for a column too short
 * to see, and squeezes everything else. A side holding less than
 * `NEGLIGIBLE_SIDE` of the other is dropped from the axis (the value itself is
 * untouched: the tooltip still reports it).
 */
export function columnSides(values: number[]): { negative: boolean; positive: boolean } {
  const finite = values.filter((v) => Number.isFinite(v));
  const below = Math.max(0, -Math.min(0, ...finite));
  const above = Math.max(0, ...finite);
  return {
    negative: below > 0 && below >= NEGLIGIBLE_SIDE * above,
    positive: above > 0 && above >= NEGLIGIBLE_SIDE * below,
  };
}

const NEGLIGIBLE_SIDE = 0.03;
