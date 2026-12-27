import { Fragment, useState } from 'react';
import { formatAmount, amountSignClass, getLocale } from '../../utils/format';
import { useAppStore } from '../../stores/appStore';
import { formatShare, share } from '../../utils/budgetSeries';
import type { BudgetSection as BudgetSectionData, BudgetEnvelope } from '../../types';
import BudgetEnvelopeRow from './BudgetEnvelopeRow';
import AddEnvelopeRow from './AddEnvelopeRow';
import EnvelopeBar from './EnvelopeBar';
import {
  effectiveAllocation,
  envelopeLabel,
  groupEnvelopes,
  type EnvelopeGroup,
} from '../../utils/budgetGroups';

type SortKey = 'account' | 'allocated' | 'realized' | 'free';
type SortDir = 'asc' | 'desc';

function sortValue(env: BudgetEnvelope, key: SortKey): number | string {
  if (key === 'account') return env.account.toLowerCase();
  return env[key];
}

interface BudgetSectionProps {
  section: BudgetSectionData;
  /** Budget month as "YYYY-MM" — used for drill-down date range. */
  month: string;
  currency: string;
  includePending: boolean;
  /** Everything that comes in during the month — what a share is of. */
  inflow: number;
  onSetAllocation: (account: string, amount: string | null) => void;
  savingAccount: string | null;
  /** All account names, for the "add envelope" picker. */
  accountOptions: string[];
  /** Bumped (from Cmd+K) to auto-open this section's add-envelope row. */
  openAddSignal: number;
}

