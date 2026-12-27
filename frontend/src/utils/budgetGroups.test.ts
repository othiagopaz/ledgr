import { describe, expect, it } from 'vitest';
import { effectiveAllocation, envelopeLabel, groupEnvelopes, monthInflow } from './budgetGroups';
import type { BudgetEnvelope, BudgetSection } from '../types';

const env = (account: string, allocated = 0, realized = 0, over: Partial<BudgetEnvelope> = {}): BudgetEnvelope => ({
  account,
  allocated,
  realized,
  pending: 0,
  free: allocated - realized,
  paced_allocation: 0,
  is_ghost: false,
  ...over,
});

describe('groupEnvelopes', () => {
  const labels = (envelopes: BudgetEnvelope[]) =>
    groupEnvelopes(envelopes).map((g) => [g.header, g.envelopes.map((e) => envelopeLabel(e.account, g))]);

  it('heads every second-level account, whatever the depth beneath it', () => {
    expect(labels([
      env('Expenses:Wants:Entertainment:Leisure'),
      env('Liabilities:Loans:Car'),
      env('Expenses:Wants:Travel:Flights'),
      env('Liabilities:Loans:Home'),
    ])).toEqual([
      ['Wants', ['Entertainment:Leisure', 'Travel:Flights']],
      ['Loans', ['Car', 'Home']],
    ]);
  });

  it('heads a single envelope too, so a section reads one way', () => {
    expect(labels([env('Liabilities:Consortium:Bike')])).toEqual([['Consortium', ['Bike']]]);
  });

  it('needs no header for an account that is its own and only envelope', () => {
    expect(labels([env('Income:Interest'), env('Income:Salary:Net')])).toEqual([
      [null, ['Interest']],
      ['Salary', ['Net']],
    ]);
  });

  it('lists the header\'s own envelope among the accounts beneath it', () => {
    expect(labels([env('Assets:Investments:Pension'), env('Assets:Investments')])).toEqual([
      ['Investments', ['Pension', 'Investments (direct)']],
    ]);
  });

  it('sums a group', () => {
    const [wants] = groupEnvelopes([
      env('Expenses:Wants:Fun:Cinema', 100, 60, { pending: 5, paced_allocation: 50 }),
      env('Expenses:Wants:Travel:Flights', 50, 80, { pending: 1, paced_allocation: 25 }),
    ]);
    expect(wants.subtotal).toEqual({ allocated: 150, realized: 140, pending: 6, free: 10, paced_allocation: 75 });
  });

  it('is empty for no envelopes', () => {
    expect(groupEnvelopes([])).toEqual([]);
  });
});

describe('monthInflow', () => {
  const section = (key: BudgetSection['key'], envelopes: BudgetEnvelope[]): BudgetSection => ({
    key, label: key, subtotal: { allocated: 0, realized: 0, pending: 0, free: 0 }, envelopes,
  });

  it('is the income in a month that closes at zero', () => {
    expect(monthInflow([
      section('income', [env('Income:Salary', 1000)]),
      section('expenses', [env('Expenses:Rent', 600)]),
      section('allocations', [env('Assets:Broker', 400)]),
    ], true)).toBe(1000);
  });

  it('counts what comes back out of an envelope as coming in', () => {
    expect(monthInflow([
      section('income', [env('Income:Salary', 1000)]),
      section('expenses', [env('Expenses:Rent', 1500)]),
      section('allocations', [env('Assets:Broker', -500)]),
    ], true)).toBe(1500);
  });

  it('is what goes out when cash has to cover the rest', () => {
    expect(monthInflow([
      section('income', [env('Income:Salary', 1000)]),
      section('expenses', [env('Expenses:Rent', 1300)]),
    ], true)).toBe(1300);
  });

  it('reads an unbudgeted account by what it consumed', () => {
    const ghost = env('Expenses:Food', 0, 80, { is_ghost: true, pending: 20 });
    expect(effectiveAllocation(ghost, true)).toBe(100);
    expect(effectiveAllocation(ghost, false)).toBe(80);
    expect(effectiveAllocation(env('Expenses:Rent', 600, 10), true)).toBe(600);
    expect(monthInflow([section('expenses', [ghost])], true)).toBe(100);
  });
});
