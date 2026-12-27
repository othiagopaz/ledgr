---
type: feature
last_updated: 2026-12-27
---

# Budgets — zero-based envelopes + indirect-method cash bridge

A separate **Budget** surface where the user allocates expected income into
per-account monthly envelopes (zero-based budgeting) and watches each envelope
drain as real transactions land. The view's summary is an **indirect-method
cash bridge** that reconciles accrual Net Income down to **Net Cash Flow**,
which ties to the Cash Flow Statement.

Purely additive: it does not modify the 3-statement engine, transaction CRUD,
or the global filter layer. If the feature were deleted, `cashflow.py`,
`serializers.py`, `account_types.py`'s existing helpers, and the cashflow/
reports/transactions routers would be byte-identical (the budget only *reads*
`get_filtered_entries` and mirrors — never imports — the cashflow classifier).

This page is the single source of truth; it folds in the full design history
that previously lived in `docs/plans/PLAN-budgets*.md`.

---

## 1. Core principle — delegate to Fava

Beancount has no budget concept; **Fava does**. Ledgr adopts Fava's native
directive **verbatim** (no `ledgr-budget` namespace), so the file stays readable
by vanilla Fava:

```
2026-06-01 custom "budget" Expenses:Food:Restaurant "monthly" 500.00 BRL
```

Fava's `BudgetModule` (`ledger.budgets`) parses these. `allocated` is **always**
`ledger.budgets.calculate(account, start, end)` — Ledgr never recomputes a
budget amount. `calculate`'s `date_to` is exclusive.

**One directive per (account, month), dated the 1st.** Ledgr writes exactly one
`monthly` directive per budgeted account per month. A `monthly` directive
round-trips exactly over a full calendar month (Fava breaks it into a daily rate
and re-sums). Fava keeps only the **last** directive per account+date if a file
ever contains duplicates — see §7 (the write path dedupes).

## 2. The three buckets

Each envelope tracks three numbers over operating-currency (OC) postings to the
account **and its descendants**:

| Bucket      | Source                                  |
|-------------|-----------------------------------------|
| `allocated` | Fava's `custom "budget"` directive      |
| `pending`   | postings on `!` (planned) transactions  |
| `realized`  | postings on `*` (confirmed) transactions|

- **Consumed is accrual**: an envelope drains when its expense posts, regardless
  of payment instrument. A credit-card purchase drains its expense envelope at
  purchase; paying the card bill drains nothing.
- **Income sign normalization**: `Income:*` postings are credits (negative); the
  orchestration layer negates income realized/pending so they read positive.
- Synthetic `clamp_opt` entries (flag `S`) are excluded — only `*`/`!` count.
- Non-OC postings are ignored (operating currency only).

### The `P` (Actual + Planned) toggle

The global planned/actual toggle drives presentation:

- **`actual`** — columns are split: `realized` = `*` only, `pending` = `!` only;
  `free = allocated − realized`.
- **`combined` ("Actual + Planned")** — planned is treated as **already done**:
  the displayed `realized` folds in pending (`realized + pending`), the displayed
  `pending` is blanked to 0, and `free = allocated − realized − pending`.

The envelope **bar** is a single solid fill of what counts in the current mode
(no hatched pending segment) over an empty `free` track, plus a thin pace marker
at `paced_allocation`. Overflow bleeds into an alert color for spend envelopes;
for income a full bar is "good" (the color mapping flips by `variant`).

## 3. Sections

Budgeted accounts group into three sections by account root **and** ledgr-type:

| Section | Accounts |
|---|---|
| **income** | `Income:*` |
| **expenses** | `Expenses:*` |
| **allocations** | `Assets`/`Liabilities` accounts that are `investment`-, `loan`- or `payable`-typed |

### Two filters, and they answer different questions

A posting reaches the Budget only if **both** pass. Confusing them is the
easiest way to misread why a row is missing:

| Filter | Scope | Question |
|---|---|---|
| `consumes_budget_cash` | the whole **transaction** | did money move (or will it, via card/payable)? |
| `budgetable_section` | the individual **posting** | is this account an envelope at all? |

