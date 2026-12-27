"""
Budget aggregation — three-bucket math over Fava's budget directives.

Beancount has no budget concept, but **Fava does**: ``custom "budget"``
directives are parsed by ``fava.core.budgets.BudgetModule`` into
``ledger.budgets``.  This module never reparses those directives or recomputes
an allocated amount — that is always taken from ``ledger.budgets.calculate()``.

What lives here is the part Fava does *not* do: splitting real postings into
the **realized** (``*``) and **pending** (``!``) buckets per envelope, grouping
budgeted accounts into Income / Expenses / Allocation sections, and the
zero-based-budgeting closure.

See ``docs/features/budgets.md`` for the full design.

This module must NOT:
- Instantiate ``FavaLedger`` or call ``loader.load_file()``
- Reparse budget directives (that is Fava's job — ``ledger.budgets``)
- Use ``float`` for money internally (only at the serialization boundary)
"""

from __future__ import annotations

import datetime
from decimal import Decimal
from typing import Any

from beancount.core import data

from account_types import (
    consumes_budget_cash,
    is_budgetable_allocation,
    is_cash_account,
)

# Roots that map to each Budget section.  Income and Expenses are P&L roots;
# Assets/Liabilities envelopes are *allocation* lines (savings contributions,
# debt paydown).  Equity is rejected at write time and never reaches here.
INCOME_ROOT = "Income"
EXPENSE_ROOT = "Expenses"
ALLOCATION_ROOTS = frozenset({"Assets", "Liabilities"})


def list_budget_directives(
    entries: list,
    month_start: datetime.date,
    month_end: datetime.date,
) -> list[data.Custom]:
    """Custom 'budget' directives dated within ``[month_start, month_end)``."""
    return [
        e
        for e in entries
        if isinstance(e, data.Custom)
        and e.type == "budget"
        and month_start <= e.date < month_end
    ]


def budgeted_accounts(directives: list[data.Custom]) -> list[str]:
    """Distinct budgeted accounts from a list of budget directives, in
    first-seen order.

    A directive's account is its first value (``e.values[0].value``).  Malformed
    directives (no values) are skipped — Fava surfaces them as parse errors.
    """
    seen: set[str] = set()
    accounts: list[str] = []
    for e in directives:
        if not e.values:
            continue
        account = str(e.values[0].value)
        if account not in seen:
            seen.add(account)
            accounts.append(account)
    return accounts


def sum_account_postings(
    entries: list,
    account: str,
    oc: str,
    *,
    require_cash_counterpart: bool = False,
    type_map: dict[str, str] | None = None,
) -> tuple[Decimal, Decimal]:
    """Return ``(realized, pending)`` — operating-currency postings to
    ``account`` and its descendants, split by transaction flag.

    ``*`` transactions accrue to ``realized``; ``!`` transactions to
    ``pending``.  Synthetic ``clamp_opt`` entries (flag ``S``) and any other
    flags are skipped.

    Income-account sign normalization is applied by the caller, not here — the
    raw posting numbers are returned (credits to ``Income:*`` are negative).

    ``require_cash_counterpart``: count a matching posting only when its
    transaction actually moves budgetable cash — a ``cash`` leg, or a
    deferred-cash leg (``credit-card`` / ``payable``) whose cash follows later.
    See ``consumes_budget_cash``.

    This mirrors the Cash Flow Statement: a contribution
    (``Assets:Cash → Assets:Investments``) counts, but interest/dividends
    (``Income:Interest → Assets:Investments``, no cash leg) do not. Applied to
    **every** section, it also keeps accounting-only expenses out of the
    Budget — appropriating a prepaid expense, depreciation, an asset write-off,
    an unrealised loss. Those reduce profit without consuming cash, so an
    envelope for them would ask for money that never moves and the ZBB could
    never close. Requires ``type_map`` to resolve ``ledgr-type``.
    """
    realized = Decimal(0)
    pending = Decimal(0)
    prefix = account + ":"
    tmap = type_map or {}
    for e in entries:
        if not isinstance(e, data.Transaction) or e.flag not in ("*", "!"):
            continue
        if require_cash_counterpart:
            # The transaction must move cash — either actual cash, or a
            # deferred-cash instrument (card / payable) whose cash follows
            # later. Either leg qualifies: the budgeted posting itself (e.g.
            # budgeting a cash account) or any other leg.
            if not consumes_budget_cash(e.postings, tmap):
                continue
        for p in e.postings:
            if p.units is None or p.units.currency != oc:
                continue
            if p.account == account or p.account.startswith(prefix):
                if e.flag == "*":
                    realized += p.units.number
                else:
                    pending += p.units.number
    return realized, pending


