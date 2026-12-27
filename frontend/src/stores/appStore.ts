import { create } from 'zustand';
import type { Transaction, ViewMode, AccountNode, SeriesSummary, PeriodPreset, FilterState, ComposerScope, ComposerOpts, Conversion, BudgetBasis } from '../types';
import type { DrillTarget } from '../components/TransactionDrawer';

interface Tab {
  id: string;
  type: 'register' | 'report' | 'accounts' | 'dashboard' | 'series' | 'budget';
  account?: string;
  reportType?: string;
  label: string;
}

// Budget view navigation signal (Cmd+K → BudgetView). Mirrors the
// newTxnRequestId signal pattern: a counter the palette bumps, carrying the
// requested action; BudgetView consumes the latest one. See frontend guidelines
// "Signal pattern".
/**
 * Period the app opens with. Scopes every first-paint query to the current
 * year so a ledger with years of history doesn't pay for all of it on load.
 * Resolved at query time by `resolvePeriodDates`, so it always means "now".
 */
export const DEFAULT_PERIOD_PRESET: PeriodPreset = 'this-year';

/**
 * Conversion lens (PLAN-commodities-ux §2.7). A lens, not a filter: it changes
 * how every report values non-operating-currency positions, never which
 * entries are read. Persisted so the app reopens in the lens the user chose;
 * `at_value` is the default because it is the only lens in which a "spend" USD
 * account adds up with everything else.
 */
const CONVERSION_STORAGE_KEY = 'ledgr:conversion';
const CONVERSIONS: readonly Conversion[] = ['units', 'at_cost', 'at_value'];

function loadConversion(): Conversion {
  try {
    const raw = localStorage.getItem(CONVERSION_STORAGE_KEY);
    if (raw && (CONVERSIONS as readonly string[]).includes(raw)) return raw as Conversion;
  } catch {
    // localStorage unavailable (private mode, blocked storage) — fall through.
  }
  return 'at_value';
}

function persistConversion(c: Conversion): void {
  try {
    localStorage.setItem(CONVERSION_STORAGE_KEY, c);
  } catch {
    // Best effort only; the in-memory value still applies for the session.
  }
}

export type BudgetNavAction =
  | 'next-month'
  | 'prev-month'
  | 'copy-last-month'
  | 'add-envelope';

interface AppState {
  // Tabs
  tabs: Tab[];
  activeTabId: string | null;
  openTab: (tab: Tab) => void;
  closeTab: (tabId: string) => void;
  setActiveTab: (tabId: string) => void;

  // Signal: request opening a new transaction row (from Cmd+N, command palette)
  newTxnRequestId: number;
  requestNewTransaction: () => void;

  // Signal: budget view navigation (from command palette). The consumed-id
  // lives in the store (not a component ref) so it survives BudgetView
  // unmount/remount — a fresh signal fires exactly once, a stale one never
  // replays on remount.
  budgetNavRequestId: number;
  budgetNavConsumedId: number;
  budgetNavAction: BudgetNavAction | null;
  requestBudgetNav: (action: BudgetNavAction) => void;
  consumeBudgetNav: () => void;

  /**
   * Budget page: which categories (second-level accounts) are folded into
   * their header. One default for all, and a click on one overrides it.
   */
  budgetGroupsCollapsed: boolean;
  budgetGroupCollapsed: Record<string, boolean>;
  setBudgetGroupsCollapsed: (collapsed: boolean) => void;
  setBudgetGroupCollapsed: (account: string, collapsed: boolean) => void;

  // Composer (unified posting surface — replaces the old txn + series modals).
  composerOpen: boolean;
  composerTxn: Transaction | null;          // editing one occurrence / plain txn
  composerSeries: SeriesSummary | null;     // editing a whole series
  composerScope: ComposerScope;             // 'occurrence' | 'series'
  composerInitial: 'split' | 'repeat' | 'commodity' | null; // pre-disclosure for a new draft
  openComposer: (opts?: ComposerOpts) => void;
  escalateToSeries: () => void;             // occurrence → whole-series scope (path 3)
  closeComposer: () => void;
  // Back-compat shims — existing call-sites (register rows, Cmd+N, palette,
  // SeriesView) still call these; they now open the Composer.
  openTxnModal: (txn?: Transaction) => void;
  openSeriesModal: (series?: SeriesSummary, defaultType?: 'recurring' | 'installment') => void;

