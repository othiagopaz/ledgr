import { describe, it, expect } from 'vitest';
import { mergeIncomeExpense } from './incomeExpenseSeries';

const actual = [
  { period: '2026-01', income: 5000, expenses: 3000 },
  { period: '2026-02', income: 5200, expenses: 2800 },
];

describe('mergeIncomeExpense', () => {
  it('stacks planned on actual and reports the whole bar', () => {
    const rows = mergeIncomeExpense(
      actual,
      [{ period: '2026-02', income: 800, expenses: 400 }],
      true,
    );
    expect(rows[1]).toEqual({
      period: '2026-02',
      income: 5200,
      expenses: -2800,
      planned_income: 800,
      planned_expenses: -400,
      total_income: 6000,
      total_expenses: -3200,
    });
  });

  it('treats a period missing from one series as zero, not as the last value', () => {
    // Flows, not balances: nothing carries over from January.
    const rows = mergeIncomeExpense(
      actual,
      [{ period: '2026-01', income: 100, expenses: 50 }],
      true,
    );
    expect(rows[1].planned_income).toBe(0);
    expect(rows[1].total_income).toBe(5200);
  });

  it('adds planned-only future periods', () => {
    const rows = mergeIncomeExpense(
      actual,
      [{ period: '2026-04', income: 5000, expenses: 3100 }],
      true,
    );
    expect(rows.map((r) => r.period)).toEqual(['2026-01', '2026-02', '2026-04']);
    expect(rows[2]).toMatchObject({ income: 0, expenses: 0, total_income: 5000, total_expenses: -3100 });
  });

  it('ignores planned when the layer is off', () => {
    const rows = mergeIncomeExpense(
      actual,
      [{ period: '2026-04', income: 5000, expenses: 3100 }],
      false,
    );
    expect(rows.map((r) => r.period)).toEqual(['2026-01', '2026-02']);
    expect(rows.every((r) => r.planned_income === 0 && r.planned_expenses === 0)).toBe(true);
  });
});