def section_for_account(account: str) -> str | None:
    """Map an account to its Budget section key.

    ``Income`` → ``"income"``; ``Expenses`` → ``"expenses"``;
    ``Assets``/``Liabilities`` → ``"allocations"``.  Returns ``None`` for any
    other root (e.g. ``Equity``) — such accounts are rejected at write time and
    should never appear here.
    """
    root = account.split(":")[0]
    if root == INCOME_ROOT:
        return "income"
    if root == EXPENSE_ROOT:
        return "expenses"
    if root in ALLOCATION_ROOTS:
        return "allocations"
    return None


def budgetable_section(account: str, type_map: dict[str, str]) -> str | None:
    """Like :func:`section_for_account`, but applies the allocation-type rule.

    An ``Assets``/``Liabilities`` account is only a valid allocation envelope
    when its ledgr-type is ``investment`` or ``loan`` (see
    ``is_budgetable_allocation``).  Cash / receivable / prepaid / credit-card /
    payable accounts are financial movements, not budget envelopes, so they map
    to ``None`` and never appear on the Budget.
    """
    section = section_for_account(account)
    if section == "allocations" and not is_budgetable_allocation(account, type_map):
        return None
    return section


def accounts_with_activity(
    entries: list,
    oc: str,
    view_mode: str,
    type_map: dict[str, str] | None = None,
) -> set[str]:
    """Return budgetable accounts with non-zero OC activity in ``entries``.

    Used to surface "ghost" rows — accounts the user has spent/planned on but
    not budgeted.  Honors ``view_mode``: in ``actual`` only ``*`` postings
    count; in ``combined``/``planned`` both ``*`` and ``!`` count (planned is
    treated as done, matching the bar).  Synthetic ``S`` entries are skipped.

    Only accounts that map to a Budget section are returned (see
    :func:`budgetable_section`): Income/Expenses, plus ``investment``/``loan``
    allocation accounts.  Cash, receivable, prepaid, credit-card and payable
    accounts are financial movements, not budget envelopes, and are excluded —
    they never appear as ghosts.
    """
    flags = ("*",) if view_mode == "actual" else ("*", "!")
    tmap = type_map or {}
    active: set[str] = set()
    for e in entries:
        if not isinstance(e, data.Transaction) or e.flag not in flags:
            continue
        # Same cash rule as the envelope sums: an accounting-only transaction
        # must not surface as a ghost either, or the user would be prompted to
        # budget something that never consumes cash.
        if not consumes_budget_cash(e.postings, tmap):
            continue
        for p in e.postings:
            if p.units is None or p.units.currency != oc:
                continue
            if budgetable_section(p.account, tmap) is None:
                continue
            active.add(p.account)
    return active


def sum_cash_delta(
    entries: list,
    oc: str,
    view_mode: str,
    type_map: dict[str, str],
) -> Decimal:
    """Net change across all ``cash``-typed accounts over ``entries``.

    This is the same quantity the Cash Flow Statement reports as its net — the
    sum of every operating-currency posting to a cash account.  It is the anchor
    the Budget's indirect-method bridge reconciles to (Net Income minus non-cash
    movements equals this).  Honors ``view_mode`` (planned folds into the total
    in combined) and skips synthetic flag-``S`` entries.
    """
    flags = ("*",) if view_mode == "actual" else ("*", "!")
    total = Decimal(0)
    for e in entries:
        if not isinstance(e, data.Transaction) or e.flag not in flags:
            continue
        for p in e.postings:
            if p.units is None or p.units.currency != oc:
                continue
            if is_cash_account(p.account, type_map):
                total += p.units.number
    return total


def overlaps_budgeted(account: str, budgeted: set[str]) -> bool:
    """True if ``account`` is an ancestor OR descendant of a budgeted account.

    A ghost that overlaps a budgeted account (in either direction) would
    double-count in the shared subtree — ``sum_account_postings`` rolls
    descendants into ancestors.  Such a ghost is not surfaced; the budgeted
    envelope already represents that spend.
    """
    for b in budgeted:
        if account == b:
            return True
        if account.startswith(b + ":") or b.startswith(account + ":"):
            return True
    return False


def dedupe_ghost_subtrees(candidates: list[str]) -> list[str]:
    """Drop any ghost that is a strict descendant of another candidate ghost.

    ``sum_account_postings`` rolls a ghost's whole subtree into its ``realized``
    /``pending``.  So if both a parent (with its own direct posting) and one of
    its posted children appear as ghosts, the child's spend is counted twice —
    once standalone and once inside the parent's rolled-up sum.

    We keep the **ancestor** and drop descendants: the ancestor's rolled-up sum
    already represents the full subtree (including the child *and* any direct
    postings on the parent), so every unit of spend is counted exactly once and
    nothing is lost.  The descendant is simply folded into its parent's row.
    """
    candidate_set = set(candidates)
    return [
        a
        for a in candidates
        if not any(b != a and a.startswith(b + ":") for b in candidate_set)
    ]


