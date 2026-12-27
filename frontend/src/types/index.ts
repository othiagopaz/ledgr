export interface Balance {
  number: string;
  currency: string;
  cost?: string | null;
  cost_currency?: string;
  cost_date?: string | null;
}

export interface AccountNode {
  name: string;
  type: string;
  ledgr_type: string | null;
  open_date: string | null;
  currencies: string[];
  /** Booking method on `open`. Non-null ⇒ the account holds assets to sell (tracks cost). */
  booking?: BookingMethod | null;
  metadata: Record<string, string>;
  balance: Balance[];
  /**
   * Subtree total in the operating currency under the request's conversion
   * lens (PLAN-commodities-ux §3.2). Null when nothing converts.
   */
  value?: string | null;
  /** Non-OC positions that could not be brought into `value` under the lens. */
  other?: Balance[];
  children: AccountNode[];
  is_leaf: boolean;
  /** Carries a Beancount Close directive — inactive, hidden from the tree by default. */
  closed: boolean;
  close_date: string | null;
  /** Postings naming this account exactly. */
  posting_count: number;
  /** Postings naming this account or anything beneath it — 0 means a dead subtree. */
  subtree_posting_count: number;
}

export interface Posting {
  account: string;
  amount: string | null;
  currency: string | null;
  cost?: string | null;
  cost_currency?: string;
  cost_date?: string | null;
  cost_label?: string | null;
  price?: string | null;
  price_currency?: string;
}

export interface Transaction {
  date: string;
  flag: string;
  payee: string;
  narration: string;
  tags: string[];
  links: string[];
  lineno: number | null;
  /** Source file of this entry. With `lineno` it uniquely identifies it —
      line numbers repeat across `include`d files. */
  filename: string | null;
  postings: Posting[];
  metadata: Record<string, string | number>;
}

export interface AccountsResponse {
  accounts: AccountNode[];
  errors: string[];
  /** How many accounts are closed, whether or not they are in `accounts`. */
  closed_count: number;
}

export interface TransactionsResponse {
  transactions: Transaction[];
  count: number;
  /** Pre-window balance in the operating currency. */
  opening_balance: string;
  /** Pre-window balance per commodity (`{"BRL": "...", "USD": "..."}`), zeros omitted. */
  opening_balances?: Record<string, string>;
}

export interface PostingInput {
  account: string;
  amount?: number | null;
  currency?: string | null;
  /** Per-unit cost `{33.00 BRL}`. Mutually exclusive with `cost_total`. */
  cost?: number | null;
  cost_currency?: string | null;
  /** Total cost `{{3300.00 BRL}}` — Beancount divides it across the units. */
  cost_total?: number | null;
  /** Lot identifiers `{33.00 BRL, 2026-02-01, "label"}`. */
  cost_date?: string | null;
  cost_label?: string | null;
  /** Emit `{}` and let the account's booking method pick the lot. */
  cost_empty?: boolean | null;
  price?: number | null;
  price_currency?: string | null;
}

export interface TransactionInput {
  date: string;
  flag: string;
  payee: string;
  narration: string;
  tags?: string[];
  links?: string[];
  postings: PostingInput[];
}

export interface EditTransactionInput extends TransactionInput {
  lineno: number;
  filename?: string | null;
}

export interface MutationResponse {
  success: boolean;
  transaction?: Transaction;
  errors?: string[];
}

export interface LedgerError {
  message: string;
  source: string | null;
  entry: string | null;
}

export interface ErrorsResponse {
  errors: LedgerError[];
  count: number;
}

export interface OptionsResponse {
  operating_currency: string[];
  title: string;
  filename: string;
  locale: string | null;
  /** Enabled `plugin` lines, e.g. "beancount.plugins.implicit_prices". */
  plugins?: string[];
  /** Every commodity symbol seen in the ledger. */
  commodities?: string[];
}

// Fast Input types

/**
 * A recurring/installment schedule attached to a draft. Its presence turns a
 * one-off into a series: absence ⇒ a plain transaction (`POST /api/transactions`),
 * presence ⇒ `POST /api/series`. `SeriesFrequency` is reused from the series API.
 */
export interface Schedule {
  kind: 'recurring' | 'installment';
  // recurring
  frequency?: SeriesFrequency;   // weekly | monthly | yearly
  until?: string | null;         // ISO end date (horizon)
  // installment
  count?: number;                // N installments
  amountIsTotal?: boolean;       // the amount is the total, split across N
  startDate?: string;            // defaults to the draft's date
}

