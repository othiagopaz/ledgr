import { describe, it, expect } from 'vitest';
import {
  buildAccountTree,
  checkState,
  compactSelection,
  filterTree,
  findNode,
  selectionSummary,
  subtreeNames,
  toggleAccount,
  toggleSubtree,
} from './accountSelection';

const NAMES = [
  'Assets',
  'Assets:Bank',
  'Assets:Bank:Checking',
  'Assets:Bank:Savings',
  'Assets:Bank:Savings:Goal',
  'Assets:Wallet',
  'Liabilities',
  'Liabilities:Card',
];
const tree = buildAccountTree(NAMES);
const node = (name: string) => findNode(tree, name)!;

describe('buildAccountTree', () => {
  it('nests accounts under their parents', () => {
    expect(tree.map((n) => n.name)).toEqual(['Assets', 'Liabilities']);
    expect(node('Assets:Bank').children.map((n) => n.label)).toEqual([
      'Checking',
      'Savings',
    ]);
  });
  it('synthesises an ancestor missing from the list', () => {
    const t = buildAccountTree(['Assets:Old:Live']);
    expect(subtreeNames(t[0])).toEqual(['Assets', 'Assets:Old', 'Assets:Old:Live']);
  });
});

describe('toggleSubtree', () => {
  it('selects an account together with every descendant', () => {
    const sel = toggleSubtree(new Set(), node('Assets:Bank'));
    expect([...sel].sort()).toEqual([
      'Assets:Bank',
      'Assets:Bank:Checking',
      'Assets:Bank:Savings',
      'Assets:Bank:Savings:Goal',
    ]);
    expect(checkState(node('Assets:Bank'), sel)).toBe('all');
    expect(checkState(node('Assets'), sel)).toBe('some');
    expect(checkState(node('Liabilities'), sel)).toBe('none');
  });
  it('completes a partly-selected branch, and clears a full one', () => {
    const partial = new Set(['Assets:Bank:Checking']);
    const full = toggleSubtree(partial, node('Assets:Bank'));
    expect(checkState(node('Assets:Bank'), full)).toBe('all');
    expect(toggleSubtree(full, node('Assets:Bank')).size).toBe(0);
  });
  it('leaves the rest of the selection alone', () => {
    const sel = toggleSubtree(new Set(['Liabilities:Card']), node('Assets:Wallet'));
    expect([...sel].sort()).toEqual(['Assets:Wallet', 'Liabilities:Card']);
  });
});

describe('toggleAccount', () => {
  it('flips one account without touching its children', () => {
    const sel = toggleAccount(new Set(), 'Assets:Bank');
    expect([...sel]).toEqual(['Assets:Bank']);
    expect(checkState(node('Assets:Bank'), sel)).toBe('some');
    expect(toggleAccount(sel, 'Assets:Bank').size).toBe(0);
  });
});

describe('compactSelection', () => {
  it('folds a fully-selected branch into one subtree scope', () => {
    const sel = toggleSubtree(new Set(), node('Assets:Bank'));
    expect(compactSelection(tree, sel)).toEqual([
      { account: 'Assets:Bank', subtree: true },
    ]);
  });
  it('lists a leaf as a plain account', () => {
    expect(compactSelection(tree, new Set(['Assets:Wallet']))).toEqual([
      { account: 'Assets:Wallet', subtree: false },
    ]);
  });
  it('splits a branch with one child unchecked, folding what it can', () => {
    let sel = toggleSubtree(new Set(), node('Assets:Bank'));
    sel = toggleAccount(sel, 'Assets:Bank:Checking');
    expect(compactSelection(tree, sel)).toEqual([
      { account: 'Assets:Bank', subtree: false },
      { account: 'Assets:Bank:Savings', subtree: true },
    ]);
  });
  it('keeps separate branches as separate scopes', () => {
    let sel = toggleSubtree(new Set(), node('Assets:Bank:Savings'));
    sel = toggleSubtree(sel, node('Liabilities'));
    expect(compactSelection(tree, sel)).toEqual([
      { account: 'Assets:Bank:Savings', subtree: true },
      { account: 'Liabilities', subtree: true },
    ]);
  });
});

describe('filterTree', () => {
  it('keeps a matching account with its whole branch', () => {
    const hit = filterTree(tree, 'bank');
    expect(hit.map((n) => n.name)).toEqual(['Assets']);
    expect(subtreeNames(hit[0])).toEqual([
      'Assets',
      'Assets:Bank',
      'Assets:Bank:Checking',
      'Assets:Bank:Savings',
      'Assets:Bank:Savings:Goal',
    ]);
  });
  it('keeps only the path down to a deeper match', () => {
    expect(subtreeNames(filterTree(tree, 'goal')[0])).toEqual([
      'Assets',
      'Assets:Bank',
      'Assets:Bank:Savings',
      'Assets:Bank:Savings:Goal',
    ]);
  });
  it('returns the tree untouched for an empty query', () => {
    expect(filterTree(tree, '  ')).toBe(tree);
  });
});

describe('selectionSummary', () => {
  it('names a single scope and counts several', () => {
    expect(selectionSummary([])).toBe('Select accounts…');
    expect(selectionSummary([{ account: 'Assets:Bank', subtree: true }])).toBe(
      'Assets:Bank + children',
    );
    expect(
      selectionSummary([
        { account: 'Assets:Wallet', subtree: false },
        { account: 'Liabilities:Card', subtree: false },
      ]),
    ).toBe('2 accounts');
  });
});