def detect_overlap_warnings(accounts: list[str]) -> list[str]:
    """Return warnings for budgeted accounts that are ancestors/descendants of
    one another.

    Ledgr v1 does not deduplicate overlapping envelopes (a parent and one of
    its descendants both budgeted) — ``realized``/``pending`` double-counts in
    the overlap.  Instead of silently merging, surface a warning so the user
    can decide.  See PLAN §1 "what NOT to build".
    """
    warnings: list[str] = []
    for a in accounts:
        for b in accounts:
            if a is b:
                continue
            if b.startswith(a + ":"):
                warnings.append(
                    f"Envelope '{b}' is a descendant of '{a}'; "
                    f"realized and pending amounts double-count in the overlap."
                )
    return warnings


# ------------------------------------------------------------------
# Month-by-month series (Reports → Charts)
# ------------------------------------------------------------------

#: What each envelope carries per month in the series.
#: ``value`` is what counted in the requested view (confirmed, plus planned in
#: the combined view); ``planned`` is the planned share of it; ``allocated`` is
#: Fava's directive amount.
SERIES_MEASURES = ("value", "planned", "unposted", "allocated")


def unposted_budget(
    allocated: Decimal, posted: Decimal, *, month_open: bool
) -> Decimal:
    """Budget that has no transaction behind it yet.

    The budget is the first draft of a month, planned transactions the second,
    confirmed ones the last: ``budget → planned → actual``.  While a month is
    still open, whatever part of an envelope nothing has been posted against is
    still expected to happen, so the month's forecast is the larger of the
    budget and what is posted.  This is that difference.

    Once the month has closed an unspent budget was simply not spent: zero.
    A negative envelope (a planned withdrawal) works the same way, mirrored.
    """
    if not month_open or allocated == 0:
        return Decimal(0)
    gap = allocated - posted
    if allocated > 0:
        return max(gap, Decimal(0))
    return min(gap, Decimal(0))


def budget_in_scope(account: str, filters: dict[str, Any]) -> bool:
    """Whether an envelope's budget survives the report's filters.

    A budget belongs to an account and nothing else, so a tag or payee filter
    leaves no budget to speak of, and an account filter keeps the envelopes at
    or under the filtered account.
    """
    if filters.get("tags") or filters.get("payee"):
        return False
    scope = filters.get("account")
    if not scope:
        return True
    scopes = [scope] if isinstance(scope, str) else list(scope)
    return any(account == s or account.startswith(s + ":") for s in scopes)


def envelope_group(account: str) -> str:
    """The parent an envelope is reported under: its first two components.

    ``Expenses:House:Rent`` → ``Expenses:House``.  An envelope that is already
    that shallow is its own group.
    """
    return ":".join(account.split(":")[:2])


def group_envelope_series(
    month_rows: list[list[dict]],
) -> dict[str, list[dict]]:
    """Fold per-month envelope rows into per-group series, by section.

    ``month_rows[i]`` holds month *i*'s envelopes, each a dict with ``section``,
    ``account`` and one Decimal per ``SERIES_MEASURES``.  An envelope missing
    from a month is zero there (these are flows, nothing carries over).

    Returns ``{section: [group, …]}`` where a group has ``account``, ``label``,
    one list per measure (index-aligned with the months) and ``children`` — the
    envelopes beneath it, same shape.  A group that *is* its only envelope has
    no children.  Groups and children are ordered by descending size.

    Everything stays ``Decimal``; the router rounds once at the boundary.
    """
    n = len(month_rows)
    by_section: dict[str, dict[str, dict[str, list[Decimal]]]] = {}
    for i, rows in enumerate(month_rows):
        for row in rows:
            series = by_section.setdefault(row["section"], {}).setdefault(
                row["account"], {m: [Decimal(0)] * n for m in SERIES_MEASURES}
            )
            for m in SERIES_MEASURES:
                series[m][i] += row[m]

    def size(item: dict) -> Decimal:
        return abs(sum(item["value"], Decimal(0)))

    out: dict[str, list[dict]] = {}
    for section, accounts in by_section.items():
        members: dict[str, dict[str, dict[str, list[Decimal]]]] = {}
        for account, series in accounts.items():
            members.setdefault(envelope_group(account), {})[account] = series

        groups = []
        for group, envelopes in members.items():
            totals = {
                m: [
                    sum((series[m][i] for series in envelopes.values()), Decimal(0))
                    for i in range(n)
                ]
                for m in SERIES_MEASURES
            }
            children = []
            if set(envelopes) != {group}:
                children = [
                    {
                        "account": account,
                        # Relative to the group; the group's own envelope keeps
                        # its leaf name.
                        "label": account[len(group) + 1:] or account.split(":")[-1],
                        **series,
                    }
                    for account, series in envelopes.items()
                ]
                children.sort(key=lambda c: (-size(c), c["account"]))
            groups.append(
                {
                    "account": group,
                    "label": group.split(":", 1)[-1],
                    **totals,
                    "children": children,
                }
            )
        groups.sort(key=lambda g: (-size(g), g["account"]))
        out[section] = groups
    return out