The transaction filter runs first, and it is all-or-nothing: if no leg touches
`cash` / `credit-card` / `payable`, **nothing** from that transaction enters any
section. Only then does each posting get routed by its own root and ledgr-type.

```
Does the TRANSACTION touch cash / credit-card / payable?
│
├── NO ──► nothing from it enters the Budget
│          (asset write-down, depreciation, prepaid appropriation,
│           unrealised loss, monetary correction / TR)
│
└── YES ─► route each POSTING by root + ledgr-type:
           ├── Income:*                        → income
           ├── Expenses:*                      → expenses
           ├── investment / loan / payable      → allocations
           └── cash / receivable / prepaid /
               credit-card                      → no section
                                                  (the means of payment,
                                                   not the destination)
```

The consequence worth internalising: **the counterpart pair tells you nothing.**
Two transactions can be `Expenses:Financial:Fees` against
`Assets:Investments:XP` for the same amount and land differently —

```beancount
; brokerage fee paid from the bank → BOTH postings count
2026-01-10 * "corretagem"
  Expenses:Financial:Fees        50.00 BRL   ; → expenses
  Assets:Investments:XP         100.00 BRL   ; → allocations
  Assets:Bank:Main             -150.00 BRL   ; the cash leg

; same fee, deducted inside the broker → NEITHER counts
2026-01-20 * "corretagem descontada da posicao"
  Expenses:Financial:Fees        50.00 BRL
  Assets:Investments:XP         -50.00 BRL   ; no cash anywhere
```

A real example of the second shape: writing an asset down on sale.
`Assets:Vehicle:KA` is `investment` (a budgetable type) yet the write-down never
appears, because its transaction has no cash leg — while the *sale* of the same
asset, in its own transaction, does appear. Same account, two transactions, two
outcomes. This is also why the rule lives on the transaction and not on the
account: pay that same fee from the bank tomorrow and it budgets normally, with
nothing to reconfigure.

**Only `investment`, `loan` and `payable` allocation types are budgetable.**
Settling a payable is a planned cash outflow, exactly like paying down a loan.
cash (the pool itself), receivable (money that leaves and comes back) and
prepaid (cash already spent — see §4) are financial movements / instruments,
not budget envelopes — excluded from rows, ghosts and the closure, and
**rejected with 400** at write time. `Equity` is rejected too. The check is
**descendant-aware** (`is_budgetable_allocation`): budgeting a parent account
whose own ledgr-type is absent is allowed when a descendant is `investment`/
`loan` — e.g. budgeting `Liabilities:Loans` works because its typed child
`Liabilities:Loans:KA` carries the postings (which roll up). This mirrors the
Cash Flow Statement, which classifies by the typed posting account.

## 4. The budget is a CASH plan — every section requires a cash leg

The budget plans **spendable cash**, so **every section counts a posting only
when its transaction moves budgetable cash**
(`sum_account_postings(..., require_cash_counterpart=True)`) — the same rule the
Cash Flow Statement uses.

- **Income** — salary paid into the bank counts; money that never lands in your
  bank does not. A pension benefit (`Income:Salary:Additional → Assets:Investments`,
  no cash leg) or reinvested interest (`Income:Interest → Assets:Investments`)
  inflates the accrual Income Statement but is **not budget income** — budgeting
  against it would plan cash that never exists. It earns no income row.

  Deferred cash counts here too, symmetrically with expenses: a credit on the
  card statement (`Income:Interest → Liabilities:Credit-Card`, a refund or
  cashback) is budget income, because it reduces the bill you are going to pay.
  If a card *debit* drains an envelope, a card *credit* should fill one.
- **Allocations** — count cash↔investment/loan **both ways**: a contribution out
  (`Assets:Cash → Assets:Investments`) and a withdrawal back in
  (`Assets:Investments → Assets:Cash`, a negative allocation that funds a
  shortfall). broker→broker transfers (no cash leg) are excluded.