export interface TransactionDraft {
  date: string;
  flag: '*' | '!';
  payee: string;
  narration: string;
  tags: string[];
  links: string[];
  postings: DraftPosting[];
  /** Optional schedule — undefined for a plain one-off transaction. */
  schedule?: Schedule;
}

/**
 * How the Composer opens. `{txn}` edits one occurrence (or a plain txn);
 * `{series}` edits a whole series; otherwise a new draft, optionally
 * pre-disclosed into split/repeat.
 */
export type ComposerScope = 'occurrence' | 'series';

export type ComposerOpts =
  | { txn: Transaction }
  | { series: SeriesSummary }
  | { initial?: 'split' | 'repeat' | 'commodity' };

export interface DraftPosting {
  id: number;
  account: string;
  amount: string;
  currency: string;
  cost: string;
  costCurrency: string;
  price: string;
  priceCurrency: string;
}

// View mode
export type ViewMode = 'actual' | 'combined';

// Global filters

export type PeriodPreset =
  | 'today'
  | 'this-week'
  | 'this-month'
  | 'this-year'
  | 'last-30-days'
  | 'last-12-months'
  | 'ytd'
  | 'all-time';

export interface FilterState {
  periodPreset: PeriodPreset | null;
  fromDate: string | null;
  toDate: string | null;
  account: string | null;
  tags: string[];
  payee: string | null;
}

export interface GlobalFilters {
  account?: string | null;
  from_date?: string | null;
  to_date?: string | null;
  tags?: string[];
  payee?: string | null;
  /** Conversion lens (PLAN-commodities-ux §2.7). Omitted ⇒ backend default `at_value`. */
  conversion?: Conversion | null;
}

// Report types

export interface IncomeExpensePoint {
  period: string;
  income: number;
  expenses: number;
}

export interface AccountBalancePoint {
  period: string;
  balance: number;
}

export interface NetWorthPoint {
  period: string;
  assets: number;
  liabilities: number;
  net_worth: number;
}

export interface OtherCurrencyAmount {
  amount: string;
  currency: string;
}

export interface AccountReportNode {
  name: string;
  totals: Record<string, number>;
  total: number;
  other_totals?: Record<string, OtherCurrencyAmount[]>;
  other_total?: OtherCurrencyAmount[];
  children: AccountReportNode[];
}

export interface BalanceSheetNode {
  name: string;
  balance: number;
  other_balance?: OtherCurrencyAmount[];
  children: BalanceSheetNode[];
}

export interface IncomeExpenseResponse {
  series: IncomeExpensePoint[];
  planned_series?: IncomeExpensePoint[];
}

export interface NetWorthResponse {
  series: NetWorthPoint[];
  planned_series?: NetWorthPoint[];
}

/** One entry of the Account Balance chart's selection: an account's own
 *  postings, or — with `subtree` — the account together with its children. */
export interface AccountScope {
  account: string;
  subtree: boolean;
}

export interface AccountBalanceChildSeries {
  account: string;
  name: string;
  /** Set when this component is an account rolled up with its children. */
  subtree?: boolean;
  series: AccountBalancePoint[];
}

export interface AccountBalanceResponse {
  series: AccountBalancePoint[];
  planned_series?: AccountBalancePoint[];
  /** Set when the chart covers more than one account's own postings — a
   *  subtree, or several accounts. `series` is then the combined balance and
   *  `children` carries one series per component. */
  consolidated?: boolean;
  children?: AccountBalanceChildSeries[];
  planned_children?: AccountBalanceChildSeries[];
}

export interface IncomeStatementResponse {
  income: AccountReportNode[];
  expenses: AccountReportNode[];
  periods: string[];
  net_income: Record<string, number>;
  operating_currency: string;
  other_net_income?: OtherCurrencyAmount[];
  planned_income?: AccountReportNode[];
  planned_expenses?: AccountReportNode[];
  planned_net_income?: Record<string, number>;
}

export interface BalanceSheetResponse {
  assets: BalanceSheetNode[];
  liabilities: BalanceSheetNode[];
  equity: BalanceSheetNode[];
  totals: {
    assets: number;
    liabilities: number;
    equity: number;
  };
  operating_currency: string;
  other_totals?: {
    assets: OtherCurrencyAmount[];
    liabilities: OtherCurrencyAmount[];
    equity: OtherCurrencyAmount[];
  };
  planned_assets?: BalanceSheetNode[];
  planned_liabilities?: BalanceSheetNode[];
  planned_equity?: BalanceSheetNode[];
  planned_totals?: { assets: number; liabilities: number; equity: number };
  /** Lens the sheet was valued in (PLAN-commodities-ux §4.7). */
  conversion?: Conversion;
  /**
   * Computed, never posted: market value − cost of held-at-cost positions, in
   * the operating currency. "0.00" unless `conversion` is `at_value`. Under
   * `at_value`, assets == liabilities + equity + unrealized_gains.
   */
  unrealized_gains?: string;
}

