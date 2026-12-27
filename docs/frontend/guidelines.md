---
type: reference
last_updated: 2026-12-27
---

# Front-end guidelines

Reference guide for working on the Ledgr frontend. Start here for any React/TypeScript/Vite work. For project-wide context, see [`../architecture.md`](../architecture.md) and [`../principles/beancount-first.md`](../principles/beancount-first.md).

## Stack & dependencies

| Package                    | Version  | Purpose                        |
|----------------------------|----------|--------------------------------|
| `react`                    | ^19      | Core framework                 |
| `react-dom`                | ^19      | DOM rendering                  |
| `zustand`                  | ^5       | State management               |
| `@tanstack/react-query`    | ^5       | Server state & caching         |
| `@tanstack/react-virtual`  | ^3       | Virtual scrolling (registers)  |
| `recharts`                 | ^3       | Charts & graphs                |
| `vite`                     | ^8       | Build tool & dev server        |
| `typescript`               | ~5.9     | Type checking (strict mode)    |
| `eslint`                   | ^9       | Linting (no Prettier)          |

No component library (no shadcn, MUI, Ant Design). All UI is custom-built.

## Directory structure

```
frontend/src/
├── api/
│   └── client.ts              # Typed fetch wrappers — the ONLY place that calls fetch()
├── components/
│   ├── Dashboard.tsx          # Summary cards & embedded charts
│   ├── Sidebar.tsx            # Navigation & recent accounts
│   ├── StatusBar.tsx          # Footer status bar
│   ├── PlannedToggle.tsx      # Actual ↔ Actual + Planned pill button
│   ├── CommandPalette.tsx     # Cmd+K fuzzy-search command menu
│   ├── AccountRegister.tsx    # Transaction table for a single account
│   ├── Composer.tsx           # Unified posting surface — transactions AND series
│   ├── AccountModal.tsx       # Modal form for account CRUD
│   ├── InlineEditor.tsx       # Inline transaction editing in register
│   ├── InlineAutocomplete.tsx # Reusable autocomplete dropdown
│   └── reports/               # Statement & chart components
├── hooks/
│   └── useKeyboardNav.ts      # Global keyboard shortcuts
├── stores/
│   └── appStore.ts            # Zustand global store
├── styles/
│   └── global.css             # CSS variables, layout, theme
├── types/
│   └── index.ts               # All TypeScript type definitions
├── utils/
│   ├── format.ts              # Currency & date formatting
│   └── dateUtils.ts           # Smart date parsing
├── App.tsx                    # Root component with tab routing
└── main.tsx                   # Entry point — React Query provider setup
```

## Styling

### Approach: vanilla CSS + CSS variables

No Tailwind, no CSS-in-JS, no CSS Modules. All styles live in plain `.css` files with a centralized variable system.

### Theme system (`src/styles/global.css`)

```css
:root {
  --bg-primary: ...;
  --bg-secondary: ...;
  --text-primary: ...;
  --text-muted: ...;
  --accent: ...;
  --amount-positive: ...;
  --amount-negative: ...;
  --flag-pending: ...;
  --flag-confirmed: ...;
  --row-height: 32px;
  --sidebar-width: 300px;
  --font-mono: ...;
  --font-sans: ...;
}

@media (prefers-color-scheme: dark) {
  :root { /* dark overrides */ }
}
```

### Rules

- **New colors**: add a CSS variable in `global.css`, never hard-code hex values
- **Dark mode**: every color must work in both light and dark — use variables
- **Layout**: prefer CSS Grid and Flexbox; avoid absolute positioning unless necessary (modals are the exception)
- **Component styles**: use `className` strings referencing classes in `global.css` or `App.css` — no inline `style={{}}` except for computed values
- **No new CSS files**: add styles to `global.css` unless the component has significant standalone styling needs

## Component patterns

### File structure