- **Expenses** — subject to the same rule, but the rule admits accrual:
  `consumes_budget_cash` accepts a **deferred-cash** leg (`credit-card` /
  `payable`, see `DEFERRED_CASH_TYPES`) as well as `cash`. So a card purchase
  still drains its envelope at purchase, before the bill is paid — that is what
  lets you budget card spend, and its timing gap surfaces in §5. An invoice
  received but unpaid (`payable`) works the same way: the expense is this
  month's, the cash follows.

  What the rule **excludes** is the accounting-only expense — appropriating a
  prepaid expense, depreciation, an asset write-off, an unrealised loss, a
  monetary correction. Those reduce profit without consuming cash, so an
  envelope for them would ask for money that never moves and the ZBB could
  never close. They also never surface as ghosts.

  Tested against a real ledger: 4 accounts / R$14k of accounting-only expense
  left the Budget, while R$53k of card spend stayed. `prepaid` is deliberately
  not a deferred-cash type: its cash left (and was budgeted) at prepayment, so
  counting the monthly appropriation again would double-count.

## 5. The summary — the cash bridge

The top of the view is a small statement (`BudgetSummary`) built entirely on
cash. Because every section already counts only what touches cash (§4), the
roll-up needs no accrual "Net income" line and no non-cash plug — it is simply:

```
  Income                       (cash-touching receipts)
− Expenses                     (accrual — incl. card purchases)
− Allocations                  (contributions out − withdrawals in)
− Cash timing                  (card/bill timing gap; 0 and hidden when none)
═ Net cash flow                (target 0)
```

Three columns, **"Allocated = will-be, Realized = now, Δ Variance = the gap"**:

- **Realized** — actual cash this month. `net_cash_flow.realized` **equals the
  Cash Flow Statement's net** for the same month/view (the anchor; enforced by a
  test). Outflow rows render as negatives.
- **Allocated** — the projection: the cash you'll end with if the plan plays out
  (budgeted income − budgeted expenses/allocations − actual timing). Uses the
  budgeted directive amounts as-is.
- **Δ Variance** — `Realized − Allocated` on the displayed (signed) values. This
  is the deviation from the plan and the primary decision signal: on **Net cash
  flow** it answers "did the month close at zero?" (target is 0, so any non-zero
  is flagged) and tells you there is cash left to allocate or a shortfall to
  cover; on each section it shows **where** the drift came from (an over-budget
  expense, under-aported allocations, or budgeted income that never became cash —
  e.g. a pension line that reads Allocated 3000 / Realized 0 / Variance −3000,
  teaching you to drop that budget). Favourable/adverse colouring is directional.

The **Planned** column was removed — the global `P` (Actual + Planned) toggle
already folds planned activity into Realized, so a separate column was noise.

The envelope tables use the same word: their last column is **Variance**
(= `allocated − consumed`, the per-account gap) — formerly labelled "Free".

"**Cash timing**" (`other_non_cash` in the payload, kept for compat) is the one
reconciling line, and it exists only because Expenses are accrual: a card
purchase drains its envelope now but the cash leaves when the bill is paid.
So it is *card purchases with no cash leg, minus card bill payments (cash leg,
non-Expense counterpart), plus any receivable/payable Δ* — the honest price of
budgeting the card. When there is no open card activity it is 0 and the row is
hidden. The cash anchor is `sum_cash_delta` — the sum of all `cash`-typed
postings, the same quantity the Cash Flow Statement reports. By construction
`Income − Expenses − Allocations − Cash timing = Net Cash Flow` ties to the
Cash Flow Statement to the cent, without a general non-cash plug.

Why the two reports differ (and should): the Budget is **accrual**; the Cash
Flow Statement is **cash-basis**. The bridge makes the difference explicit and
ties them to the cent. Example (June 2026 of a real ledger): Net income 8 209,80
− Allocations 4 149,89 − Other 3 059,91 = Net cash flow 1 000,00 = cashflow net.

The view uses the **full pane width** (`budget-content`, no 1100px report cap).

## 6. Ghost rows — unbudgeted activity

Accounts with activity but no budget directive surface as greyed "unbudgeted"
ghost rows (`is_ghost: true`, `allocated 0`, real consumed shown) with a "Set
budget" affordance; clicking promotes them to a real envelope. Rules:

- Ghosts follow the `P` toggle (in `actual`, only `*`-active accounts ghost; in
  `combined`, `!` too) and only appear when their consumed is non-zero in the
  current mode.
