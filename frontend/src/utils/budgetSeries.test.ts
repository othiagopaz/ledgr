import { describe, it, expect } from 'vitest';
import type { BudgetSeriesGroup, BudgetSeriesResponse } from '../types';
import {
  basisValues,
  buildBudgetSankey,
  cellLayers,
  flowRows,
  layersOf,
  monthNet,
  overBudget,
  formatCompact,
  formatShare,
  heat,
  monthLabels,
  periodTotals,
  share,
  spendingBase,
} from './budgetSeries';

const group = (label: string, root: string, value: number[]): BudgetSeriesGroup => ({
  account: `${root}:${label}`,
  label,
  value,
  planned: value.map(() => 0),
  unposted: value.map(() => 0),
  allocated: value.map(() => 0),
  children: [],
});

const cell = (value: number, planned = 0, unposted = 0, allocated = 0) => ({
  value, planned, unposted, allocated,
});

function series(over: Partial<BudgetSeriesResponse> = {}): BudgetSeriesResponse {
  return {
    operating_currency: 'BRL',
    months: ['2026-01', '2026-02'],
    totals: [
      { month: '2026-01', income: cell(1000), expenses: cell(700), allocations: cell(300), cash_timing: 0, net_cash_flow: 0 },
      { month: '2026-02', income: cell(1000), expenses: cell(900, 200), allocations: cell(-100), cash_timing: 0, net_cash_flow: 200 },
    ],
    sections: [
      { key: 'income', label: 'Income', groups: [group('Salary', 'Income', [1000, 1000])] },
      { key: 'expenses', label: 'Expenses', groups: [group('House', 'Expenses', [500, 600]), group('Daily', 'Expenses', [200, 300])] },
      { key: 'allocations', label: 'Allocations', groups: [group('Investments', 'Assets', [300, -100])] },
    ],
    capped: false,
    filtered: false,
    budget_applies: true,
    ...over,
  };
}

describe('monthLabels', () => {
  it('names the month, adding the year only across years', () => {
    expect(monthLabels(['2026-01', '2026-12'])).toEqual(['Jan', 'Dec']);
    expect(monthLabels(['2026-12', '2027-01'])).toEqual(['Dec 26', 'Jan 27']);
  });
});

describe('periodTotals', () => {
  it('sums the sections and counts the months that closed at zero', () => {
    expect(periodTotals(series())).toEqual({
      income: 2000, expenses: 1600, allocations: 200, netCashFlow: 200, closedMonths: 1, months: 2,
    });
  });
});

describe('share of the spending', () => {
  it('measures against expenses + allocations of the month', () => {
    expect(spendingBase(series())).toEqual([1000, 800]);
    expect(share(500, 1000)).toBe(0.5);
  });

  it('has no share when nothing was spent', () => {
    expect(share(10, 0)).toBeNull();
    expect(share(10, -50)).toBeNull();
  });
});

describe('flowRows', () => {
  it('splits a column into its confirmed part and what planned adds', () => {
    const rows = flowRows(series());
    expect(rows[1]).toMatchObject({
      label: 'Feb', expenses: 700, expenses_planned: 200, expenses_unposted: 0,
      allocations: -100, income: 1000,
    });
    expect(rows[1].total.expenses.total).toBe(900);
  });
});

// An open month: 1000 budgeted income fully scheduled; 700 of expenses budget,
// of which 100 is paid, 250 scheduled and 350 has nothing posted; 300 allocated.
function openMonth(): BudgetSeriesResponse {
  const base = series();
  return {
    ...base,
    months: ['2027-01'],
    totals: [{
      month: '2027-01',
      income: cell(1000, 1000, 0, 1000),
      expenses: cell(350, 250, 350, 700),
      allocations: cell(300, 300, 0, 300),
      cash_timing: 0,
      net_cash_flow: 350,
    }],
    sections: [
      { key: 'income', label: 'Income', groups: [{ ...group('Salary', 'Income', [1000]), planned: [1000], allocated: [1000] }] },
      { key: 'expenses', label: 'Expenses', groups: [
        { ...group('House', 'Expenses', [350]), planned: [250], allocated: [300] },
        { ...group('Fun', 'Expenses', [0]), unposted: [350], allocated: [400] },
      ] },
      { key: 'allocations', label: 'Allocations', groups: [{ ...group('Investments', 'Assets', [300]), planned: [300], allocated: [300] }] },
    ],
  };
}