export interface CashFlowItem {
  name: string;
  full_name: string;
  totals: Record<string, number>;
  total: number;
}

/** A breakdown row: `name` is the leaf label, `full_name` the drill target. */
export interface CashFlowNode extends CashFlowItem {
  children: CashFlowNode[];
}

export interface CashFlowSection {
  totals: Record<string, number>;
  total: number;
  /** Tree, with the account root kept as the top-level node. A section's
   * `totals` ties to the sum of these top-level entries, not of every node. */
  items: CashFlowNode[];
  other_items?: CashFlowItem[];
}

export interface CashFlowResponse {
  periods: string[];
  operating: CashFlowSection;
  investing: CashFlowSection;
  financing: CashFlowSection;
  transfers: CashFlowSection;
  /** Cash that appeared from Equity:Opening-Balances inside the window — a
   *  reconciling line between net cash flow and the closing balance, not a flow. */
  opening_adjustments?: CashFlowSection;
  net_cashflow: Record<string, number>;
  opening_balance: Record<string, number>;
  closing_balance: Record<string, number>;
  operating_currency: string;
  other_net_cashflow?: OtherCurrencyAmount[];
  other_opening_balance?: OtherCurrencyAmount[];
  other_closing_balance?: OtherCurrencyAmount[];
  planned_operating?: CashFlowSection;
  planned_investing?: CashFlowSection;
  planned_financing?: CashFlowSection;
  planned_transfers?: CashFlowSection;
  planned_net_cashflow?: Record<string, number>;
}

// Budget types

export interface BudgetEnvelope {
  account: string;
  allocated: number;
  realized: number;
  pending: number;
  free: number;
  paced_allocation: number;
  /** True when the account has activity but no budget directive (v2). */
  is_ghost: boolean;
}

export interface BudgetSubtotal {
  allocated: number;
  realized: number;
  pending: number;
  free: number;
}

export interface BudgetSection {
  key: 'income' | 'expenses' | 'allocations';
  label: string;
  subtotal: BudgetSubtotal;
  envelopes: BudgetEnvelope[];
}

export interface BudgetPool {
  income_allocated: number;
  expense_allocated: number;
  allocation_allocated: number;
  unallocated: number;
}

/** One row in the indirect-method cash bridge (v4): three columns. */
export interface BudgetBridgeLine {
  allocated: number;
  realized: number;
  pending: number;
}

/**
 * Indirect-method bridge from accrual Net Income to Net Cash Flow:
 *   net_income − allocations − other_non_cash = net_cash_flow
 *
 * "Realized = now, Allocated = will-be": net_cash_flow.realized (combined) ties
 * to the Cash Flow Statement; net_cash_flow.allocated is the projected cash if
 * the plan plays out.
 */
export interface BudgetBridge {
  net_income: BudgetBridgeLine;
  allocations: BudgetBridgeLine;
  other_non_cash: BudgetBridgeLine;
  net_cash_flow: BudgetBridgeLine;
}

export interface BudgetResponse {
  month: string;
  operating_currency: string;
  pool: BudgetPool;
  sections: BudgetSection[];
  bridge: BudgetBridge;
  /** Count of unbudgeted accounts with activity surfaced as ghost rows (v2). */
  ghost_count: number;
  warnings: string[];
}

// Budget, month by month (Reports → Charts). Lists are index-aligned with
// `months`.

export interface BudgetSeriesMeasures {
  /** What counted in the requested view: confirmed, plus planned in combined. */
  value: number[];
  /** The planned share of `value` (all zeros in the actual view). */
  planned: number[];
  /**
   * Budget nothing has been posted against yet — open months only (the month
   * holding today and later); zero once a month has closed.
   */
  unposted: number[];
  /** Fava's budget directive amount. */
  allocated: number[];
}

/**
 * Which reading of the budget a report shows. `budget → planned → actual`:
 * - `posted`   what has a transaction (confirmed, plus planned per the toggle);
 * - `forecast` posted, plus the budget still unposted in open months;
 * - `budget`   the plan alone — the envelopes' amounts.
 */
export type BudgetBasis = 'posted' | 'forecast' | 'budget';

export interface BudgetSeriesEnvelope extends BudgetSeriesMeasures {
  account: string;
  label: string;
}