export default function BudgetSection({
  section,
  month,
  currency,
  includePending,
  inflow,
  onSetAllocation,
  savingAccount,
  accountOptions,
  openAddSignal,
}: BudgetSectionProps) {
  const { subtotal } = section;
  const existingAccounts = new Set(section.envelopes.map((e) => e.account));

  // Column sort (per section). Default (sortKey null): budgeted first, ghosts
  // last — the original order. Clicking a header sorts by that column and
  // toggles asc/desc; clicking a third time returns to the default.
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  function toggleSort(key: SortKey) {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortKey(null); // third click clears
    }
  }

  const orderedEnvelopes = [...section.envelopes];
  if (sortKey === null) {
    orderedEnvelopes.sort((a, b) => Number(a.is_ghost) - Number(b.is_ghost));
  } else {
    orderedEnvelopes.sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      const cmp = av < bv ? -1 : av > bv ? 1 : 0;
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }

  // Categories (see `groupEnvelopes`) follow the same sort as their rows: by
  // name, or by their own subtotal in the sorted column.
  const groups = groupEnvelopes(orderedEnvelopes);
  if (sortKey === null) {
    // Under a header the rows read by what is inside the category —
    // `House:Rent`, `House:Taxes` — so by default they go by name.
    for (const g of groups) {
      g.envelopes.sort(
        (a, b) => Number(a.is_ghost) - Number(b.is_ghost) || a.account.localeCompare(b.account),
      );
    }
  } else {
    const of = (g: EnvelopeGroup) =>
      sortKey === 'account' ? g.account.toLowerCase() : g.subtotal[sortKey];
    groups.sort((a, b) => {
      const cmp = of(a) < of(b) ? -1 : of(a) > of(b) ? 1 : 0;
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }
  const groupFreeClass = (free: number) =>
    section.key === 'income' ? (free <= 0 ? 'positive' : 'amount-zero') : amountSignClass(free);

  // Which categories are folded into their header — kept in the store, so the
  // page reads the same after a visit elsewhere and Cmd+K can fold them all.
  const allCollapsed = useAppStore((s) => s.budgetGroupsCollapsed);
  const collapsedBy = useAppStore((s) => s.budgetGroupCollapsed);
  const setCollapsed = useAppStore((s) => s.setBudgetGroupCollapsed);
  const isCollapsed = (g: EnvelopeGroup) => collapsedBy[g.account] ?? allCollapsed;

  // A share is of everything that comes in during the month (`monthInflow`),
  // read from the plan: an envelope's budget, or what an unbudgeted one consumed.
  const locale = getLocale(currency);
  const shareOf = (envelopes: BudgetEnvelope[]) =>
    formatShare(
      share(
        envelopes.reduce((a, e) => a + effectiveAllocation(e, includePending), 0),
        inflow,
      ),
      locale,
    );

  function sortIndicator(key: SortKey): string {
    if (sortKey !== key) return '';
    return sortDir === 'asc' ? ' ▲' : ' ▼';
  }
  const freeClass =
    section.key === 'income'
      ? subtotal.free <= 0
        ? 'positive'
        : 'amount-zero'
      : amountSignClass(subtotal.free);

  return (
    <div className="budget-section">
      <table className="budget-table">
        <thead>
          <tr>
            <th
              className="budget-col-name budget-col-sortable"
              onClick={() => toggleSort('account')}
            >
              {section.label}{sortIndicator('account')}
            </th>
            <th className="budget-col-bar"></th>
            <th
              className="num budget-col-allocated budget-col-sortable"
              onClick={() => toggleSort('allocated')}
            >
              Allocated{sortIndicator('allocated')}
            </th>
            <th
              className="num budget-col-realized budget-col-sortable"
              onClick={() => toggleSort('realized')}
            >
              Realized{sortIndicator('realized')}
            </th>
            <th
              className="num budget-col-free budget-col-sortable"
              onClick={() => toggleSort('free')}
            >
              Variance{sortIndicator('free')}
            </th>
            <th
              className="num budget-col-share"
              title="Share of everything that comes in this month — income, plus planned withdrawals — by the budget"
            >
              %
            </th>
          </tr>
        </thead>
        <tbody>
          {section.envelopes.length === 0 && (
            <tr className="budget-empty-row">
              <td colSpan={6}>No envelopes budgeted in this section.</td>
            </tr>
          )}
          {groups.map((group) => {
            const collapsed = !!group.header && isCollapsed(group);
            return (
              <Fragment key={group.account}>
                {group.header && (
                  <tr className="budget-group-row">
                    <th scope="rowgroup" className="budget-group-name">
                      <button
                        type="button"
                        className="budget-grid-toggle"
                        aria-expanded={!collapsed}
                        title={collapsed ? 'Show its envelopes' : 'Hide its envelopes'}
                        onClick={() => setCollapsed(group.account, !collapsed)}
                      >
                        <span className={collapsed ? 'chevron' : 'chevron open'} aria-hidden="true">
                          ›
                        </span>
                        {group.header}
                        {collapsed && (
                          <span className="budget-group-count">{group.envelopes.length}</span>
                        )}
                      </button>
                    </th>
                    <td className="budget-envelope-bar-cell">
                      {/* Folded, the header stands for its envelopes: it gets their bar. */}
                      {collapsed && (
                        <EnvelopeBar
                          allocated={group.subtotal.allocated}
                          realized={group.subtotal.realized}
                          pending={group.subtotal.pending}
                          pacedAllocation={group.subtotal.paced_allocation}
                          variant={section.key === 'income' ? 'income' : 'spend'}
                          includePending={includePending}
                        />
                      )}
                    </td>
                    <td className="num budget-col-allocated">
                      {formatAmount(group.subtotal.allocated, currency)}
                    </td>
                    <td
                      className={`num budget-col-realized ${amountSignClass(group.subtotal.realized)}`}
                    >
                      {formatAmount(group.subtotal.realized, currency)}
                    </td>
                    <td className={`num budget-col-free ${groupFreeClass(group.subtotal.free)}`}>
                      {formatAmount(group.subtotal.free, currency)}
                    </td>
                    <td className="num budget-col-share">{shareOf(group.envelopes)}</td>
                  </tr>
                )}
                {!collapsed &&
                  group.envelopes.map((env) => (
                    <BudgetEnvelopeRow
                      key={env.account}
                      envelope={env}
                      label={envelopeLabel(env.account, group)}
                      grouped={!!group.header}
                      heading={!group.header}
                      share={shareOf([env])}
                      sectionKey={section.key}
                      month={month}
                      currency={currency}
                      includePending={includePending}
                      onSetAllocation={onSetAllocation}
                      saving={savingAccount === env.account}
                    />
                  ))}
              </Fragment>
            );
          })}
          <AddEnvelopeRow
            sectionKey={section.key}
            accountOptions={accountOptions}
            existingAccounts={existingAccounts}
            onAdd={(account, amount) => onSetAllocation(account, amount)}
            openSignal={openAddSignal}
          />
        </tbody>
        {section.envelopes.length > 0 && (
          <tfoot>
            <tr className="budget-subtotal-row">
              <td className="budget-col-name">Subtotal</td>
              <td className="budget-col-bar"></td>
              <td className="num budget-col-allocated">
                {formatAmount(subtotal.allocated, currency)}
              </td>
              <td className={`num budget-col-realized ${amountSignClass(subtotal.realized)}`}>
                {formatAmount(subtotal.realized, currency)}
              </td>
              <td className={`num budget-col-free ${freeClass}`}>
                {formatAmount(subtotal.free, currency)}
              </td>
              <td className="num budget-col-share">{shareOf(section.envelopes)}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