- **Cash accounts never ghost** (they are funding sources, not envelopes).
- A ghost that overlaps a budgeted account, or a descendant ghost under another
  ghost, is folded into its ancestor's rolled-up row (`dedupe_ghost_subtrees`,
  `overlaps_budgeted`) so overlapping ghosts never double-count.
- Ghosts feed the closure via an **effective allocation**: a budgeted account
  contributes its directive; a ghost contributes its consumed amount. So the
  pool reflects reality before you budget (this relaxes the original "closure is
  pure directive arithmetic" invariant — it is now reality-inclusive).

### Categories — headers, folding, shares

Every **second-level account heads its envelopes** (`Expenses:Wants`,
`Liabilities:Loans`), with its own allocated / realized / variance, and they
drop it from their names: `Entertainment:Leisure` under `Wants`, `KA` under
`Loans`. One rule for every depth of account plan — a header is the category,
a row what is inside it. An account that is its own and only envelope
(`Income:Interest`) gets no separate header — it would repeat it — so its row
is drawn *as* one, bar and editable budget included: no name on the page
stands without a header. Under a
header the default order is by name (ghosts last), which keeps a sub-category
together; a column sort sorts the rows and the categories alike.

A click on a header **folds** its envelopes into it; folded, the header shows
their count and their bar. The choice is store state (`budgetGroupsCollapsed`
+ per-category overrides), so it survives leaving the page, and Cmd+K has
"Budget: Collapse All Categories" / "Expand All Categories".

The quiet **%** in the last column is the Allocated figure's share of **everything that
comes in during the month**, read the way the flow chart reads a period (§9):
the income, plus whatever comes back out of an envelope (a negative
allocation — a planned withdrawal, a loan to be drawn), plus cash if more goes
out than that. It is read from the plan — an envelope's budget, or what an
unbudgeted one consumed (the same effective allocation as the closure) — so in
a month that closes at zero, expenses and allocations add up to 100%.

Presentation only — `utils/budgetGroups.ts` (`groupEnvelopes`,
`envelopeLabel`, `effectiveAllocation`, `monthInflow`), no change to the
payload.

## 7. Writing directives — CRUD

Mutations reuse the `custom`-directive file pattern from
the `custom` directive pattern in `accounts.py` (find → `save_entry_slice`; create →
append; clear → empty slice), then `ledger.load_file()` so `ledger.budgets`
re-parses. See [`../backend/modules.md`](../backend/modules.md).

- **`PUT /api/budget`** `{month, account, amount}` — set / edit / clear one
  envelope. `amount` null/empty/`"0"` clears. **NaN and negative are rejected
  (400).** Amount quantized to 2 decimals.
  - **Duplicate handling**: if the file has multiple directives for
    `(account, month)` (a copy or hand-edit artifact), the write operates on
    **all** of them — rewrites the lowest-lineno one and deletes the rest,
    converging back to a single directive. Edits go bottom-up (highest lineno
    first) so `save_entry_slice`'s line lookup isn't shifted by an earlier
    deletion. (Regression: Fava reads the *last* duplicate, so editing only the
    first used to silently no-op.)
- **`POST /api/budget/copy`** `{from_month, to_month}` — copies every source
  directive into the target, **overwriting**: the target month's existing
  directives are deleted first (bottom-up), so the target ends as an exact mirror
  of the source. Non-budgetable-type directives (e.g. legacy credit-card) are
  dropped, not carried forward.

## 8. View interaction

- `BudgetView` owns `month` state (view-scoped `useState`, not the global store).
  TanStack Query key `['budget', month, viewMode]`; mutations invalidate it.
- The view is **not** coupled to the global FilterBar — it has its own month
  stepper (`App.tsx` excludes `budget` from `FilterBar`).
- Inline editing (`BudgetEnvelopeRow`): click the allocated cell → number input;
  Enter/blur commits, Escape cancels. `startEdit` is guarded so a click inside
  the open input doesn't reset the draft.
- **An unbudgeted envelope seeds its draft from `realized`.** The number you
  want is almost always what you already spent, and it is displayed in the very
  next column — retyping it is busywork. Seeds from the raw `realized` so the
  value always matches what that column shows (it does not add `pending`).
  Already-budgeted envelopes keep seeding from their own `allocated`: editing
  one must not silently retarget it to this month's spend. The input is
  pre-selected, so either seed is one keystroke from being replaced.
- **Cmd+K** (AGENTS.md hard rule — every action present): "Go to Budget",
  "Budget: Add Envelope", "Budget: Next/Previous Month", "Budget: Copy From Last
  Month". These use a store signal (`budgetNavRequestId` / `budgetNavConsumedId`
  in `appStore`); the consumed-id lives in the store so a fresh signal fires
  exactly once even when the command opens the tab on a fresh mount, and a stale
  signal never replays on tab switch.