/** A parent account (first two components) and the envelopes beneath it. */
export interface BudgetSeriesGroup extends BudgetSeriesEnvelope {
  /** Empty when the group is its own, only envelope. */
  children: BudgetSeriesEnvelope[];
}

export type BudgetSectionKey = 'income' | 'expenses' | 'allocations';

export interface BudgetSeriesSection {
  key: BudgetSectionKey;
  label: string;
  groups: BudgetSeriesGroup[];
}

export interface BudgetSeriesCell {
  value: number;
  planned: number;
  unposted: number;
  allocated: number;
}

export interface BudgetSeriesTotal {
  month: string;
  income: BudgetSeriesCell;
  expenses: BudgetSeriesCell;
  allocations: BudgetSeriesCell;
  cash_timing: number;
  net_cash_flow: number;
}

export interface BudgetSeriesResponse {
  operating_currency: string;
  months: string[];
  totals: BudgetSeriesTotal[];
  sections: BudgetSeriesSection[];
  /** True when the period held more months than one response computes. */
  capped: boolean;
  /** True under an account / tag / payee filter: totals no longer close. */
  filtered: boolean;
  /** False under a tag or payee filter: a budget belongs to an account only. */
  budget_applies: boolean;
}

// Series types

export interface PostingSpec {
  /** Numeric, never a locale-formatted string: the backend parses this as a
   * Decimal, so a comma-decimal form like "342,06" is rejected with a 422.
   * Build these with the Composer's postingInputs(), which runs the raw pill
   * text through toNum(). */
  account: string;
  amount: number | null;   // null = auto-balance
  currency: string | null;
}

export type SeriesFrequency = 'weekly' | 'monthly' | 'yearly';

export interface SeriesCreateIn {
  type: 'recurring' | 'installment';
  payee: string;
  narration: string;
  start_date: string;
  end_date?: string;
  count?: number;
  currency: string;
  postings: PostingSpec[];
  amount_is_total?: boolean;
  frequency?: SeriesFrequency;   // recurring only; defaults to monthly
}

export interface SeriesExtendIn {
  new_end_date: string;
  new_amount?: number;
  new_currency?: string;
}

export interface SeriesExtendResponse {
  success: boolean;
  series_id?: string;
  count?: number;
  transactions_created?: number;
  errors?: string[];
}

/**
 * Edit the pending run of a series in place. Confirmed (`*`) transactions are
 * preserved; only the pending (`!`) tail is regenerated. `postings` replaces
 * the amounts/accounts of the run; installments use `count`/`amount_is_total`,
 * recurring use `frequency`/`end_date`.
 */
export interface SeriesReviseIn {
  postings?: PostingSpec[];
  // installment-only
  count?: number;
  amount_is_total?: boolean;
  // recurring-only
  frequency?: SeriesFrequency;
  end_date?: string;
  // both (optional)
  payee?: string;
  narration?: string;
}

export interface SeriesReviseResponse {
  success: boolean;
  series_id?: string;
  kept?: number;
  transactions_created?: number;
  errors?: string[];
}

export interface SeriesSummary {
  series_id: string;
  type: 'recurring' | 'installment';
  frequency: SeriesFrequency;
  payee: string;
  narration: string;
  amount_per_txn: string;
  total_amount: string;
  currency: string;
  total: number;
  confirmed: number;
  pending: number;
  first_date: string;
  last_date: string;
  account_from: string;
  account_to: string;
  postings: PostingSpec[];
  is_split: boolean;
}

export interface SeriesListResponse {
  series: SeriesSummary[];
}

export interface SeriesCreateResponse {
  success: boolean;
  series_id?: string;
  count?: number;
  transactions_created?: number;
  errors?: string[];
}

export interface SeriesCancelResponse {
  success: boolean;
  deleted: number;
  kept: number;
  errors?: string[];
}

// Account CRUD types

export interface AccountInput {
  name: string;
  currencies?: string[];
  date?: string;
  ledgr_type?: string;
  metadata?: Record<string, string>;
  /** Booking method (5th field of `open`). Set ⇒ the account holds assets to sell. */
  booking?: BookingMethod | null;
}

export interface AccountUpdateInput {
  name: string;
  ledgr_type?: string;
  currencies?: string[];
  metadata?: Record<string, string>;
  /** New opening date. Only send when changed. */
  date?: string;
  /** Booking method; `""` clears it (back to a spend account). Omit to leave unchanged. */
  booking?: BookingMethod | "" | null;
}

export interface CloseAccountInput {
  name: string;
  date?: string;
  /**
   * Cascade to nested accounts (default true on the server).
   *
   * Beancount's `close` only touches the named account, so a closed parent
   * leaves its children accepting postings — the opposite of what the tree
   * looks like. Ledgr cascades so retiring a sleeve retires the whole sleeve.
   */
  include_children?: boolean;
}