```tsx
// 1. Imports
import { useState } from 'react';
import { useAppStore } from '../stores/appStore';
import type { Transaction } from '../types';

// 2. Props interface (if needed)
interface TransactionRowProps {
  txn: Transaction;
  onSelect: (txn: Transaction) => void;
}

// 3. Component as default export
export default function TransactionRow({ txn, onSelect }: TransactionRowProps) {
  const viewMode = useAppStore((s) => s.viewMode);
  const [isHovered, setIsHovered] = useState(false);

  const handleClick = () => onSelect(txn);

  return <div onClick={handleClick}>...</div>;
}
```

### Rules

- **Default exports** for all components
- **Props interface** defined in the same file, directly above the component
- **No barrel files** (`index.ts` re-exports) — import components by their file path
- **No wrapper/HOC patterns** — use hooks for shared logic
- **No component library** — all UI is hand-built (modals, autocomplete, dropdowns, tabs, command palette)
- **Keep components focused** — if a component exceeds ~500 lines, consider extracting sub-components

## The Composer (`Composer.tsx`) — one way to post

`Composer.tsx` is the single surface for creating and editing **both** transactions and series. It
replaced four components — `FastInput`, `AdvancedInput`, `TransactionModal`, `SeriesModal` (all
deleted) — collapsing "simple / multiposting / recurring / installment" into one input that grows
only as much as the transaction needs.

- **Opened via `openComposer(opts?)`** (store). `{ txn }` edits one occurrence (or a plain txn),
  `{ series }` edits a whole series, `{ initial: 'split' | 'repeat' }` pre-discloses a new draft.
  The legacy `openTxnModal` / `openSeriesModal` remain as thin **shims** → `openComposer`, so every
  existing call-site (register rows, Cmd+N, palette, SeriesView) still works.
- **Levels**: L0 = the smart line (pill parser from the old FastInput — `$ @ > # ^ !` + a schedule
  chip via `scheduleParser`). L1 = the editable posting grid (the old AdvancedInput). Details,
  schedule (Repeat), and the series/occurrence panels are **add-on wings**.
- **Amount + installment shortcuts** (`utils/fastInputParser.ts` + `scheduleParser.ts`): a bare
  number becomes the amount on space — a plain integer (`230`, `750`), a decimal (`212,90`), or a
  thousands-grouped number (`1.234,56`), all locale-aware (pt/BRL vs en), no `$` needed (`$` still
  works; only a bare zero is rejected). Dates are detected first (they own `/ . -`), so `12/08`
  stays a date. Installments use `*` = per-installment × count (`212,90*10` → 10 × 212,90 each,
  count is integer-only) and `:` = total ÷
  count (`1000:10` → 10 × 100 each, `amountIsTotal`). `/` is **never** a schedule — it belongs to
  dates (`15/03`, `1000/10` read as day/month), which is why division uses `:`. (The old `x`/`×`
  forms were removed.) **All of this is detected on space**, mirroring dates/tags — the parser only
  fires once the token is complete, so `212,90*10` never commits at `*1`. When a schedule is
  detected, the **Repeat wing opens automatically** (as if the button were pressed).
- **A foreign-currency amount on the smart line** — the symbol **glued** to the number
  (`5USD`, `100.10BRL`, `10petr4`; any symbol the ledger knows, or an explicit uppercase 3-letter
  code). `5 USD` with a space is deliberately *not* read, so an ordinary word after a number never
  becomes a currency and the other fast-input tokens stay untouched: the payment leg
  stays in that currency with `@ rate`, and the expense leg is written in the operating currency
  at the rate — the ledger's latest `USD→BRL` price by default, editable in the **Rate** field
  under the preview. With no rate known, both legs stay in the foreign currency (the expense
  account then holds USD). Rationale: budgets and the P&L keep reading in BRL, and the
  `currency_accounts` plugin owns the FX result of the USD account.
