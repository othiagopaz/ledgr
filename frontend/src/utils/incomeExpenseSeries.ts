/**
 * Row shaping for the Income vs Expenses chart.
 *
 * Same idea as the Net Worth chart: **one bar per measure**. With the planned
 * layer on, a period's bar is actual + planned — the planned part stacked on
 * top in a lighter, dashed style — rather than a second pair of series with
 * its own legend entries. Unlike net worth these are flows per period, not
 * running balances, so a period missing from either series is simply zero.
 *
 * Expenses are negated so they hang below the zero line.
 */

import type { IncomeExpensePoint } from "../types";

export interface IncomeExpenseRow {
  period: string;
  /** Actual part of each bar. */
  income: number;
  expenses: number;
  /** Planned part, stacked on the actual one. Zero when the layer is off. */
  planned_income: number;
  planned_expenses: number;
  /** Whole bar — what the tooltip reports. */
  total_income: number;
  total_expenses: number;
}

export function mergeIncomeExpense(
  series: IncomeExpensePoint[],
  planned: IncomeExpensePoint[],
  withPlanned: boolean,
): IncomeExpenseRow[] {
  const actualByPeriod = new Map(series.map((p) => [p.period, p]));
  const plannedByPeriod = new Map(
    (withPlanned ? planned : []).map((p) => [p.period, p]),
  );
  const periods = Array.from(
    new Set([...actualByPeriod.keys(), ...plannedByPeriod.keys()]),
  ).sort();

  return periods.map((period) => {
    const actual = actualByPeriod.get(period);
    const plan = plannedByPeriod.get(period);
    const income = actual?.income || 0;
    // `0 - x`, not `-x`: negating zero gives -0, which then prints as "-0".
    const expenses = 0 - (actual?.expenses || 0);
    const planned_income = plan?.income || 0;
    const planned_expenses = 0 - (plan?.expenses || 0);
    return {
      period,
      income,
      expenses,
      planned_income,
      planned_expenses,
      total_income: income + planned_income,
      total_expenses: expenses + planned_expenses,
    };
  });
}