export interface CloseAccountResponse {
  success: boolean;
  account: string;
  close_date: string;
  /** Every account that received a `close` directive. */
  closed_accounts: string[];
}

export interface ReopenAccountResponse {
  success: boolean;
  account: string;
  reopened_accounts: string[];
}

export interface RenameAccountInput {
  name: string;
  new_name: string;
  /** Carry nested accounts along: renaming a parent moves its children too. */
  include_children?: boolean;
  /** Report the impact without writing. */
  dry_run?: boolean;
}

export interface RenamePlan {
  old_name: string;
  new_name: string;
  include_children: boolean;
  total_occurrences: number;
  file_count: number;
  files: { path: string; occurrences: number }[];
  renamed_accounts: string[];
}

export interface RenameAccountResponse {
  success: boolean;
  dry_run: boolean;
  plan: RenamePlan;
}

export interface AccountTypeOption {
  value: string;
  label: string;
}

export interface AccountTypesResponse {
  types: Record<string, AccountTypeOption[]>;
}

export interface AccountWarning {
  account: string;
  message: string;
  open_date: string;
  lineno: number;
}

export interface AccountWarningsResponse {
  warnings: AccountWarning[];
}

// ── Commodities (see docs/plans/PLAN-commodities-ux.md §4) ─────────────────

/** Conversion lens for every report. `at_value` is the default. */
export type Conversion = "units" | "at_cost" | "at_value";

export type BookingMethod =
  | "STRICT"
  | "STRICT_WITH_SIZE"
  | "FIFO"
  | "LIFO"
  | "HIFO"
  | "NONE";

export interface PricePoint {
  number: string;
  quote: string;
  date: string;
}

export interface CommodityRow {
  symbol: string;
  declared: boolean;
  name: string | null;
  precision: number | null;
  metadata: Record<string, string>;
  is_operating: boolean;
  holders: string[];
  latest_price: PricePoint | null;
  pairs: { quote: string; count: number }[];
}

export interface CommoditiesResponse {
  operating_currency: string;
  plugins: {
    implicit_prices: boolean;
    coherent_cost: boolean;
    check_average_cost: boolean;
    currency_accounts: boolean;
  };
  currency_trading_account: string | null;
  commodities: CommodityRow[];
}

export interface CommodityInput {
  symbol: string;
  name?: string;
  precision?: number;
  metadata?: Record<string, string>;
  date?: string;
}

export interface CommodityMutationResponse {
  ok: boolean;
  commodity: CommodityRow;
}

export interface PricePairSummary {
  base: string;
  quote: string;
  count: number;
  latest: { date: string; number: string };
}

export interface PricePairsResponse {
  pairs: PricePairSummary[];
}

export interface PriceHistoryResponse {
  base: string;
  quote: string;
  prices: { date: string; number: string }[];
}

export interface PriceInput {
  date: string;
  base: string;
  number: string;
  quote: string;
}

export interface HoldingLot {
  date: string;
  label: string | null;
  units: string;
  cost: string;
}

export interface HoldingPosition {
  account: string;
  commodity: string;
  booking: BookingMethod | null;
  held_at_cost: boolean;
  units: string;
  cost_currency: string | null;
  cost_total: string | null;
  avg_cost: string | null;
  price: PricePoint | null;
  price_age_days: number | null;
  market_value: string | null;
  unrealized: string | null;
  unrealized_pct: string | null;
  weight_pct: string | null;
  /** null when the booking is NONE — lots are not meaningful there. */
  lots: HoldingLot[] | null;
}

export interface HoldingsResponse {
  operating_currency: string;
  conversion: Conversion;
  positions: HoldingPosition[];
  totals: { cost_total: string; market_value: string; unrealized: string };
  fx_result: { account: string; market_value: string } | null;
}

export type LedgerPluginName =
  | "implicit_prices"
  | "coherent_cost"
  | "check_average_cost"
  | "currency_accounts";

export interface EnablePluginsResponse {
  ok: boolean;
  plugins: CommoditiesResponse["plugins"];
  currency_trading_account: string | null;
  /** Plugin lines actually written this call (empty when all were already on). */
  added: LedgerPluginName[];
  /** Plugin lines removed this call. */
  removed: LedgerPluginName[];
}

export interface SetPluginsInput {
  enable?: LedgerPluginName[];
  disable?: LedgerPluginName[];
  /** Base account for `currency_accounts` (must be under Equity). Default Equity:CurrencyTrading. */
  currency_trading_account?: string;
}