- **The Commodity wing** (`initial: 'commodity'`, or the `◇ Commodity` disclosure): Buy / Sell /
  Exchange with quantity, commodity (autocomplete + inline "declare"), unit price in the OC, optional
  fees, cash and asset accounts. The **asset account decides the syntax** — an account with a booking
  method *holds to sell* and gets `{cost}`; one without *spends* and gets `@ price`
  ([`../plans/PLAN-commodities-ux.md`](../plans/PLAN-commodities-ux.md) §2.1). Selling from a `NONE`
  account pre-fills the average cost from `/api/holdings`; other bookings get a lot picker
  ("Automatic" → `{}`); the gain leg (`Income:Gains`, editable) is sent with no amount so Beancount
  interpolates it. `utils/commodityPreview.ts` (pure, unit-tested) builds both the `PostingInput[]`
  payload and the Beancount preview from one draft, so they cannot disagree. Commodity and Split are
  mutually exclusive; Repeat is disabled while the wing is open; the wing is hidden when editing.
- **The `>` route picker**: `>` builds a `from → to` route in one fluid motion (no cleared input) —
  pick `from`, focus flows to `to`, `⇄` flips direction, amount sign follows the route. The dropdown
  is fuzzy + personally-ranked (usage counts from all loaded txns, recents this session, the payee's
  usual account) via `utils/accountRank.ts` (pure, unit-tested). The resolved route becomes the
  `accounts` pill (`from` = primary, `to` = secondary). Replaced the old two-step "expense / pay-from"
  dance. Splits (3+ postings) stay in the grid.
- **Layout — the modal never scrolls.** A fixed-width center column stays put; Details docks as a
  **left** wing, schedule/series as a **right** wing; each wing is absolutely positioned off the
  center so opening one never shifts it. Only a wing's own body scrolls. See the `.cx-*` classes in
  `global.css`.
- **Date pill — visible, sticky, mandatory.** A new draft seeds a `today` pill (rendered with the
  shared `CalendarIcon` from `components/icons` — no emoji); it's owned by a single `date → pill` sync
  effect (so the typed-date token, the Details date field, and the seed all agree, with a friendly
  `today`/`yesterday`/`DD/MM` label). It has no × (date is required — click it to edit in Details).
  `finish()` on save-&-continue **keeps** the date and re-seeds its pill, so a run of same-day entries
  reuses it; all other fields clear.
- **Preview before accounts.** As soon as an amount (± installment plan) is set, the L0 preview shows
  the breakdown (`120.00 × 10 (total 1200)`) even with no route yet — the `postings` memo emits one
  account-less row for display, filtered out of balance/save. Picking a route upgrades it to the full
  `from → to` line + balance.
- **Save routing** falls out of scope + schedule: occurrence → `editTransaction`; whole series →
  `reviseSeries`; new draft with a schedule → `createSeries`; else → `addTransaction`. Series
  actions (extend / cancel / edit-plan) live in the right wing. See
  [`../features/series.md`](../features/series.md).
- **Series data is resolved live** from the `["series", …]` query (not the snapshot passed at open),
  so a revise/extend/cancel is reflected in the wing without reopening.

## State management (Zustand)

Single global store in `src/stores/appStore.ts`, accessed via `useAppStore()`.

```tsx
// Reading state — always use a selector
const viewMode = useAppStore((s) => s.viewMode);
const { openTab, closeTab } = useAppStore((s) => ({
  openTab: s.openTab,
  closeTab: s.closeTab,
}));

// Calling actions
useAppStore.getState().toggleViewMode();
```

### What belongs in the store

| In store (global)          | Local state (`useState`)   |
|----------------------------|----------------------------|
| Active tab, tab list       | Form field values          |
| Modal open/close state     | Hover / focus state        |
| View mode (actual/combined)| Dropdown open/close        |
| Theme preference           | Temporary validation errors|
| Command palette open/close | Component-scoped UI toggles|

### Rules

- **No slices or reducers** — just plain setter functions in the store
- **Selectors for reads** — `useAppStore((s) => s.thing)`, never `useAppStore()` without a selector (see [`../pitfalls.md`](../pitfalls.md))
- **`getState()` for fire-and-forget** — actions called outside React components can use `useAppStore.getState().action()`
- **Signal pattern** — for cross-component communication without shared data, use a counter that increments (e.g., `newTxnRequestId`)

### Global filters open scoped to the current year