describe('basis: budget → planned → actual', () => {
  const f = { value: 350, planned: 250, unposted: 350, allocated: 700 };

  it('posted counts only what has a transaction', () => {
    expect(layersOf(f, 'posted')).toEqual({ solid: 100, planned: 250, unposted: 0, total: 350 });
  });

  it('forecast fills the gap with the budget still unposted', () => {
    expect(layersOf(f, 'forecast')).toEqual({ solid: 100, planned: 250, unposted: 350, total: 700 });
  });

  it('budget is the plan alone, in one layer', () => {
    expect(layersOf(f, 'budget')).toEqual({ solid: 700, planned: 0, unposted: 0, total: 700 });
  });

  it('reads an envelope month by month', () => {
    const fun = openMonth().sections[1].groups[1];
    expect(cellLayers(fun, 0, 'forecast').unposted).toBe(350);
    expect(basisValues(fun, 'posted')).toEqual([0]);
    expect(basisValues(fun, 'forecast')).toEqual([350]);
    expect(basisValues(fun, 'budget')).toEqual([400]);
  });

  it('a month the budget closes at zero closes in the forecast, not in what is posted', () => {
    const month = openMonth().totals[0];
    expect(monthNet(month, 'posted')).toBe(350);
    expect(monthNet(month, 'forecast')).toBe(0);
    expect(monthNet(month, 'budget')).toBe(0);
    expect(periodTotals(openMonth(), 'forecast')).toMatchObject({
      expenses: 700, netCashFlow: 0, closedMonths: 1,
    });
    expect(spendingBase(openMonth(), 'forecast')).toEqual([1000]);
  });

  it('the forecast leaves nothing "kept in cash" in the flow', () => {
    const posted = buildBudgetSankey(openMonth(), 'posted');
    const forecast = buildBudgetSankey(openMonth(), 'forecast');
    expect(posted.nodes.map((n) => n.name)).toContain('Kept in cash');
    expect(forecast.nodes.map((n) => n.name)).not.toContain('Kept in cash');
    expect(forecast.nodes.map((n) => n.name)).toContain('Fun');
  });

  it('flags an expense spent past its budget, and nothing without one', () => {
    const [house, fun] = openMonth().sections[1].groups;
    expect(overBudget(house, 0)).toBe(50);
    expect(overBudget(fun, 0)).toBe(0);
    expect(overBudget(group('Ghost', 'Expenses', [80]), 0)).toBe(0);
  });
});

