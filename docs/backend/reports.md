---
type: pattern
last_updated: 2026-12-27
---

# Accounting reports — correct Fava usage

These are the canonical patterns for each report. All of them delegate to Beancount/Fava rather than reimplementing the logic. See [`../principles/beancount-first.md`](../principles/beancount-first.md).

## Income Statement (P&L)

```python
from beancount.ops import summarize
from beancount.core import realization

# clamp_opt zeros Income/Expenses before the period and truncates after.
# This is what Fava uses internally.
clamped, _ = summarize.clamp_opt(
    ledger.all_entries, begin_date, end_date, ledger.options
)
real_root     = realization.realize(clamped)
income_node   = realization.get(real_root, "Income")
expenses_node = realization.get(real_root, "Expenses")
```

## Balance Sheet

```python
from beancount.ops import summarize

# cap_opt closes Income/Expenses → Equity automatically.
# Guarantees Assets = Liabilities + Equity with NO manual retained earnings logic.
closed    = summarize.cap_opt(ledger.all_entries, ledger.options)
real_root = realization.realize(closed)
```

**Invariant**: `total_assets == total_liabilities + total_equity + unrealized_gains`, where `unrealized_gains` is `0.00` under the `units` and `at_cost` lenses. This MUST pass on every generated Balance Sheet (both `combined` and `actual` view modes, every `conversion`). Tested in `backend/tests/test_reports.py` and `backend/tests/test_routers.py` — see [`testing.md`](testing.md).

`cap_opt` is necessary but not sufficient: every section is also reduced with `convert.get_cost` before the operating currency is split from the rest. A position held at cost has its OC value locked inside a non-OC `units` currency, and without the reduction that value leaves the equation. See [`../features/commodities.md`](../features/commodities.md) §9 — and note that the test helper must **call** this function rather than reimplement it, which is how the violation went unnoticed.

## The conversion lens (`conversion=`)

Every report endpoint (`net-worth`, `income-statement`, `balance-sheet`,
`account-balance`, `income-expense`) and `/api/holdings` accept
`conversion ∈ units | at_cost | at_value | <CURRENCY>`, default **`at_value`**.
Anything else is a 400. The lens is resolved once with
`fava.core.conversion.conversion_from_str` and applied to inventories with
Fava's `cost_or_value` / `convert_position` over `FavaLedger.prices`
(a `FavaPriceMap`). Ledgr never multiplies units by a price itself.

- **`units`** — raw quantities; non-OC positions stay in `other_*` buckets.
- **`at_cost`** — `convert.get_cost`; a held-at-cost position contributes its
  basis, a held-at-price position stays in `other_*`. This is the lens under
  which double-entry closes on its own (§ Balance Sheet).
- **`at_value` / `<CURRENCY>`** — market value through the price map, chaining
  through the cost currency when needed (`XAU {1700 USD}` → USD → BRL). The
  Balance Sheet reports the residual `A − L − E` as `unrealized_gains`, a
  **computed** line: it is never posted (Beancount 3 dropped the `unrealized`
  plugin; Fava computes it at presentation too). For a ledger with the
  `currency_accounts` plugin the FX side of that residual is already in
  `Equity:CurrencyTrading:*`, so `unrealized_gains` is only the held-at-cost part.
- An operating-currency-only ledger returns **byte-identical** numbers under
  every lens — pinned by an HTTP-level regression test over `minimal.beancount`.
- `GET /api/accounts` takes the same `conversion` and adds `value` (subtree
  total in the report currency under the lens, `null` when nothing converts)
  and `other` (positions the lens could not value) to every node; `balance`
  stays the raw position list. The tree shows `value` as the primary number
  and the non-OC units on a muted second line.

`POST /api/plugins` turns the four recommended plugins (`implicit_prices`,
`coherent_cost`, `check_average_cost`, `currency_accounts`) on or off by
rewriting the `plugin` lines of the **top-level** file through
`FavaLedger.file` — Beancount ignores `plugin` directives in included files.
`currency_accounts` takes an Equity base account (default
`Equity:CurrencyTrading`), opened when missing.

