import type { BudgetEnvelope, BudgetSection } from "../types";

/**
 * Envelopes of one Budget-page section under their second-level account —
 * `Expenses:Wants`, `Liabilities:Loans`. `header` is null for an account that
 * is its own and only envelope (`Income:Interest`): a header would repeat it.
 */
export interface EnvelopeGroup {
  /** The name shown above the rows, e.g. "Wants" — null for no header. */
  header: string | null;
  /** The full account of the group, e.g. "Expenses:Wants". */
  account: string;
  envelopes: BudgetEnvelope[];
  subtotal: {
    allocated: number;
    realized: number;
    pending: number;
    free: number;
    paced_allocation: number;
  };
}

const cents = (value: number) => Math.round(value * 100) / 100;
const parent = (account: string) => account.split(":").slice(0, 2).join(":");

/**
 * Every second-level account heads its envelopes, which drop it from their
 * names: `Entertainment:Leisure` under `Wants`, `KA` under `Loans`. One rule
 * for every depth of account plan, so a section reads the same way all the
 * way down — a header is the category, a row what is inside it.
 *
 * Order is the caller's: groups appear in the order of their first envelope.
 */
export function groupEnvelopes(envelopes: BudgetEnvelope[]): EnvelopeGroup[] {
  const byParent = new Map<string, BudgetEnvelope[]>();
  for (const envelope of envelopes) {
    const key = parent(envelope.account);
    byParent.set(key, [...(byParent.get(key) ?? []), envelope]);
  }
  const total = (rows: BudgetEnvelope[], of: (e: BudgetEnvelope) => number) =>
    cents(rows.reduce((a, e) => a + of(e), 0));
  return [...byParent].map(([account, rows]) => ({
    header: rows.length === 1 && rows[0].account === account ? null : (account.split(":")[1] ?? null),
    account,
    envelopes: rows,
    subtotal: {
      allocated: total(rows, (e) => e.allocated),
      realized: total(rows, (e) => e.realized),
      pending: total(rows, (e) => e.pending),
      free: total(rows, (e) => e.free),
      paced_allocation: total(rows, (e) => e.paced_allocation),
    },
  }));
}

/** An envelope's name in its row: without the root, and without its header. */
export function envelopeLabel(account: string, group: EnvelopeGroup): string {
  if (group.header && account.startsWith(`${group.account}:`)) {
    return account.slice(group.account.length + 1);
  }
  // The header's own envelope sits among the accounts beneath it.
  if (group.header && group.account === account) return `${group.header} (direct)`;
  const parts = account.split(":");
  return parts.length > 1 ? parts.slice(1).join(":") : account;
}

/**
 * What an envelope stands for in the month's plan: its budget — or, for an
 * account with activity and no budget, what it consumed. The same "effective
 * allocation" the month's closure is computed from.
 */
export function effectiveAllocation(envelope: BudgetEnvelope, includePending: boolean): number {
  if (!envelope.is_ghost) return envelope.allocated;
  return cents(envelope.realized + (includePending ? envelope.pending : 0));
}

/**
 * Everything that comes in during the month, read the way the flow chart
 * reads a period (`classifyFlows`): the income, plus whatever comes back out
 * of an envelope — a planned withdrawal, a loan to be drawn — plus cash, if
 * more goes out than that. It is what a share on the Budget page is of: in a
 * month that closes at zero, expenses and allocations add up to 100%.
 */
export function monthInflow(sections: BudgetSection[], includePending: boolean): number {
  let sources = 0;
  let uses = 0;
  for (const section of sections) {
    for (const envelope of section.envelopes) {
      const value = effectiveAllocation(envelope, includePending);
      if (section.key === "income") sources += value;
      else if (value < 0) sources -= value;
      else uses += value;
    }
  }
  return cents(Math.max(sources, uses));
}