  // Drill-down drawer (report cell / budget row → transactions for account+period)
  drillTarget: DrillTarget | null;
  openDrill: (target: DrillTarget) => void;
  closeDrill: () => void;

  // Account modal
  acctModalOpen: boolean;
  acctModalAccount: AccountNode | null; // null = create, non-null = edit
  openAcctModal: (account?: AccountNode) => void;
  closeAcctModal: () => void;

  // Accounts view: show inactive (closed) accounts. Off by default — a
  // long-lived ledger accumulates accounts that will never be posted to again.
  showClosedAccounts: boolean;
  toggleShowClosedAccounts: () => void;


  // UI
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  focusZone: 'sidebar' | 'register' | 'tabbar';
  setFocusZone: (zone: 'sidebar' | 'register' | 'tabbar') => void;

  // Planned toggle (actual = only * txns, combined = all txns)
  viewMode: ViewMode;
  toggleViewMode: () => void;
  setViewMode: (mode: ViewMode) => void;

  // Global filters
  periodPreset: PeriodPreset | null;
  fromDate: string | null;
  toDate: string | null;
  account: string | null;
  tags: string[];
  payee: string | null;
  setFilter: (patch: Partial<FilterState>) => void;
  clearFilters: () => void;
  clearFilter: (key: keyof FilterState) => void;
  hasActiveFilters: () => boolean;

  // Conversion lens (units / at_cost / at_value). Not a filter — see the
  // note on `loadConversion`; it never counts towards hasActiveFilters.
  conversion: Conversion;
  setConversion: (conversion: Conversion) => void;

  // Accounts charted by Reports → Account Balance. Each name stands for that
  // account's own postings; "with children" is the account plus its
  // descendants (see utils/accountSelection). Store state so the selection
  // survives leaving the Charts tab and Cmd+K can set it.
  balanceChartAccounts: string[];
  setBalanceChartAccounts: (accounts: string[]) => void;

  // Reports → Charts, the budget block. Store state (not component state) so the choices
  // survive leaving the tab and Cmd+K can drive them.
  /** Show each figure as its share of the spending instead of an amount. */
  budgetReportShare: boolean;
  setBudgetReportShare: (share: boolean) => void;
  /** Posted, forecast (posted + budget still unposted) or the budget alone. */
  budgetReportBasis: BudgetBasis;
  setBudgetReportBasis: (basis: BudgetBasis) => void;
  /**
   * Which accounts are opened into the ones beneath them — one answer for the
   * flow and the grid. `auto` opens what the data suggests (see
   * `defaultOpenAccounts`), `all` / `none` everything or nothing; a click on
   * one account overrides the mode for it.
   */
  budgetReportExpandMode: 'auto' | 'all' | 'none';
  budgetReportExpanded: Record<string, boolean>;
  setBudgetReportExpandMode: (mode: 'auto' | 'all' | 'none') => void;
  setBudgetReportOpen: (account: string, open: boolean) => void;

  // Config
  operatingCurrency: string;
  setOperatingCurrency: (currency: string) => void;
  locale: string | null;
  setLocale: (locale: string | null) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  // Tabs
  tabs: [],
  activeTabId: null,

  openTab: (tab) => {
    const { tabs } = get();
    const existing = tabs.find((t) => t.id === tab.id);
    if (existing) {
      set({ activeTabId: existing.id });
    } else {
      set({ tabs: [...tabs, tab], activeTabId: tab.id });
    }
  },