describe('buildBudgetSankey', () => {
  const names = (s: ReturnType<typeof buildBudgetSankey>) => s.nodes.map((n) => n.name);
  const flow = (s: ReturnType<typeof buildBudgetSankey>, from: string, to: string) =>
    s.links.find((l) => s.nodes[l.source].name === from && s.nodes[l.target].name === to)?.value;

  it('runs sources → Available → sections → groups, and balances', () => {
    const s = buildBudgetSankey(series());
    expect(names(s)).toEqual(['Salary', 'Available', 'Expenses', 'House', 'Daily', 'Allocations', 'Investments', 'Kept in cash']);
    expect(flow(s, 'Salary', 'Available')).toBe(2000);
    expect(flow(s, 'Available', 'Expenses')).toBe(1600);
    expect(flow(s, 'Expenses', 'House')).toBe(1100);
    expect(flow(s, 'Available', 'Allocations')).toBe(200);
    // 2000 in, 1800 out: the rest stayed in cash.
    expect(flow(s, 'Available', 'Kept in cash')).toBe(200);
    // Every node passes on what it receives.
    const into = (i: number) => s.links.filter((l) => l.target === i).reduce((a, l) => a + l.value, 0);
    const outOf = (i: number) => s.links.filter((l) => l.source === i).reduce((a, l) => a + l.value, 0);
    s.nodes.forEach((n, i) => { if (n.hub) expect(into(i)).toBeCloseTo(outOf(i)); });
  });

  it('turns a net withdrawal into a source instead of a negative flow', () => {
    const s = buildBudgetSankey(series({
      sections: [
        { key: 'income', label: 'Income', groups: [group('Salary', 'Income', [1000])] },
        { key: 'expenses', label: 'Expenses', groups: [group('House', 'Expenses', [1400])] },
        { key: 'allocations', label: 'Allocations', groups: [group('Investments', 'Assets', [-400])] },
      ],
    }));
    expect(names(s)).toEqual(['Salary', 'From Investments', 'Available', 'Expenses', 'House']);
    expect(flow(s, 'From Investments', 'Available')).toBe(400);
    expect(s.inflow).toBe(1400);
  });

  it('shows the difference between the sides as cash', () => {
    const kept = buildBudgetSankey(series({
      sections: [
        { key: 'income', label: 'Income', groups: [group('Salary', 'Income', [1000])] },
        { key: 'expenses', label: 'Expenses', groups: [group('House', 'Expenses', [600])] },
        { key: 'allocations', label: 'Allocations', groups: [] },
      ],
    }));
    expect(flow(kept, 'Available', 'Kept in cash')).toBe(400);

    const drawn = buildBudgetSankey(series({
      sections: [
        { key: 'income', label: 'Income', groups: [group('Salary', 'Income', [1000])] },
        { key: 'expenses', label: 'Expenses', groups: [group('House', 'Expenses', [1300])] },
        { key: 'allocations', label: 'Allocations', groups: [] },
      ],
    }));
    expect(flow(drawn, 'From cash', 'Available')).toBe(300);
  });

  it('folds the smallest groups past the limit into Other', () => {
    const s = buildBudgetSankey(series({
      sections: [
        { key: 'income', label: 'Income', groups: [group('Salary', 'Income', [60])] },
        { key: 'expenses', label: 'Expenses', groups: [group('A', 'Expenses', [30]), group('B', 'Expenses', [20]), group('C', 'Expenses', [10])] },
        { key: 'allocations', label: 'Allocations', groups: [] },
      ],
    }), 'posted', 1);
    expect(names(s)).toEqual(['Salary', 'Available', 'Expenses', 'A', 'Other expenses']);
    expect(flow(s, 'Expenses', 'Other expenses')).toBe(30);
  });

  it('is empty when nothing moved', () => {
    const s = buildBudgetSankey(series({ sections: [] }));
    expect(s).toEqual({ nodes: [], links: [], inflow: 0 });
  });
});

describe('display', () => {
  it('shortens amounts for a cell', () => {
    expect(formatCompact(0)).toBe('·');
    expect(formatCompact(412.4)).toBe('412');
    expect(formatCompact(5639, 'pt-BR')).toBe('5,6k');
    expect(formatCompact(-1487, 'pt-BR')).toBe('-1,5k');
    expect(formatCompact(218_823, 'pt-BR')).toBe('219k');
  });

  it('formats a share, with a decimal only where it matters', () => {
    expect(formatShare(0.2716, 'pt-BR')).toBe('27%');
    expect(formatShare(0.0423, 'pt-BR')).toBe('4,2%');
    expect(formatShare(-0.1, 'pt-BR')).toBe('-10%');
    expect(formatShare(0.0996, 'pt-BR')).toBe('10%');
    expect(formatShare(0.0003, 'pt-BR')).toBe('<0,1%');
    expect(formatShare(0)).toBe('·');
    expect(formatShare(null)).toBe('–');
  });

  it('tints by size, never for a withdrawal', () => {
    expect(heat(0, 100)).toBe(0);
    expect(heat(-50, 100)).toBe(0);
    expect(heat(100, 100)).toBeCloseTo(0.84);
    expect(heat(25, 100)).toBeCloseTo(0.45);
  });
});