`periodPreset` initialises to `DEFAULT_PERIOD_PRESET` (`'this-year'`), not to
"All time". On a ledger with years of history, an unbounded first paint makes
every page load the whole file — the `/api/transactions` payload alone roughly
doubles, and the row count the browser has to render doubles with it.

Three properties make this work, and each is load-bearing:

- **The scope is the store's *initial* state**, not something a component
  applies after mounting. The first request a page fires is already bounded —
  there is no unfiltered fetch to waste, and no double fetch when a filter
  lands a moment later.
- **It is visible.** The FilterBar renders the period as an active pill from the
  first paint (`2026`, plus the resolved range), so a scoped number never looks
  like a total. The bar shows on every view that filters its data; Budget is the
  one exclusion, since it has its own month navigation.
- **It is one click to leave.** The pill's ✕ widens to All time — the pill only
  earns its place if dismissing it does the useful thing. `clearFilters()`
  ("Clear all", Cmd+K) returns to the default *year*, never to unbounded, so
  clearing a filter can't silently turn into a full-ledger load. All time stays
  an explicit choice: the Period dropdown, or Cmd+K → "Filter: All Time".

Once ‹ / › turns a preset into an explicit range, the pill still reads in words
(`formatPeriodRange`): a whole month is its name ("November", "January 2027"
outside the current year), a calendar year is its number, other whole-month
spans are "Sep – Nov 2026". Only windows that aren't month-aligned fall back to
raw ISO dates.

