import { describe, it, expect } from 'vitest';
import type { BudgetSeriesEnvelope, BudgetSeriesGroup, BudgetSeriesResponse } from '../types';
import {
  basisValues,
  budgetTree,
  buildBudgetSankey,
  classifyFlows,
  defaultOpenAccounts,
  sankeyPath,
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

describe('budgetTree', () => {
  const envelope = (account: string, value: number): BudgetSeriesEnvelope => ({
    account, label: '', value: [value], planned: [0], unposted: [0], allocated: [value],
  });

  it('folds the flat envelopes under every account on the way down', () => {
    const tree = budgetTree({
      ...group('Needs', 'Expenses', [650]),
      children: [
        envelope('Expenses:Needs:Transport:Fuel', 150),
        envelope('Expenses:Needs:House:Rent', 400),
        envelope('Expenses:Needs:House:Taxes', 100),
      ],
    });
    expect(tree.children.map((c) => [c.label, c.value[0]])).toEqual([['House', 500], ['Transport', 150]]);
    expect(tree.children[0].children.map((c) => c.account)).toEqual([
      'Expenses:Needs:House:Rent', 'Expenses:Needs:House:Taxes',
    ]);
    expect(tree.children[0].allocated).toEqual([500]);
  });

  it('gives an account budgeted itself a row of its own beside its sub-accounts', () => {
    const tree = budgetTree({
      ...group('House', 'Expenses', [500]),
      children: [envelope('Expenses:House', 80), envelope('Expenses:House:Rent', 420)],
    });
    expect(tree.children.map((c) => [c.label, c.value[0], !!c.direct])).toEqual([
      ['Rent', 420, false], ['House (direct)', 80, true],
    ]);
  });

  it('is a single node for a group that is its only envelope', () => {
    expect(budgetTree(group('Rent', 'Expenses', [100])).children).toEqual([]);
  });
});

describe('defaultOpenAccounts', () => {
  const split = (label: string, subs: string[]): BudgetSeriesGroup => ({
    ...group(label, 'Expenses', [subs.length * 10]),
    children: subs.map((sub) => ({
      account: `Expenses:${label}:${sub}`, label: sub, value: [10], planned: [0], unposted: [0], allocated: [0],
    })),
  });
  const of = (groups: BudgetSeriesGroup[]) =>
    defaultOpenAccounts(series({ sections: [{ key: 'expenses', label: 'Expenses', groups }] }));

  it('opens the groups of a coarse split that have something to show', () => {
    expect([...of([split('Needs', ['House', 'Transport']), split('Wants', ['Fun'])])]).toEqual(['Expenses:Needs']);
  });

  it('leaves an already detailed section closed', () => {
    const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((l) => split(l, ['x', 'y']));
    expect(of(many).size).toBe(0);
  });
});

describe('classifyFlows', () => {
  const months = (account: string, value: number[]): BudgetSeriesEnvelope => ({
    account, label: '', value, planned: value.map(() => 0), unposted: value.map(() => 0), allocated: value.map(() => 0),
  });
  const data = (key: 'income' | 'expenses' | 'allocations') => {
    const root = key === 'income' ? 'Income' : key === 'expenses' ? 'Expenses' : 'Assets';
    return series({
      sections: [{ key, label: key, groups: [{
        ...group('G', root, [-200, 350]),
        children: [months(`${root}:G:A`, [100, 300]), months(`${root}:G:B`, [-300, 50])],
      }] }],
    });
  };
  const sides = (key: 'income' | 'expenses' | 'allocations') => {
    const [g] = classifyFlows(data(key), 'posted')[key];
    return {
      group: [g.into.total, g.out.total],
      ...Object.fromEntries(g.children.map((c) => [c.label, [c.into.total, c.out.total]])),
    };
  };

  it('reads allocations month by month: every negative month came back out', () => {
    expect(sides('allocations')).toEqual({ group: [450, 300], A: [400, 0], B: [50, 300] });
  });

  it('reads expenses over the period: a negative month nets against the others', () => {
    expect(sides('expenses')).toEqual({ group: [400, 250], A: [400, 0], B: [0, 250] });
  });

  it('reads income net: each account is its own figure', () => {
    expect(sides('income')).toEqual({ group: [150, 0], A: [400, 0], B: [0, 250] });
  });

  it('keeps the layers of each side', () => {
    const forecast = series({
      sections: [{ key: 'allocations', label: 'Allocations', groups: [{
        ...group('G', 'Assets', [0, 0]),
        children: [{ ...months('Assets:G:A', [100, -40]), planned: [30, -40], unposted: [20, 0] }],
      }] }],
    });
    const [g] = classifyFlows(forecast, 'forecast').allocations;
    expect(g.into).toEqual({ solid: 70, planned: 30, unposted: 20, total: 120 });
    // What came back out is positive on its side too.
    expect(g.out).toEqual({ solid: 0, planned: 40, unposted: 0, total: 40 });
  });
});

describe('buildBudgetSankey', () => {
  const names = (s: ReturnType<typeof buildBudgetSankey>) => s.nodes.map((n) => n.name);
  const flow = (s: ReturnType<typeof buildBudgetSankey>, from: string, to: string) =>
    s.links.find((l) => s.nodes[l.source].name === from && s.nodes[l.target].name === to)?.value;

  it('runs sources → Available → sections → groups, and balances', () => {
    const s = buildBudgetSankey(series());
    // Investments took 300 in January and gave 100 back in February: both
    // happened, so both are drawn — not their net of 200.
    expect(names(s)).toEqual(['Salary', 'From Investments', 'Available', 'Expenses', 'House', 'Daily', 'Allocations', 'Investments', 'Kept in cash']);
    expect(flow(s, 'Salary', 'Available')).toBe(2000);
    expect(flow(s, 'From Investments', 'Available')).toBe(100);
    expect(flow(s, 'Available', 'Expenses')).toBe(1600);
    expect(flow(s, 'Expenses', 'House')).toBe(1100);
    expect(flow(s, 'Available', 'Allocations')).toBe(300);
    // 2100 in, 1900 out: the rest stayed in cash.
    expect(flow(s, 'Available', 'Kept in cash')).toBe(200);
    expect(s.inflow).toBe(2100);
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
    }), 'posted', () => false, 1);
    expect(names(s)).toEqual(['Salary', 'Available', 'Expenses', 'A', 'Other expenses']);
    expect(flow(s, 'Expenses', 'Other expenses')).toBe(30);
  });

  // An account plan with a coarse split above the categories:
  // Expenses:Needs:House:Rent, Expenses:Wants:House:Decor, …
  const env = (account: string, value: number): BudgetSeriesEnvelope => ({
    account,
    label: account.split(':').slice(2).join(':'),
    value: [value],
    planned: [0],
    unposted: [0],
    allocated: [0],
  });
  const deep = () => {
    const split = (label: string, envelopes: ReturnType<typeof env>[]) => ({
      ...group(label, 'Expenses', [envelopes.reduce((a, e) => a + e.value[0], 0)]),
      children: envelopes,
    });
    return series({
      sections: [
        { key: 'income', label: 'Income', groups: [group('Salary', 'Income', [1000])] },
        { key: 'expenses', label: 'Expenses', groups: [
          split('Needs', [env('Expenses:Needs:House:Rent', 400), env('Expenses:Needs:House:Taxes', 100), env('Expenses:Needs:Transport:Fuel', 150)]),
          split('Wants', [env('Expenses:Wants:House:Decor', 50), env('Expenses:Wants:Fun:Cinema', 200)]),
        ] },
        { key: 'allocations', label: 'Allocations', groups: [
          { ...group('Investments', 'Assets', [100]), children: [env('Assets:Investments:Broker', 100)] },
        ] },
      ],
    });
  };

  it('starts closed: sections and their groups', () => {
    expect(names(buildBudgetSankey(deep()))).toEqual([
      'Salary', 'Available', 'Expenses', 'Needs', 'Wants', 'Allocations', 'Investments',
    ]);
  });

  it('opens an account into the accounts beneath it, as deep as asked', () => {
    const open = new Set(['Expenses:Needs', 'Expenses:Needs:House']);
    const s = buildBudgetSankey(deep(), 'posted', (a) => open.has(a));
    expect(names(s)).toEqual([
      'Salary', 'Available',
      'Expenses', 'Needs', 'House', 'Rent', 'Taxes', 'Transport', 'Wants',
      'Allocations', 'Investments',
    ]);
    // Rent + Taxes are one House, and House opens into them.
    expect(flow(s, 'Needs', 'House')).toBe(500);
    expect(flow(s, 'House', 'Rent')).toBe(400);
    expect(flow(s, 'Expenses', 'Needs')).toBe(650);
    expect(s.columns).toBe(6);
    // An opened account passes on exactly what it receives.
    const into = (i: number) => s.links.filter((l) => l.target === i).reduce((a, l) => a + l.value, 0);
    const outOf = (i: number) => s.links.filter((l) => l.source === i).reduce((a, l) => a + l.value, 0);
    s.nodes.forEach((n, i) => { if (n.hub) expect(into(i)).toBeCloseTo(outOf(i)); });
    const node = (name: string) => s.nodes.find((n) => n.name === name)!;
    expect(node('Needs')).toMatchObject({ openable: true, open: true, hub: true, account: 'Expenses:Needs' });
    expect(node('Wants')).toMatchObject({ openable: true, open: false });
    // A leaf has nothing to open, and knows its account for the drill-down.
    expect(node('Rent')).toMatchObject({ account: 'Expenses:Needs:House:Rent' });
    expect(node('Rent').openable).toBeUndefined();
  });

  it('opens an income source to its left', () => {
    const data = deep();
    data.sections[0].groups = [{
      ...group('Salary', 'Income', [1000]),
      children: [env('Income:Salary:Net', 900), env('Income:Salary:Bonus', 100)],
    }];
    const s = buildBudgetSankey(data, 'posted', (a) => a === 'Income:Salary');
    expect(names(s).slice(0, 4)).toEqual(['Salary', 'Net', 'Bonus', 'Available']);
    expect(flow(s, 'Net', 'Salary')).toBe(900);
    expect(flow(s, 'Salary', 'Available')).toBe(1000);
    expect(s.columns).toBe(5);
  });

  it('draws a loan drawn and repaid as both: a source and an allocation', () => {
    const month = (account: string, value: number[]): BudgetSeriesEnvelope => ({
      ...env(account, 0), value, planned: [0, 0], unposted: [0, 0], allocated: [0, 0],
    });
    const data = series({
      sections: [
        { key: 'income', label: 'Income', groups: [group('Salary', 'Income', [1000, 1000])] },
        { key: 'expenses', label: 'Expenses', groups: [group('House', 'Expenses', [20000, 0])] },
        { key: 'allocations', label: 'Allocations', groups: [{
          // Net of the group: -17,800. It is still 2,200 paid and 20,000 drawn.
          ...group('Loans', 'Liabilities', [-19250, 1450]),
          children: [
            month('Liabilities:Loans:Car', [750, 750]),
            month('Liabilities:Loans:Home', [-20000, 700]),
          ],
        }] },
      ],
    });
    const open = new Set(['Liabilities:Loans']);
    const s = buildBudgetSankey(data, 'posted', (k) => open.has(k));
    expect(flow(s, 'From Loans', 'Available')).toBe(20000);
    expect(flow(s, 'Available', 'Allocations')).toBe(2200);
    expect(flow(s, 'Loans', 'Car')).toBe(1500);
    // The drawn loan's own repayments are an allocation like any other.
    expect(flow(s, 'Loans', 'Home')).toBe(700);
    // 2,000 of income and the 20,000 drawn; the 200 still missing came from cash.
    expect(flow(s, 'From cash', 'Available')).toBe(200);
    expect(s.inflow).toBe(22200);
    // The withdrawal opens on its own, to the left, into where it came from.
    const from = s.nodes.find((n) => n.name === 'From Loans')!;
    expect(from).toMatchObject({ kind: 'withdrawal', openable: true, open: false, openKey: 'from:Liabilities:Loans' });
    const both = buildBudgetSankey(data, 'posted', () => true);
    expect(flow(both, 'Home', 'From Loans')).toBe(20000);
    expect(names(both)).not.toContain('From Car');
  });

  it('nets a refund against its own envelope, over the period', () => {
    const data = deep();
    // A refund in one month undoes a purchase: no source, a smaller expense.
    data.months = ['2026-01', '2026-02'];
    for (const section of data.sections) {
      for (const g of section.groups) {
        for (const row of [g, ...g.children]) {
          for (const m of ['value', 'planned', 'unposted', 'allocated'] as const) row[m] = [row[m][0], 0];
        }
      }
    }
    data.sections[1].groups[1].children[1].value = [200, -50]; // Wants:Fun:Cinema
    data.sections[1].groups[1].value = [250, -50];
    const s = buildBudgetSankey(data, 'posted', () => true);
    expect(names(s)).not.toContain('From Wants');
    expect(flow(s, 'Fun', 'Cinema')).toBe(150);
    // Negative over the whole period, the envelope gave money back: a source,
    // and its siblings still open.
    data.sections[1].groups[1].children[1].value = [20, -50];
    data.sections[1].groups[1].value = [70, -50];
    const back = buildBudgetSankey(data, 'posted', () => true);
    expect(flow(back, 'From Wants', 'Available')).toBe(30);
    expect(flow(back, 'Expenses', 'Wants')).toBe(50);
    expect(flow(back, 'Wants', 'Fun')).toBeUndefined();
  });

  it('lights the path of the node pointed at', () => {
    const open = new Set(['Expenses:Needs']);
    const s = buildBudgetSankey(deep(), 'posted', (a) => open.has(a));
    const at = (name: string) => s.nodes.findIndex((n) => n.name === name);
    const lit = (name: string) => [...sankeyPath(s, at(name))].map((i) => s.nodes[i].name).sort();
    // A leaf: back to the pool, and no further.
    expect(lit('Transport')).toEqual(['Available', 'Expenses', 'Needs', 'Transport']);
    // A hub: the way back, and everything it opens into.
    expect(lit('Needs')).toEqual(['Available', 'Expenses', 'House', 'Needs', 'Transport']);
    expect(lit('Salary')).toEqual(['Available', 'Salary']);
    expect(sankeyPath(s, at('Available')).size).toBe(s.nodes.length);
  });

  it('is empty when nothing moved', () => {
    const s = buildBudgetSankey(series({ sections: [] }));
    expect(s).toEqual({ nodes: [], links: [], inflow: 0, columns: 0 });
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