Holdings (`/api/holdings`) lists every non-OC position per (account,
commodity): units, cost in the cost currency, market value and unrealised gain
in the report currency, `lots` (null for booking `NONE`, where Beancount does
not reduce lots), and `fx_result` (market value of the `currency_accounts`
subtree) when that plugin is on. `unrealized_gains` on the Balance Sheet and
`totals.unrealized` on Holdings are computed by independent paths and a test
asserts they agree. See [`../plans/PLAN-commodities-ux.md`](../plans/PLAN-commodities-ux.md) §4.

## Time series (charts)

```python
from fava.util.date import Interval

filtered = ledger.get_filtered(time="2026")
trees, date_ranges = ledger.interval_balances(
    filtered, Interval.MONTH, "Income"
)
```

## Account balance — one account, an account with its children, or several

`GET /api/reports/account-balance` charts a **selection**, given by two
repeatable parameters:

| Parameter | Charts |
|---|---|
| `account=X` | `X`'s **own** postings — an exact match, children not included |
| `subtree=X` | `X` together with every descendant |

`_selection_scopes` turns them into non-overlapping `(account, with_children)`
scopes. Two rules live there:

- An `account` that is a pure grouping node (`Assets:Investments`: children but
  no postings of its own) is treated as a `subtree` — matched exactly it would
  chart a flat zero line, accurate but useless. **Detection uses
  `ledger.all_entries`**, not the filtered entries: the account filter itself
  would mask whether the account has own postings.
- A scope already covered by a selected subtree is dropped, so no posting is
  counted twice.

A single plain account answers `{"series": [...]}` and nothing else. Anything
wider answers the combined balance plus one series per component:

```jsonc
{
  "consolidated": true,
  "series":   [ /* running sum of the whole selection */ ],
  "children": [ { "account": "...", "name": "Personnalite", "series": [...] } ]
}
```

What the components are depends on the selection:

- **One subtree** → its immediate children; grandchildren aggregate into them
  (`Investments:Personnalite:Float` → `Personnalite`). Postings on the account
  itself form one more component, named `"<leaf> (own)"`. Drill deeper by
  selecting a child.
- **Several scopes** → one component per scope, flagged `"subtree": true` when
  it is an account rolled up with its children. `name` is the account relative
  to the selection's common parent (`Checking`, `Savings`), falling back to the
  full name across different roots.

Rules that the tests pin (all in `_compute_bucketed_balance`, which every
consolidated shape goes through):

- **Components reconcile with the total in every period** — the sum of the
  child series equals `series` at each index. A regression here shows the
  reader two contradictory numbers on one chart.
- **Every child series is index-aligned** with `series` (zero-filled before its
  first movement), so the frontend can zip them into one row per period.
- **Components that round to zero in every period are dropped** — an account
  opened but never moved must not add a flat line. Note this is a *period-end*
  test: an account that accrues and settles inside every period is correctly
  omitted at that granularity.
- Components are ordered by **descending final absolute balance**.

Entries are narrowed to the selection with Fava's `AccountFilter`: a single
scope passes the account name as before; several pass one regular expression
built by `ledger.account_any_pattern` (`get_filtered_entries(account_any=…)`),
which keeps an entry touching *any* of them. `filter_account` — the global
Account filter — still intersects with the whole selection.

The frontend draws the total as **bars** on the left axis and each component as
a **line** on an independently-scaled right axis, so a small component stays
readable beside a dominant one without competing with the total. The picker
that builds the selection is described in
[`../frontend/guidelines.md`](../frontend/guidelines.md#account-balance-chart--picking-several-accounts).

## Budget series

`GET /api/budget/series` — the budget month by month — lives in the budget
router, not here: it is the Budget page's own month builder, lined up over a
period. See [`../features/budgets.md`](../features/budgets.md) §9.

## BQL queries

```python
from beancount.query import query as bql

result_types, result_rows = bql.run_query(
    ledger.all_entries,
    ledger.options,
    "SELECT account, sum(position) WHERE account ~ '^Assets:' GROUP BY account"
)
```

## Cash Flow — the one exception

Custom logic lives in [`cashflow.md`](cashflow.md). Everything else should use the patterns above.
