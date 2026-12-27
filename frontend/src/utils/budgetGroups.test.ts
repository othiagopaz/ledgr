import { describe, expect, it } from 'vitest';
import { envelopeLabel, groupEnvelopes } from './budgetGroups';
import type { BudgetEnvelope } from '../types';

const env = (account: string, allocated = 0, realized = 0): BudgetEnvelope => ({
  account,
  allocated,
  realized,
  pending: 0,
  free: allocated - realized,
  paced_allocation: 0,
  is_ghost: false,
});

describe('groupEnvelopes', () => {
  it('needs no header while a name reads in two levels', () => {
    const groups = groupEnvelopes([env('Expenses:House:Rent'), env('Expenses:Food')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].header).toBeNull();
    expect(groups[0].envelopes.map((e) => envelopeLabel(e.account, groups[0]))).toEqual([
      'House:Rent', 'Food',
    ]);
  });

  it('heads the envelopes of a plan one level deeper, which keep their last two', () => {
    const groups = groupEnvelopes([
      env('Expenses:Wants:Entertainment:Leisure', 100, 60),
      env('Expenses:Needs:House:Rent', 400, 400),
      env('Expenses:Wants:Travel:Flights', 50, 80),
    ]);
    expect(groups.map((g) => g.header)).toEqual(['Wants', 'Needs']);
    expect(groups[0].envelopes.map((e) => envelopeLabel(e.account, groups[0]))).toEqual([
      'Entertainment:Leisure', 'Travel:Flights',
    ]);
    expect(groups[0].subtotal).toEqual({ allocated: 150, realized: 140, free: 10 });
  });

  it('keeps shallow accounts as they are, ahead of the headed groups', () => {
    const groups = groupEnvelopes([
      env('Assets:Investments:Broker:Stocks'),
      env('Liabilities:Loans:Car'),
      env('Assets:Investments:Pension'),
      env('Assets:Investments'),
    ]);
    expect(groups.map((g) => g.header)).toEqual([null, 'Investments']);
    expect(envelopeLabel('Liabilities:Loans:Car', groups[0])).toBe('Loans:Car');
    // Under a header, a shallower sibling reads by what is left of its name.
    expect(groups[1].envelopes.map((e) => envelopeLabel(e.account, groups[1]))).toEqual([
      'Broker:Stocks', 'Pension', 'Investments (direct)',
    ]);
  });

  it('is empty for no envelopes', () => {
    expect(groupEnvelopes([])).toEqual([]);
  });
});