  closeTab: (tabId) => {
    const { tabs, activeTabId } = get();
    const idx = tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    const newTabs = tabs.filter((t) => t.id !== tabId);
    let newActiveId = activeTabId;

    if (activeTabId === tabId) {
      if (newTabs.length === 0) {
        newActiveId = null;
      } else if (idx < newTabs.length) {
        newActiveId = newTabs[idx].id;
      } else {
        newActiveId = newTabs[newTabs.length - 1].id;
      }
    }

    set({ tabs: newTabs, activeTabId: newActiveId });
  },

  setActiveTab: (tabId) => set({ activeTabId: tabId }),

  // New transaction signal
  newTxnRequestId: 0,
  requestNewTransaction: () =>
    set((s) => ({ newTxnRequestId: s.newTxnRequestId + 1 })),

  // Budget navigation signal
  budgetNavRequestId: 0,
  budgetNavConsumedId: 0,
  budgetNavAction: null,
  requestBudgetNav: (action) =>
    set((s) => ({
      budgetNavRequestId: s.budgetNavRequestId + 1,
      budgetNavAction: action,
    })),
  consumeBudgetNav: () =>
    set((s) => ({ budgetNavConsumedId: s.budgetNavRequestId })),

  budgetGroupsCollapsed: false,
  budgetGroupCollapsed: {},
  // Collapse / expand all resets the per-category choices: it means "all".
  setBudgetGroupsCollapsed: (collapsed) =>
    set({ budgetGroupsCollapsed: collapsed, budgetGroupCollapsed: {} }),
  setBudgetGroupCollapsed: (account, collapsed) =>
    set((s) => ({ budgetGroupCollapsed: { ...s.budgetGroupCollapsed, [account]: collapsed } })),

  // Composer
  composerOpen: false,
  composerTxn: null,
  composerSeries: null,
  composerScope: 'occurrence',
  composerInitial: null,
  openComposer: (opts) => {
    if (opts && 'txn' in opts) {
      set({
        composerOpen: true, composerTxn: opts.txn, composerSeries: null,
        composerScope: 'occurrence', composerInitial: null,
      });
    } else if (opts && 'series' in opts) {
      set({
        composerOpen: true, composerTxn: null, composerSeries: opts.series,
        composerScope: 'series', composerInitial: null,
      });
    } else {
      set({
        composerOpen: true, composerTxn: null, composerSeries: null,
        composerScope: 'occurrence',
        composerInitial: (opts && 'initial' in opts && opts.initial) || null,
      });
    }
  },
  escalateToSeries: () => set({ composerScope: 'series' }),
  closeComposer: () => set({
    composerOpen: false, composerTxn: null, composerSeries: null,
    composerScope: 'occurrence', composerInitial: null,
  }),
  // Shims → Composer. openTxnModal now only opens an occurrence for editing
  // (a txn) or a blank compose; the old fast/advanced mode split is gone.
  openTxnModal: (txn) => get().openComposer(txn ? { txn } : undefined),
  openSeriesModal: (series, defaultType) => get().openComposer(
    series ? { series } : (defaultType ? { initial: 'repeat' } : { initial: 'repeat' })
  ),

  drillTarget: null,
  openDrill: (target) => set({ drillTarget: target }),
  closeDrill: () => set({ drillTarget: null }),

  // Account modal
  acctModalOpen: false,
  acctModalAccount: null,
  openAcctModal: (account) => set({ acctModalOpen: true, acctModalAccount: account || null }),
  closeAcctModal: () => set({ acctModalOpen: false, acctModalAccount: null }),

  showClosedAccounts: false,
  toggleShowClosedAccounts: () =>
    set((s) => ({ showClosedAccounts: !s.showClosedAccounts })),