## 9. Reports → Charts — the budget month by month

The Budget page shows **one month**; the budget block that opens the `Charts`
tab of Reports shows a **period**, month by month. It adds no budget logic:
`GET /api/budget/series` builds every month with the same function the page
uses (`_build_budget_month`) and only lines the months up, so a column of the
report *is* the Budget page for that month (asserted by a test).

It took the place of the accrual *Income vs Expenses* chart there: this one is
**cash basis** (§4) and also shows where the rest of the income went. The
accrual view stays in the Income Statement tab and on the dashboard.

### Budget → planned → actual: one figure, three layers

A month is drafted three times: the **budget** first, **planned** transactions
(scheduled or forecast) as they are created, **actual** ones as they are
confirmed. Each replaces part of the one before it, and nothing obliges anyone
to create the planned transactions — so a budgeted envelope with nothing
scheduled would leave a hole in the future. The report closes it:

- **A month still open** (the month holding today, or later) counts, per
  envelope, the **larger of the budget and what is posted**. The difference is
  the `unposted` measure — budget nothing has been posted against yet
  (`budgets.unposted_budget`). A negative envelope works mirrored.
- **A month that has closed** counts only what was posted. Unspent budget was
  simply not spent; `unposted` is zero.

So a future month the budget closes at zero closes at zero here too, whether
or not its transactions were scheduled.

| Layer | Drawn as |
|---|---|
| Actual | Solid |
| Planned | Lighter, dashed (the app-wide planned style) |
| Budgeted, not posted | A dotted outline; in the grid, a dotted edge, pale when the cell is mostly that |

The **basis** switch picks how much counts (`BudgetBasis`, store state):

| Basis | Figure |
|---|---|
| Posted | `value` — only what has a transaction. |
| **Forecast** (default) | `value + unposted`. |
| Budget | `allocated` — the plan alone, in one solid layer. |

Where transactions are shown, an **expense** envelope past its budget gets a
red corner in the grid (`overBudget`) — that is how a closed month is compared
with its plan.

### Payload

`months`, `totals` (per month: `income` / `expenses` / `allocations`, each
`{value, planned, unposted, allocated}`, plus `cash_timing` and
`net_cash_flow`) and `sections`, whose envelopes are grouped under their
**parent account — the first two components** (`Expenses:House:Rent` →
`Expenses:House`) with the envelopes as `children`. `value` is what counted in
the requested view (confirmed, plus planned in combined); `planned` is the
planned share of it. Grouping is `budgets.group_envelope_series` — pure,
`Decimal` until the boundary. `budget_applies` is false when no budget can be
shown at all (see filters).

### What it draws (`components/reports/BudgetReport.tsx`)

| Block | What it answers |
|---|---|
| Summary | Income, and Expenses / Allocations as a share of it; how many months closed at zero (on the Budget basis: what the plan leaves unallocated). |
| Where the income went | One column per month: Expenses + Allocations stacked in their layers, the income as a **tick** across the column. A column that reaches its tick spent the whole income; an allocation below zero is money taken back out. |
| Flow over the period | A Sankey: sources → Available → Expenses / Allocations → their groups → as deep as the reader opens it. |
| Envelopes by month | A grid, parents in rows and months in columns, tinted by size (one scale per section, square-root, so one huge figure does not blank the rest). A parent opens into the accounts beneath it, level by level; a figure drills into its transactions. |

The six column layers are always mounted, in stacking order: Recharts stacks
in mount order, so a layer mounted later would land above the allocations.

**The Sankey has no negative flows, and needs none.** Money that came back
out of an envelope is a **source** on the left, beside the income (`From
Loans`), drawn dashed. What counts as coming back out depends on the section,
and is always read envelope by envelope — never netted across a group:

- **Allocations, month by month.** A negative month is a withdrawal or a loan
  drawn: a funding event of its own, whatever was paid in other months. A loan
  of 25,000 drawn in July and repaid from August is `From Loans 25,000` on the
  left **and** its repayments under `Loans` on the right. (Netting the group
  over the year turned the whole of `Loans` into one source and hid every
  payment — the 2026-12-27 fix.)
- **Expenses, over the period.** A negative month is a refund, which undoes a
  purchase: it nets against the envelope's other months, and only an envelope
  negative over the whole period becomes a source.

So `Allocations` in the Sankey is what went **in**, gross, and is larger than
the net figure in the summary by exactly the `From …` sources; the block says
so under the chart when there are any. Whatever the two sides still differ by
is cash: `From cash` if more went out than came in, `Kept in cash` if less.
Past ten groups a section folds its smallest into `Other`.

In code these are two steps in `utils/budgetSeries.ts`: `classifyFlows` tells
apart, for every account, what went **into** it and what came back **out**
(the rule per section is the `FLOW_RULE` table — `net` for income, `period`
for expenses, `monthly` for allocations), and `drawBudgetSankey` only walks
that result into nodes and links. The drawing knows no rule; a new reading of
negatives is a change to the table.

**The flow and the grid open together, to any depth.** The payload lists a
group's envelopes flat; `budgetTree` folds them into one node per account
component (`Expenses:Needs` → `House` → `Rent`; an account budgeted itself
*and* above budgeted accounts gets a `(direct)` row). What is open is one
answer for both (`hooks/useBudgetOpen.ts`): a click on an account in the
Sankey (marked `+` / `–`) or on a row's chevron opens or closes it in both.
An income source opens to the left. Before any click, `defaultOpenAccounts`
opens the groups of a section that is a coarse split — at most six groups, as
in `Expenses:Needs` / `Expenses:Wants` — and leaves an already detailed
section closed. A `From …` source opens on its own (key `from:<account>`), to
the left, into the accounts the money came out of. An income source holding a
net-negative account stays closed: income is read net, and that could not be
drawn as flows that add up.

**Reading the Sankey.** Pointing at a node or a flow lights its money's path —
back to `Available`, and on into everything it opens into (`sankeyPath`) — and
dims the rest; the tooltip gives the amount, its share of everything that came
in and of its parent, and its planned / not-posted parts. A click on an
account with nothing beneath it opens its transactions for the period. A node
that is mostly budget with nothing posted is hollow and dotted, one mostly
planned lighter and dashed, and their flows paler — the same styles as the
columns and the grid. When the columns are too close for a label beside its
bar, the label of a node that passes money on sits above it.

**Amounts or % of spending.** One switch re-reads the grid and the Sankey as
shares. A month's shares are measured against **expenses + allocations** on the
chosen basis — everything that left the pool. In a month that closed at zero
that is the income; unlike the income it still means something under a filter.
The Sankey measures against everything that came in.

### Filters — unlike the Budget page, this is a report and follows them

| Filter | Effect |
|---|---|
| Period | Picks the months. No period = the whole ledger, capped at the most recent 120 months (`capped`). |
| `P` (Actual / Actual + Planned) | As everywhere: combined folds planned in, and marks it by *style*, never as a series of its own. With planned off, the budget it had covered becomes unposted again. |
| Account | Narrows the **transactions** that count, as in every other report, and keeps the budget of the envelopes at or under that account (`budgets.budget_in_scope`). |
| Tag / Payee | Narrow the transactions; a budget belongs to an account only, so none applies — `budget_applies` is false, the basis switch hides and only what is posted shows. |
| Conversion lens | Ignored — the budget is operating-currency only (§2). |

Under any of account / tag / payee, income no longer equals expenses +
allocations; the payload says `filtered` and the block shows a note and hides
the "months closed" figure. The Budget page itself still ignores the FilterBar
(§8).