`hasActiveFilters()` treats the default year as *not* active (otherwise "Clear
all" would show permanently with nothing to clear) but does count All time, so
there is always a way back. Presets resolve at query time via
`resolvePeriodDates`, so "this year" keeps meaning *now* without a reload.

### Account filter on a page with its own account: intersect, never replace

Two pages carry their own account context: the open register and the
Account-Balance chart. When the global Account filter is set on top of one of
those, the two must **intersect** — show entries touching *both* — because
"filter this register by `Expenses:Daily:Clothing`" means *that account's
movements through this one* (counterpart semantics), not the filtered account's
whole history pasted into an unrelated register (the original behavior, a real
reported bug: PLAN-global-filters §5.9 prose said "the global filter wins" and
that shipped).

Mechanics: `appendFilters` in `api/client.ts` sends the global account as
`filter_account` whenever the fetcher already set `account` or `subtree` (the
page's context), and only then; the backend passes both to `get_filtered_entries`,
which chains one Fava `AccountFilter` per name — each pass narrows the
survivors, so a list means AND. Opening balances and the chart's `consolidate`
decision stay anchored on `account` alone. Pages without their own account
context are untouched — their only account is the global one, sent as `account`
exactly as before.

### Account Balance chart — picking several accounts

The chart's account control is a tree picker (`reports/AccountTreePicker.tsx`),
not a `<select>`: it has to answer "these accounts together" and "this account
and everything under it", which a flat single-choice list cannot.

- **The selection is a set of account names**, each standing for that account's
  *own* postings, kept in `appStore.balanceChartAccounts` (store state so it
  survives leaving the Charts tab and Cmd+K can set it). "An account with its
  children" is simply the account plus every descendant in the set — which is
  what makes a parent's checkbox tri-state (full / partial / empty).
- **Clicking an account takes it with its children**; ⌥-click flips that one
  account alone. The common ask is the plain gesture.
- **`compactSelection` folds a fully-selected branch into one `subtree`
  scope** before anything leaves the picker, so the request, the chips and the
  legend say `Assets:Bank + children` instead of listing a dozen names. A
  branch with one child unchecked falls back to account-by-account, still
  folding whatever sub-branches are complete.
- **Clearing is one click outside the menu**: a `Clear` button sits beside the
  picker (disabled when nothing is selected, so the row never shifts), besides
  the one in the panel's footer and the per-scope ✕ on each chip.
- All of this is pure logic in `utils/accountSelection.ts` (tested); the
  component only renders it. The backend contract is in
  [`../backend/reports.md`](../backend/reports.md#account-balance--one-account-an-account-with-its-children-or-several).

## Data fetching (React Query)

### Global config (`main.tsx`)

```tsx
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 30_000,
      placeholderData: keepPreviousData,
    },
  },
});
```

`staleTime` exists because the ledger only changes when this app writes to it
(mutations already invalidate the affected keys) or when the file is edited
outside — which the backend catches with its mtime check on the next read. So a
remount is not a reason to refetch; without it, every tab switch re-fetched data
already in cache.

`placeholderData: keepPreviousData` keeps the previous window's data on screen
while a new filter loads, instead of dropping to a blank "Loading…". Filter
changes read as instant even when the request is not.

### Query pattern

```tsx
const viewMode = useAppStore((s) => s.viewMode);

const { data, isLoading } = useQuery({
  queryKey: ['income-expense', year, interval, viewMode],
  queryFn: () => fetchIncomeExpense(year, interval, viewMode),
});
```

### Rules

- **`viewMode` in every query key** — so React Query refetches when the toggle changes (see [`../features/planned-toggle.md`](../features/planned-toggle.md))
- **Global filters go in the key *and* the fetch** — `useFilterParams()` feeds both. Putting `filters` only in the `queryKey` is a silent bug: the query refetches on every filter change but keeps requesting the whole ledger, so the page shows unfiltered numbers at full cost. This was a real bug in `Dashboard.tsx`. Any view that reads entries takes the global filters — the only deliberate exceptions are the Composer's series/usage lookups, which must see beyond the current window.
- **Wrap `queryFn` in a lambda** — `() => fetchFoo(args)`, never pass `fetchFoo` directly. React Query passes its own context object as the first argument, which corrupts parameters. This was a real bug — see [`../pitfalls.md`](../pitfalls.md).
- **Query keys are arrays** — include all parameters that affect the result
- **Mutations invalidate related queries**:

  ```tsx
  onSuccess: () => {
    queryClient.invalidateQueries({ queryKey: ['transactions'] });
    queryClient.invalidateQueries({ queryKey: ['accounts'] });
  }
  ```

## API layer (`src/api/client.ts`)

Centralized typed fetch wrappers. Components never call `fetch()` directly.

```tsx
// Correct — component uses API function
const data = await fetchTransactions(account, viewMode);

// Wrong — component calls fetch directly
const res = await fetch(`/api/transactions?account=${account}`);
```

### Adding a new endpoint

1. Add the fetch function in `client.ts`
2. Define the response type in `src/types/index.ts`
3. Use it in the component via `useQuery` or direct call for mutations

### `viewMode` parameter

Every endpoint that reads entries accepts `view_mode` as a query parameter. The API client always passes it:

```tsx
export async function fetchIncomeExpense(
  year: number, interval: string, viewMode: string
): Promise<IncomeExpenseResponse> {
  const params = new URLSearchParams({
    year: String(year), interval, view_mode: viewMode
  });
  return get(`/api/reports/income-expense?${params}`);
}
```

For chart endpoints, when `viewMode === 'combined'`, components send `view_mode=comparative` to get separate actual/planned series for stacked rendering. Non-chart components send the raw `viewMode` value. See [`../features/planned-toggle.md`](../features/planned-toggle.md).

## TypeScript conventions

### Compiler strictness (`tsconfig.app.json`)

```json
{
  "strict": true,
  "noUnusedLocals": true,
  "noUnusedParameters": true,
  "noFallthroughCasesInSwitch": true,
  "noUncheckedSideEffectImports": true,
  "erasableSyntaxOnly": true
}
```

### Rules

- **All API responses must have explicit types** in `src/types/index.ts`
- **No `any`** without a justifying comment explaining why it's necessary
- **Props interfaces** defined in the component file, not in `types/index.ts` (unless shared across multiple components)
- **Use `type` imports** when importing only types: `import type { Foo } from ...`
- **Centralized types** — all shared types (API responses, domain models) live in `src/types/index.ts`. Do not scatter type definitions across files.

## Utilities

### `src/utils/format.ts`

| Function                           | Purpose                                    |
|------------------------------------|--------------------------------------------|
| `getLocale(currency)`              | Maps currency code → locale string         |
| `formatAmount(value, currency)`    | Formats number with locale-aware currency  |
| `formatDateShort(isoDate, currency)` | Short date per locale                    |
| `formatDateFull(isoDate, currency)`  | Full date per locale                     |
| `getDatePlaceholder(currency)`     | Input placeholder matching locale format   |

### `src/utils/dateUtils.ts`

| Function               | Purpose                                                                             |
|------------------------|-------------------------------------------------------------------------------------|
| `today()`              | Returns current date as `YYYY-MM-DD`                                                |
| `parseSmartDate(input)`| Parses `"t"` → today, `"y"` → yesterday, `"DD/MM/YYYY"`, `"DD/MM"`, ISO dates        |

### `src/hooks/useKeyboardNav.ts`

Global keyboard shortcuts registered in `App.tsx`:

| Shortcut                | Action                                 |
|-------------------------|----------------------------------------|
| `Cmd+K`                 | Open command palette                   |
| `Cmd+Shift+N` / `Alt+N` | New transaction                        |
| `N`                     | New transaction (when not in input)    |
| `P`                     | Toggle view mode (actual ↔ combined)   |
| `Escape`                | Close command palette                  |
| `Cmd+W`                 | Close current tab                      |

When adding new shortcuts, register them in `useKeyboardNav.ts` and ensure they don't conflict with browser defaults or existing shortcuts.

## Navigation / tab system

### MDI-style tabs

The app uses an IDE-like tab system instead of URL routing.

```tsx
interface Tab {
  id: string;           // e.g., "register:Expenses:Food"
  type: 'register' | 'report' | 'accounts' | 'dashboard';
  account?: string;     // For register tabs
  label: string;        // Display name in tab bar
}
```

### How to add a new tab type

1. Add the type to the `Tab` union in `types/index.ts`
2. Add a case in `App.tsx` render switch to render the right component
3. Create an `openTab()` call in the relevant trigger (sidebar, command palette)

### Behavior

- Clicking an existing tab switches to it (no duplicates)
- `Cmd+W` closes the active tab
- Tab overflow is handled with a "more" dropdown menu

## Loading, error, and empty states

### Standard pattern

```tsx
const { data, isLoading } = useQuery({ ... });

if (isLoading) return <div className="report-loading">Loading...</div>;
if (!data)     return <div className="report-empty">No data</div>;

return <div>{ /* render data */ }</div>;
```

### Rules

- Every data-fetching component must handle all three states
- Use `report-loading` and `report-empty` CSS classes for consistent styling
- Error states in modals: wrap mutation calls in try-catch, display error message from the API response (`data.detail`)
- The app header shows a persistent error banner for `.beancount` parsing errors returned by `/api/errors`

## Naming conventions

| Context            | Convention         | Example                     |
|--------------------|--------------------|-----------------------------|
| Component files    | `PascalCase.tsx`   | `Composer.tsx`              |
| Hook files         | `usePascalCase.ts` | `useKeyboardNav.ts`         |
| Utility files      | `camelCase.ts`     | `format.ts`, `dateUtils.ts` |
| Store files        | `camelCase.ts`     | `appStore.ts`               |
| Type files         | `camelCase.ts`     | `index.ts`                  |
| CSS files          | `camelCase.css`    | `global.css`                |
| Functions          | `camelCase`        | `formatAmount()`            |
| Components         | `PascalCase`       | `AccountRegister`           |
| Interfaces/Types   | `PascalCase`       | `Transaction`, `ViewMode`   |
| Constants          | `UPPER_SNAKE_CASE` | `BASE_URL`                  |
| CSS variables      | `--kebab-case`     | `--bg-primary`              |

## Related

- [Cmd+K rule](command-palette.md) — every user-facing action must be registered
- [Planned toggle feature](../features/planned-toggle.md) — `viewMode` and chart rendering
- [Known frontend pitfalls](../pitfalls.md)
- [PR checklist](../pr-checklist.md)