  // UI
  theme: 'light',
  toggleTheme: () =>
    set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),

  commandPaletteOpen: false,
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  focusZone: 'sidebar',
  setFocusZone: (zone) => set({ focusZone: zone }),

  // Planned toggle
  viewMode: 'combined',
  toggleViewMode: () =>
    set((s) => ({
      viewMode: s.viewMode === 'combined' ? 'actual' : 'combined',
    })),
  setViewMode: (mode) => set({ viewMode: mode }),

  // Global filters.
  //
  // Period defaults to the current year (DEFAULT_PERIOD_PRESET) rather than
  // "All time": on a ledger with years of history, an unbounded first paint
  // makes every page load the whole file (the /api/transactions payload alone
  // roughly doubles). The default is a *filter*, not a cap — the Filter Bar
  // shows it as an active pill from the first render, so it is one click to
  // widen to All time. `clearFilters()` returns here, not to unbounded; use
  // the Period dropdown's "All time" to go truly unbounded.
  periodPreset: DEFAULT_PERIOD_PRESET,
  fromDate: null,
  toDate: null,
  account: null,
  tags: [],
  payee: null,

  setFilter: (patch) => set((s) => {
    const next = { ...patch };
    // When setting a preset, clear custom dates
    if ('periodPreset' in next && next.periodPreset !== null) {
      next.fromDate = null;
      next.toDate = null;
    }
    // When setting custom dates, clear preset
    if (('fromDate' in next || 'toDate' in next) && !('periodPreset' in next)) {
      next.periodPreset = null;
    }
    return {
      periodPreset: next.periodPreset !== undefined ? next.periodPreset : s.periodPreset,
      fromDate: next.fromDate !== undefined ? next.fromDate : s.fromDate,
      toDate: next.toDate !== undefined ? next.toDate : s.toDate,
      account: next.account !== undefined ? next.account : s.account,
      tags: next.tags !== undefined ? next.tags : s.tags,
      payee: next.payee !== undefined ? next.payee : s.payee,
    };
  }),

  // "Clear all" resets to the app default (current year), not to unbounded.
  // Clearing filters should never turn into a full-ledger load by accident;
  // All time stays an explicit choice in the Period dropdown.
  clearFilters: () => set({
    periodPreset: DEFAULT_PERIOD_PRESET, fromDate: null, toDate: null,
    account: null, tags: [], payee: null,
  }),

  clearFilter: (key) => {
    if (key === 'tags') {
      set({ tags: [] });
    } else if (key === 'periodPreset' || key === 'fromDate' || key === 'toDate') {
      // Dismissing the period pill returns to the default year, not All time.
      set({ periodPreset: DEFAULT_PERIOD_PRESET, fromDate: null, toDate: null });
    } else {
      set({ [key]: null });
    }
  },

  // Whether anything differs from the app default. The default year is not
  // "active" for this purpose — otherwise "Clear all" would show permanently
  // with nothing left to clear.
  hasActiveFilters: () => {
    const s = get();
    // Any period other than the default counts — including All time
    // (periodPreset === null), so "Clear all" can bring the year back.
    const periodIsDefault =
      s.periodPreset === DEFAULT_PERIOD_PRESET && !s.fromDate && !s.toDate;
    return !!(!periodIsDefault || s.account || s.tags.length || s.payee);
  },

  // Conversion lens
  conversion: loadConversion(),
  setConversion: (conversion) => {
    persistConversion(conversion);
    set({ conversion });
  },

  balanceChartAccounts: [],
  setBalanceChartAccounts: (accounts) => set({ balanceChartAccounts: accounts }),

  budgetReportShare: false,
  setBudgetReportShare: (share) => set({ budgetReportShare: share }),
  budgetReportBasis: 'forecast',
  setBudgetReportBasis: (basis) => set({ budgetReportBasis: basis }),
  budgetReportExpandMode: 'auto',
  budgetReportExpanded: {},
  // A mode resets the per-account choices: it speaks for every account.
  setBudgetReportExpandMode: (mode) =>
    set({ budgetReportExpandMode: mode, budgetReportExpanded: {} }),
  setBudgetReportOpen: (account, open) =>
    set((s) => ({ budgetReportExpanded: { ...s.budgetReportExpanded, [account]: open } })),

  // Config
  operatingCurrency: 'USD',
  setOperatingCurrency: (currency) => set({ operatingCurrency: currency }),
  locale: null,
  setLocale: (locale) => set({ locale }),
}));
