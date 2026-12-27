import type { BudgetEnvelope } from "../types";

/**
 * Envelopes of one Budget-page section under a common parent. `header` is
 * null for the envelopes that need none: their name already reads whole.
 */
export interface EnvelopeGroup {
  /** The parent shown above the rows, e.g. "Wants" — null for no header. */
  header: string | null;
  /** The full account of the parent, e.g. "Expenses:Wants". */
  account: string | null;
  envelopes: BudgetEnvelope[];
  subtotal: { allocated: number; realized: number; free: number };
}

const cents = (value: number) => Math.round(value * 100) / 100;
const parent = (account: string) => account.split(":").slice(0, 2).join(":");

/**
 * A row reads by its last two levels — `Entertainment:Leisure`, `Loans:KA`.
 * An account plan with one level more (`Expenses:Wants:Entertainment:Leisure`)
 * would push that into three, so the level above becomes a header: every
 * second-level account that has an envelope four or more levels deep heads
 * its envelopes, and they drop it from their names. The rest stay as they
 * are, without a header, ahead of the headed groups.
 *
 * Order is the caller's: groups appear in the order of their first envelope.
 */
export function groupEnvelopes(envelopes: BudgetEnvelope[]): EnvelopeGroup[] {
  const headed = new Set(
    envelopes.filter((e) => e.account.split(":").length >= 4).map((e) => parent(e.account)),
  );
  const loose: BudgetEnvelope[] = [];
  const byParent = new Map<string, BudgetEnvelope[]>();
  for (const envelope of envelopes) {
    const key = parent(envelope.account);
    if (!headed.has(key)) loose.push(envelope);
    else byParent.set(key, [...(byParent.get(key) ?? []), envelope]);
  }
  const group = (account: string | null, rows: BudgetEnvelope[]): EnvelopeGroup => ({
    header: account ? account.split(":")[1] : null,
    account,
    envelopes: rows,
    subtotal: {
      allocated: cents(rows.reduce((a, e) => a + e.allocated, 0)),
      realized: cents(rows.reduce((a, e) => a + e.realized, 0)),
      free: cents(rows.reduce((a, e) => a + e.free, 0)),
    },
  });
  return [
    ...(loose.length > 0 ? [group(null, loose)] : []),
    ...[...byParent].map(([account, rows]) => group(account, rows)),
  ];
}

/** An envelope's name in its row: without the root, and without its header. */
export function envelopeLabel(account: string, group: EnvelopeGroup): string {
  if (group.account && account.startsWith(`${group.account}:`)) {
    return account.slice(group.account.length + 1);
  }
  // The header's own envelope sits among the accounts beneath it.
  if (group.account === account) return `${group.header} (direct)`;
  const parts = account.split(":");
  return parts.length > 1 ? parts.slice(1).join(":") : account;
}