**State and Cmd+K.** The basis, the amounts/% switch and the expanded rows are
store state (`budgetReportBasis`, `budgetReportShare`, `budgetReportExpandMode`
— `auto` / `all` / `none` — + per-account overrides in `appStore`), so they
survive leaving the tab and the palette can drive them: "View Budget Charts
(Month by Month)", "Budget Charts: Show Posted / Forecast / Budget", "Show %
of Spending" / "Show Amounts", "Expand / Collapse All Sub-accounts" (flow and
grid), "Reset Open Accounts (Flow and Grid)".

## 10. Code map

| File | Role |
|---|---|
| `backend/budgets.py` | Pure aggregation: `list_budget_directives`, `budgeted_accounts`, `sum_account_postings` (flag split, descendant roll-up, optional cash-leg filter), `sum_cash_delta`, `accounts_with_activity`, `overlaps_budgeted`, `dedupe_ghost_subtrees`, `section_for_account`/`budgetable_section`, `detect_overlap_warnings`. No `FavaLedger` access. |
| `backend/account_types.py` | `BUDGETABLE_ALLOCATION_TYPES`, `is_budgetable_allocation` (descendant-aware). |
| `backend/routers/budget.py` | `GET`/`PUT`/`POST copy`. Builds the response: sections, effective-allocation pool, the cash bridge, ghost union, `ghost_count`, warnings. `GET /api/budget/series` lines the months up for the report and computes the unposted budget of open months (§9). |
| `frontend/src/components/BudgetView.tsx` | Page: month stepper, summary, sections; owns month state + Cmd+K signal consumption. |
| `frontend/src/components/budget/BudgetSummary.tsx` | The indirect-method bridge table. |
| `frontend/src/components/budget/*` | `BudgetSection` (sort, categories that fold, shares), `BudgetEnvelopeRow` (inline edit + ghost rendering), `EnvelopeBar`, `AddEnvelopeRow`. |
| `frontend/src/utils/budgetGroups.ts` | Pure: the categories of a Budget-page section and the names under them, and what a share on the page is of (§6). |
| `frontend/src/components/reports/Budget{Report,Sankey,Grid}.tsx` | The budget block of Reports → Charts (§9). |
| `frontend/src/utils/budgetSeries.ts` | Pure shaping for the report: the three bases and their layers, period totals, shares, chart rows, the account tree, the Sankey and its lit path, cell formats. |
| `frontend/src/hooks/useBudgetOpen.ts` | Which accounts are open — shared by the Sankey and the grid. |

## 11. Invariants

1. The 3-statement engine is byte-identical if the budget feature is deleted.
2. `custom "budget"` is verbatim Fava syntax — no `ledgr-budget` namespace.
3. One directive per `(account, month)`; the write path dedupes to one.
4. `allocated` is always Fava's `calculate()`.
5. `free`/columns honor the `P` toggle (`view_mode`).
6. The closure is reality-inclusive: budgeted accounts contribute their
   directive, ghosts contribute their consumed (effective allocation).
7. Consumed is accrual and instrument-independent — **except** allocation
   envelopes, which count only cash-leg transfers in (§4).
8. Each month is independent — no rollover.
9. Income-based pool — no cash-on-hand / credit-card-float logic.
10. **`net_cash_flow.realized` (combined) equals the Cash Flow Statement's net**
    for the same month — the load-bearing tie, asserted by a test.
11. Every budget action is in Cmd+K. See
    [`../frontend/command-palette.md`](../frontend/command-palette.md).

## 12. Tests

`backend/tests/test_budgets.py` + `tests/fixtures/budget.beancount` cover: the
three buckets and flag split, descendant roll-up, `S`-entry exclusion, income
sign, view-mode folding, allocation cash-leg (interest excluded / contribution
counted / debt paydown counted), ghost discovery + closure + overlap dedupe,
descendant-aware loan allocation, duplicate-directive dedupe on edit/clear,
copy-overwrite (incl. duplicate cleanup and excluded-type skipping), the cash
bridge components, and the **tie-to-cashflow** guarantee. Acceptance: `pytest`
green; deleting the feature leaves the 3-statement files byte-identical.

## 13. Deferred (vNext)

Multi-month forecast · cash-on-hand pool (YNAB model, reintroduces credit-card
float) · rollover envelopes · non-monthly periods (weekly/quarterly/yearly —
Fava parses them; Ledgr assumes monthly).
