---
type: feature
last_updated: 2026-12-27
---

# Planned toggle — Actual vs Actual + Planned

Beancount transactions have a flag field: `*` (cleared/confirmed) or `!` (pending/planned). The **Planned toggle** controls whether `!` transactions are included in reports.

## Two states

| Toggle state         | Meaning                          | Backend `view_mode` |
|----------------------|----------------------------------|---------------------|
| **Actual**           | Only `*` transactions            | `actual`            |
| **Actual + Planned** | All transactions (default)       | `combined`          |

## Backend: `get_filtered_entries()`

Centralized in `backend/ledger.py`. Every endpoint calls it instead of accessing `ledger.all_entries` directly:

```python
entries = get_filtered_entries(ledger, view_mode)
```

- `"combined"` → returns `ledger.all_entries` unchanged
- `"actual"` → filters out `!` transactions; structural directives (`Open`, `Close`, `Balance`, `Price`, `Commodity`) always pass through
- `"planned"` → filters out `*` transactions; structural directives pass through

See [`../backend/modules.md`](../backend/modules.md) for the full `ledger.py` contract.

## Endpoint `view_mode` parameter

Every endpoint that reads entries accepts an optional `view_mode` query param:

| Endpoint group                                               | Accepted values                                   | Notes                                                             |
|--------------------------------------------------------------|---------------------------------------------------|-------------------------------------------------------------------|
| Chart endpoints (income-expense, account-balance, net-worth) | `actual`, `planned`, `combined`, `comparative`    | `comparative` returns both `series` and `planned_series`           |
| Statement endpoints (income-statement, balance-sheet, cashflow) | `actual`, `planned`, `combined`                | Simple filter pass-through                                         |
| accounts, transactions                                       | `actual`, `planned`, `combined`                   | Simple filter pass-through                                         |

Default is always `"combined"` (backward-compatible).

## Frontend state

`viewMode` lives in `appStore.ts` as `'actual' | 'combined'`.

## Frontend UI

- `PlannedToggle.tsx` renders a pill button in the app header
- `P` key toggles between states (via `useKeyboardNav.ts`)

## Effect on queries

Every `useQuery` includes `viewMode` in its `queryKey`, so toggling automatically triggers refetches across all visible data. Missing `viewMode` from a query key produces stale UI — see [`../pitfalls.md`](../pitfalls.md).

## Chart rendering in combined mode

| Chart                 | Actual mode  | Combined mode                                                                   |
|-----------------------|--------------|---------------------------------------------------------------------------------|
| Income vs Expenses (dashboard) | Solid bars   | One bar per measure = actual + planned; the planned part stacked on top, lighter and dashed. Income above zero, expenses below. |
| Net Worth             | Solid columns + lines | Net Worth column = actual + planned (planned part lighter and dashed); Assets and Liabilities lines go dashed from the first period carrying anything planned |
| Budget charts (Reports → Charts) | Solid columns, plain cells | Columns = actual + planned, the planned part lighter and dashed; grid cells that include planned get a dashed edge. Budget with nothing posted yet is a third, fainter style — a dotted outline (see [`budgets.md`](budgets.md) §9) |
| Dashboard cards       | Main value   | Combined total as main value, "X planned" subtitle                              |

When `viewMode === 'combined'`, chart components send `view_mode=comparative` to the API to receive separate `series` and `planned_series` arrays. Non-chart components send `view_mode=combined`.

### One mark per measure — never actual and planned side by side

The global toggle already answers "what does this look like without planned?",
so a chart does not repeat the question inside itself. Planned therefore has
**no series of its own** in any legend or tooltip: each measure is one mark
that already includes it, and the planned share is told apart by *style* —
lighter and dashed. A first version of Net Worth drew "(with Planned)" twins
for all three measures (six lines, each overlapping its own twin for most of
the range) and it read as noise.

Mechanics shared by both charts:

- The actual and planned marks of a measure carry the **same series name**;
  tooltip and legend dedupe by it (`payloadUniqBy`), and the tooltip formatter
  reads the combined amount off the row, not the first mark's value.
- Row shaping is pure and tested: `utils/incomeExpenseSeries.ts`
  (`mergeIncomeExpense`) and `utils/netWorthSeries.ts` (`mergeNetWorth`).
- A one-line note under the chart explains the style and points at `P`.

**Income vs Expenses** are flows per period: a period missing from either
series is zero, and the planned part simply stacks on the actual bar.

**Net Worth** is cumulative and sparse — each series has a point only where it
had transactions — so a period missing from either one keeps that series' last
value. Adding `0` instead (the original bug) made the planned amount vanish in
every month without a planned entry of its own.

### Net Worth: columns for the headline, lines for its components

Assets and liabilities are several times larger than net worth and sit on
opposite sides of zero. On one shared axis they squeeze net worth into a
sliver: a net worth that went from 143k to 371k drew as a nearly flat line on
an axis running −700k…700k. So, as in the Account Balance chart (the aggregate
dominates; components are lines):

- **Net Worth is a column on the left axis**, which carries nothing else and
  starts at zero, as columns must. The actual part is solid; what planned adds
  is stacked on top. Where planned *lowers* net worth there is nothing to
  stack, so the column is the combined figure drawn planned-style as a whole
  (`net_worth_cut`).
- **Assets and Liabilities are lines on the right axis**, fitted to them by
  `readableExtent` — which keeps zero when a series comes close to it and never
  lets a barely-moving series fill the chart. Each line is solid, then dashed
  from the first period carrying anything planned; the two stretches share that
  one point so the line is unbroken.
- `columnSides` leaves a side of zero off the column axis when nothing visible
  sits there (a net worth a few hundred below zero in month one would otherwise
  reserve a whole tick step for an invisible column).
- The summary row shows the latest combined figures with the planned part
  beneath each, signed, mirroring the dashboard cards.

## Key invariants

1. **Default backward compatibility** — no `view_mode` param = `combined` = current behavior
2. **Accounting equation in actual mode** — `Assets + Liabilities + Equity == 0` still holds
3. **Non-transaction entries are never filtered** — `Open`, `Close`, `Balance`, `Price`, `Commodity` always pass through
