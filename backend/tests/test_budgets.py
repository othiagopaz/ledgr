"""Tests for the Budget feature — pure aggregation (``budgets.py``) and the
router (``routers/budget.py``).

All tests use real FavaLedger instances pointed at ``fixtures/budget.beancount``
— never mocks.  See AGENTS.md §10.
"""

from __future__ import annotations

import datetime
import shutil
from decimal import Decimal
from pathlib import Path

import pytest
from beancount.core import data
from fastapi.testclient import TestClient
from fava.core import FavaLedger

import ledger as ledger_mod
from account_types import build_account_type_map, is_budgetable_allocation
from budgets import (
    accounts_with_activity,
    budget_in_scope,
    envelope_group,
    group_envelope_series,
    unposted_budget,
    budgeted_accounts,
    dedupe_ghost_subtrees,
    detect_overlap_warnings,
    list_budget_directives,
    overlaps_budgeted,
    section_for_account,
    sum_account_postings,
    sum_cash_delta,
)
from cashflow import compute_cashflow
from ledger import get_filtered_entries

FIXTURES_DIR = Path(__file__).parent / "fixtures"

JAN_START = datetime.date(2024, 1, 1)
JAN_END = datetime.date(2024, 2, 1)
FEB_START = datetime.date(2024, 2, 1)
FEB_END = datetime.date(2024, 3, 1)


# ==================================================================
# Pure functions (budgets.py)
# ==================================================================


class TestListBudgetDirectives:
    def test_filters_by_month(self, budget_ledger: FavaLedger) -> None:
        jan = list_budget_directives(budget_ledger.all_entries, JAN_START, JAN_END)
        # 5 directives in January, the February Rent directive excluded.
        assert len(jan) == 5
        assert all(JAN_START <= d.date < JAN_END for d in jan)

        feb = list_budget_directives(budget_ledger.all_entries, FEB_START, FEB_END)
        assert len(feb) == 1
        assert str(feb[0].values[0].value) == "Expenses:Rent"

    def test_empty_month_returns_nothing(self, budget_ledger: FavaLedger) -> None:
        mar = list_budget_directives(
            budget_ledger.all_entries,
            datetime.date(2024, 3, 1),
            datetime.date(2024, 4, 1),
        )
        assert mar == []


class TestSumAccountPostings:
    def _jan_entries(self, ledger: FavaLedger) -> list:
        return get_filtered_entries(
            ledger, "combined", from_date=JAN_START, to_date=JAN_END
        )

    def test_splits_by_flag(self, budget_ledger: FavaLedger) -> None:
        entries = self._jan_entries(budget_ledger)
        realized, pending = sum_account_postings(
            entries, "Expenses:Food:Restaurant", "BRL"
        )
        # 200 confirmed (*), 100 pending (!)
        assert realized == Decimal("200.00")
        assert pending == Decimal("100.00")

    def test_includes_descendants(self, budget_ledger: FavaLedger) -> None:
        entries = self._jan_entries(budget_ledger)
        # Expenses:Food has a direct 150 grocery posting + 200/100 under
        # its Restaurant descendant.
        realized, pending = sum_account_postings(entries, "Expenses:Food", "BRL")
        assert realized == Decimal("350.00")  # 150 + 200
        assert pending == Decimal("100.00")

    def test_skips_synthetic_s_entries(self, budget_ledger: FavaLedger) -> None:
        # clamp_opt injects flag-'S' opening-balance transactions when a window
        # is clamped to start mid-period.  They must never be counted.
        entries = get_filtered_entries(
            budget_ledger,
            "combined",
            from_date=datetime.date(2024, 1, 20),
            to_date=JAN_END,
        )
        assert any(
            getattr(e, "flag", None) == "S" for e in entries
        ), "clamp should produce at least one synthetic S entry here"

        # Append a synthetic S transaction posting directly to a budgeted
        # account to prove the flag filter excludes it explicitly.
        from beancount.core import amount as bc_amount

        s_txn: data.Transaction = data.Transaction(
            meta={},
            date=datetime.date(2024, 1, 20),
            flag="S",
            payee=None,
            narration="synthetic",
            tags=frozenset(),
            links=frozenset(),
            postings=[
                data.Posting(
                    account="Expenses:Rent",
                    units=bc_amount.Amount(Decimal("9999.00"), "BRL"),
                    cost=None,
                    price=None,
                    flag=None,
                    meta=None,
                )
            ],
        )
        realized, pending = sum_account_postings(
            [*entries, s_txn], "Expenses:Rent", "BRL"
        )
        # Only the real 3000 rent (dated 2024-01-25, inside the window) — the
        # 9999 'S' posting is excluded.
        assert realized == Decimal("3000.00")
        assert pending == Decimal("0.00")

    def test_non_oc_postings_ignored(self, budget_ledger: FavaLedger) -> None:
        entries = self._jan_entries(budget_ledger)
        realized, _ = sum_account_postings(entries, "Income:Salary", "USD")
        assert realized == Decimal(0)

    def test_cash_counterpart_excludes_interest(
        self, budget_ledger: FavaLedger
    ) -> None:
        # August: investment gets a 1000 cash contribution + 150 interest
        # (Income leg, no cash). With require_cash_counterpart only the 1000
        # contribution counts.
        type_map = build_account_type_map(budget_ledger.all_entries)
        entries = get_filtered_entries(
            budget_ledger,
            "combined",
            from_date=datetime.date(2024, 8, 1),
            to_date=datetime.date(2024, 9, 1),
        )
        realized, _ = sum_account_postings(
            entries,
            "Assets:Investments:Stocks",
            "BRL",
            require_cash_counterpart=True,
            type_map=type_map,
        )
        assert realized == Decimal("1000.00")
        # Without the filter, both legs count (1000 + 150).
        raw_realized, _ = sum_account_postings(
            entries, "Assets:Investments:Stocks", "BRL"
        )
        assert raw_realized == Decimal("1150.00")


class TestSectionForAccount:
    def test_roots_map_to_sections(self) -> None:
        assert section_for_account("Income:Salary") == "income"
        assert section_for_account("Expenses:Rent") == "expenses"
        assert section_for_account("Assets:Investments:Stocks") == "allocations"
        assert section_for_account("Liabilities:CreditCard") == "allocations"
        assert section_for_account("Equity:OpeningBalances") is None


class TestBudgetedAccounts:
    def test_distinct_first_seen_order(self, budget_ledger: FavaLedger) -> None:
        jan = list_budget_directives(budget_ledger.all_entries, JAN_START, JAN_END)
        accounts = budgeted_accounts(jan)
        assert accounts == [
            "Income:Salary",
            "Expenses:Food:Restaurant",
            "Expenses:Rent",
            "Assets:Investments:Stocks",
            "Liabilities:Loan",
        ]


class TestActivityHelpers:
    def test_accounts_with_activity_excludes_cash(
        self, budget_ledger: FavaLedger
    ) -> None:
        type_map = build_account_type_map(budget_ledger.all_entries)
        entries = get_filtered_entries(
            budget_ledger,
            "combined",
            from_date=datetime.date(2024, 8, 1),
            to_date=datetime.date(2024, 9, 1),
        )
        active = accounts_with_activity(entries, "BRL", "combined", type_map)
        # Card purchase → deferred cash, so it is budgetable and ghosts.
        assert "Expenses:Subscriptions" in active
        # Reinvested interest (Income:Interest → Assets:Investments, no cash
        # leg) must NOT ghost: `sum_account_postings` already refuses to count
        # it, so offering it as an envelope would promise income that never
        # reaches the bank. The ghost list now applies the same cash rule.
        assert "Income:Interest" not in active
        # Cash funding account excluded.
        assert "Assets:Bank:Checking" not in active

    def test_accounts_with_activity_actual_excludes_pending(
        self, budget_ledger: FavaLedger
    ) -> None:
        type_map = build_account_type_map(budget_ledger.all_entries)
        entries = get_filtered_entries(
            budget_ledger,
            "actual",
            from_date=datetime.date(2024, 8, 1),
            to_date=datetime.date(2024, 9, 1),
        )
        active = accounts_with_activity(entries, "BRL", "actual", type_map)
        # Subscriptions has a confirmed charge, so still present in actual.
        assert "Expenses:Subscriptions" in active

    def test_overlaps_budgeted_both_directions(self) -> None:
        budgeted = {"Expenses:Food:Restaurant"}
        # ancestor of a budgeted account
        assert overlaps_budgeted("Expenses:Food", budgeted) is True
        # descendant of a budgeted account
        assert overlaps_budgeted(
            "Expenses:Food:Restaurant:Lunch", {"Expenses:Food:Restaurant"}
        ) is True
        # exact match
        assert overlaps_budgeted("Expenses:Food:Restaurant", budgeted) is True
        # unrelated
        assert overlaps_budgeted("Expenses:Rent", budgeted) is False

    def test_dedupe_ghost_subtrees_keeps_ancestor(self) -> None:
        # Parent + child both candidates → keep only the ancestor (its rolled-up
        # sum already represents the whole subtree; child would double-count).
        kept = dedupe_ghost_subtrees(
            ["Expenses:Food", "Expenses:Food:Coffee", "Expenses:Rent"]
        )
        assert set(kept) == {"Expenses:Food", "Expenses:Rent"}
        # Siblings (no ancestry) both survive.
        assert set(
            dedupe_ghost_subtrees(["Expenses:Food:Coffee", "Expenses:Food:Tea"])
        ) == {"Expenses:Food:Coffee", "Expenses:Food:Tea"}


class TestOverlapWarnings:
    def test_parent_descendant_overlap_warns(self) -> None:
        warnings = detect_overlap_warnings(
            ["Expenses:Food", "Expenses:Food:Restaurant"]
        )
        assert len(warnings) == 1
        assert "Expenses:Food:Restaurant" in warnings[0]
        assert "Expenses:Food" in warnings[0]

    def test_no_overlap_no_warning(self) -> None:
        warnings = detect_overlap_warnings(
            ["Expenses:Food", "Expenses:Rent", "Income:Salary"]
        )
        assert warnings == []


# ==================================================================
# Router (routers/budget.py)
# ==================================================================


@pytest.fixture()
def budget_client(tmp_path: Path) -> TestClient:
    """TestClient backed by a writable copy of the budget fixture."""
    src = FIXTURES_DIR / "budget.beancount"
    dst = tmp_path / "budget.beancount"
    shutil.copy(src, dst)

    ledger_mod.init_ledger(str(dst))

    from main import app

    return TestClient(app, raise_server_exceptions=False)


def _section(body: dict, key: str) -> dict:
    return next(s for s in body["sections"] if s["key"] == key)


def _envelope(body: dict, section_key: str, account: str) -> dict:
    section = _section(body, section_key)
    return next(e for e in section["envelopes"] if e["account"] == account)


class TestGetBudget:
    def test_returns_pool_sections_closure(self, budget_client: TestClient) -> None:
        r = budget_client.get("/api/budget?month=2024-01")
        assert r.status_code == 200
        body = r.json()
        assert body["month"] == "2024-01"
        assert body["operating_currency"] == "BRL"
        assert {s["key"] for s in body["sections"]} == {
            "income",
            "expenses",
            "allocations",
        }

    def test_closure_arithmetic(self, budget_client: TestClient) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        pool = body["pool"]
        assert pool["income_allocated"] == 12000.00
        assert pool["expense_allocated"] == 3500.00
        assert pool["allocation_allocated"] == 2500.00
        # 12000 - 3500 - 2500 = 6000
        assert pool["unallocated"] == 6000.00

    def test_allocated_comes_from_fava(self, budget_client: TestClient) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        restaurant = _envelope(body, "expenses", "Expenses:Food:Restaurant")
        # Matches the directive figure exactly over a full calendar month.
        assert restaurant["allocated"] == 500.00

    def test_monthly_directive_round_trips_exactly(
        self, budget_client: TestClient
    ) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        # Every envelope's allocated equals its directive's bare number.
        assert _envelope(body, "income", "Income:Salary")["allocated"] == 12000.00
        assert _envelope(body, "expenses", "Expenses:Rent")["allocated"] == 3000.00
        assert (
            _envelope(body, "allocations", "Assets:Investments:Stocks")["allocated"]
            == 2000.00
        )

    def test_income_sign_normalization(self, budget_client: TestClient) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        salary = _envelope(body, "income", "Income:Salary")
        # Income postings are credits (negative) but realized reads positive.
        assert salary["realized"] == 12000.00
        assert salary["free"] == 0.00

    def test_income_requires_cash_leg(self, budget_client: TestClient) -> None:
        # August: Income:Interest is reinvested (Income → investment, NO cash
        # leg). Budget income counts only cash-touching receipts — mirroring the
        # Cash Flow Statement — so reinvested interest is NOT budget income and
        # earns no income row/subtotal. (A pension benefit that goes straight to
        # an investment behaves identically.)
        body = budget_client.get("/api/budget?month=2024-08").json()
        income = _section(body, "income")
        assert income["subtotal"]["realized"] == 0.00
        accounts = [e["account"] for e in income["envelopes"]]
        assert "Income:Interest" not in accounts

    def test_realized_pending_actual_mode_splits(
        self, budget_client: TestClient
    ) -> None:
        # In actual mode the columns stay split (true realized / true pending).
        body = budget_client.get(
            "/api/budget?month=2024-01&view_mode=actual"
        ).json()
        restaurant = _envelope(body, "expenses", "Expenses:Food:Restaurant")
        assert restaurant["realized"] == 200.00
        assert restaurant["pending"] == 100.00
        # actual view: free = 500 - 200 = 300 (pending ignored)
        assert restaurant["free"] == 300.00

    def test_combined_mode_folds_pending_into_realized(
        self, budget_client: TestClient
    ) -> None:
        # "Actual + Planned" treats planned as done: realized shows 200 + 100,
        # pending blanks to 0, free unchanged (500 - 300 = 200).
        body = budget_client.get("/api/budget?month=2024-01").json()
        restaurant = _envelope(body, "expenses", "Expenses:Food:Restaurant")
        assert restaurant["realized"] == 300.00
        assert restaurant["pending"] == 0.00
        assert restaurant["free"] == 200.00

    def test_credit_card_purchase_drains_expense_not_card(
        self, budget_client: TestClient
    ) -> None:
        # Use actual mode so the column is the raw realized (not pending-folded).
        body = budget_client.get(
            "/api/budget?month=2024-01&view_mode=actual"
        ).json()
        # The 200 restaurant purchase is funded by the credit card, but it
        # drained the *expense* envelope at purchase time — the card is just the
        # instrument and is not budgeted at all.
        restaurant = _envelope(body, "expenses", "Expenses:Food:Restaurant")
        assert restaurant["realized"] == 200.00
        # No envelope tracks Liabilities:CreditCard, so the card drained nothing.
        alloc_accounts = {
            e["account"] for e in _section(body, "allocations")["envelopes"]
        }
        assert "Liabilities:CreditCard" not in alloc_accounts
        # The dedicated loan-paydown envelope sees only its explicit +500.
        loan = _envelope(body, "allocations", "Liabilities:Loan")
        assert loan["realized"] == 500.00

    def test_allocations_section_has_both_roots(
        self, budget_client: TestClient
    ) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        accounts = {
            e["account"] for e in _section(body, "allocations")["envelopes"]
        }
        assert accounts == {
            "Assets:Investments:Stocks",
            "Liabilities:Loan",
        }

    def test_subtotals(self, budget_client: TestClient) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        expenses = _section(body, "expenses")
        assert expenses["subtotal"]["allocated"] == 3500.00
        # combined: realized folds pending — restaurant 200+100, rent 3000 = 3300
        assert expenses["subtotal"]["realized"] == 3300.00
        assert expenses["subtotal"]["pending"] == 0.00


class TestGhostRows:
    """v2 Change 2 — unbudgeted-but-active accounts surface as ghost rows."""

    def test_unbudgeted_expense_appears_as_ghost(
        self, budget_client: TestClient
    ) -> None:
        # Actual mode keeps the columns split so we can see realized vs pending.
        body = budget_client.get(
            "/api/budget?month=2024-08&view_mode=actual"
        ).json()
        # Expenses:Subscriptions is not budgeted in August but has activity.
        sub = _envelope(body, "expenses", "Expenses:Subscriptions")
        assert sub["is_ghost"] is True
        assert sub["allocated"] == 0.00
        assert sub["realized"] == 49.90
        assert sub["pending"] == 100.00

    def test_ghost_combined_folds_pending(
        self, budget_client: TestClient
    ) -> None:
        # In combined mode the ghost's pending folds into realized (planned = done).
        body = budget_client.get("/api/budget?month=2024-08").json()
        sub = _envelope(body, "expenses", "Expenses:Subscriptions")
        assert sub["realized"] == 149.90
        assert sub["pending"] == 0.00

    def test_ghost_count_reported(self, budget_client: TestClient) -> None:
        body = budget_client.get("/api/budget?month=2024-08").json()
        # One ghost: Expenses:Subscriptions (credit-card purchase, accrual).
        # Income:Interest is reinvested (no cash leg) so it is NOT budget income
        # — it mirrors the Cash Flow Statement, which never sees it.
        assert body["ghost_count"] == 1

    def test_ghosts_feed_closure(self, budget_client: TestClient) -> None:
        body = budget_client.get("/api/budget?month=2024-08").json()
        pool = body["pool"]
        # Reinvested interest (150, no cash leg) does NOT count as income.
        # expenses ghost 149.90 (49.90+100) - allocations 1000 (budgeted).
        assert pool["income_allocated"] == 0.00
        assert pool["expense_allocated"] == 149.90
        assert pool["allocation_allocated"] == 1000.00
        assert pool["unallocated"] == -1149.90

    def test_ghost_activity_follows_view_mode(
        self, budget_client: TestClient
    ) -> None:
        # In actual mode the subscription ghost's pending (!) is excluded from
        # free and from the closure.
        body = budget_client.get(
            "/api/budget?month=2024-08&view_mode=actual"
        ).json()
        sub = _envelope(body, "expenses", "Expenses:Subscriptions")
        assert sub["realized"] == 49.90
        assert sub["free"] == -49.90  # only realized counts
        assert body["pool"]["expense_allocated"] == 49.90

    def test_ghost_child_of_budgeted_parent_not_shown(
        self, budget_client: TestClient
    ) -> None:
        # January: Expenses:Food (parent) has a direct grocery posting and its
        # child Expenses:Food:Restaurant is budgeted. The parent must NOT ghost
        # — its spend already rolls into the budgeted child's subtree.
        body = budget_client.get("/api/budget?month=2024-01").json()
        accounts = {
            e["account"] for e in _section(body, "expenses")["envelopes"]
        }
        assert "Expenses:Food" not in accounts

    def test_overlapping_ghosts_not_double_counted(
        self, budget_client: TestClient
    ) -> None:
        # Clear the January Restaurant directive so its parent Expenses:Food
        # (direct grocery 150 + rolled-up Restaurant 200/100) and the child
        # Restaurant are BOTH unbudgeted-and-active. Only the ancestor should
        # surface, and the subtotal must not double-count the child.
        budget_client.put(
            "/api/budget",
            json={
                "month": "2024-01",
                "account": "Expenses:Food:Restaurant",
                "amount": None,
            },
        )
        # Actual mode so realized is the raw (non-folded) sum.
        body = budget_client.get(
            "/api/budget?month=2024-01&view_mode=actual"
        ).json()
        accounts = {
            e["account"] for e in _section(body, "expenses")["envelopes"]
        }
        # Ancestor kept, descendant folded in.
        assert "Expenses:Food" in accounts
        assert "Expenses:Food:Restaurant" not in accounts
        food = _envelope(body, "expenses", "Expenses:Food")
        # 150 grocery + 200 confirmed restaurant = 350 realized (no dup).
        assert food["realized"] == 350.00
        # Expenses subtotal: Rent 3000 (budgeted) + Food 350 ghost = 3350.
        assert _section(body, "expenses")["subtotal"]["realized"] == 3350.00

    def test_cash_account_never_ghosts(self, budget_client: TestClient) -> None:
        # Assets:Bank:Checking funds everything but is a cash account — it must
        # never surface as an allocation ghost.
        body = budget_client.get("/api/budget?month=2024-08").json()
        accounts = {
            e["account"] for e in _section(body, "allocations")["envelopes"]
        }
        assert "Assets:Bank:Checking" not in accounts


class TestAllocationCashLeg:
    """v2 Change 3 — investment allocations count transfers, not interest."""

    def test_interest_excluded_contribution_counted(
        self, budget_client: TestClient
    ) -> None:
        body = budget_client.get("/api/budget?month=2024-08").json()
        inv = _envelope(body, "allocations", "Assets:Investments:Stocks")
        # 1000 contribution (cash leg) counts; 150 interest (Income leg) does not.
        assert inv["realized"] == 1000.00

    def test_debt_paydown_still_counts(self, budget_client: TestClient) -> None:
        # January loan paydown (Assets:Cash -> Liabilities:Loan) has a cash leg.
        body = budget_client.get("/api/budget?month=2024-01").json()
        loan = _envelope(body, "allocations", "Liabilities:Loan")
        assert loan["realized"] == 500.00

    def test_expense_envelope_not_cash_filtered(
        self, budget_client: TestClient
    ) -> None:
        # Credit-card-funded restaurant (no cash leg) still drains the EXPENSE
        # envelope — the cash-leg rule applies only to allocations. Actual mode
        # so realized is the raw 200 (not pending-folded).
        body = budget_client.get(
            "/api/budget?month=2024-01&view_mode=actual"
        ).json()
        restaurant = _envelope(body, "expenses", "Expenses:Food:Restaurant")
        assert restaurant["realized"] == 200.00


class TestSubtotalRounding:
    def test_subtotal_sums_raw_not_rounded(
        self, budget_client: TestClient
    ) -> None:
        # July: Restaurant realized 33.333, Rent realized 33.334. Per-envelope
        # each rounds to 33.33, but the true subtotal is 66.667 → 66.67.
        # Summing rounded floats would wrongly give 66.66.
        body = budget_client.get("/api/budget?month=2024-07").json()
        expenses = _section(body, "expenses")
        assert expenses["subtotal"]["realized"] == 66.67


class TestClosureWithoutTransactions:
    def test_closure_computable_from_directives_alone(
        self, budget_client: TestClient
    ) -> None:
        # February has only a single directive (Rent 3100) and no transactions.
        body = budget_client.get("/api/budget?month=2024-02").json()
        assert body["pool"]["expense_allocated"] == 3100.00
        assert body["pool"]["income_allocated"] == 0.00
        # unallocated = 0 - 3100 - 0 = -3100 (over-allocated, but computable)
        assert body["pool"]["unallocated"] == -3100.00
        rent = _envelope(body, "expenses", "Expenses:Rent")
        assert rent["allocated"] == 3100.00
        assert rent["realized"] == 0.00


class TestPutBudget:
    def test_creates_then_edits_in_place(self, budget_client: TestClient) -> None:
        # Create a brand-new envelope for a previously-unbudgeted account.
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Expenses:Food",
                "amount": "400.00",
            },
        )
        assert r.status_code == 200
        body = r.json()
        assert _envelope(body, "expenses", "Expenses:Food")["allocated"] == 400.00

        # Edit it — must not create a duplicate directive.
        r2 = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Expenses:Food",
                "amount": "450.00",
            },
        )
        body2 = r2.json()
        food_envelopes = [
            e
            for e in _section(body2, "expenses")["envelopes"]
            if e["account"] == "Expenses:Food"
        ]
        assert len(food_envelopes) == 1
        assert food_envelopes[0]["allocated"] == 450.00

    def test_clear_removes_directive(self, budget_client: TestClient) -> None:
        # Clear the existing January Restaurant directive. The directive is gone
        # and the spend stays visible — but because the parent Expenses:Food is
        # itself unbudgeted-and-active (direct grocery posting), the Restaurant
        # spend folds into that ancestor ghost (no double-count, v2 Change 2).
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-01",
                "account": "Expenses:Food:Restaurant",
                "amount": None,
            },
        )
        assert r.status_code == 200
        body = r.json()
        food = _envelope(body, "expenses", "Expenses:Food")
        assert food["is_ghost"] is True
        assert food["allocated"] == 0.00
        # Directive removed: no budgeted Restaurant envelope remains.
        accounts = {
            (e["account"], e["is_ghost"])
            for e in _section(body, "expenses")["envelopes"]
        }
        assert ("Expenses:Food:Restaurant", False) not in accounts

    def test_zero_amount_clears(self, budget_client: TestClient) -> None:
        r = budget_client.put(
            "/api/budget",
            json={"month": "2024-01", "account": "Expenses:Rent", "amount": "0"},
        )
        body = r.json()
        rent = _envelope(body, "expenses", "Expenses:Rent")
        assert rent["is_ghost"] is True
        assert rent["allocated"] == 0.00

    def test_clear_unbudgeted_no_activity_disappears(
        self, budget_client: TestClient
    ) -> None:
        # Create then clear an envelope on an account with NO activity in March:
        # it should disappear entirely (no ghost, since nothing was consumed).
        budget_client.put(
            "/api/budget",
            json={"month": "2024-03", "account": "Expenses:Rent", "amount": "100"},
        )
        body = budget_client.put(
            "/api/budget",
            json={"month": "2024-03", "account": "Expenses:Rent", "amount": "0"},
        ).json()
        accounts = {
            e["account"] for e in _section(body, "expenses")["envelopes"]
        }
        assert "Expenses:Rent" not in accounts

    def test_nan_amount_rejected(self, budget_client: TestClient) -> None:
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Expenses:Rent",
                "amount": "NaN",
            },
        )
        assert r.status_code == 400
        # And nothing was written: 2024-03 still has no Rent envelope.
        body = budget_client.get("/api/budget?month=2024-03").json()
        accounts = {
            e["account"] for e in _section(body, "expenses")["envelopes"]
        }
        assert "Expenses:Rent" not in accounts

    def test_negative_amount_rejected(self, budget_client: TestClient) -> None:
        # Expenses (and Income) stay non-negative — a planned negative expense
        # is nonsensical.
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Expenses:Rent",
                "amount": "-50",
            },
        )
        assert r.status_code == 400

    def test_negative_allocation_accepted(self, budget_client: TestClient) -> None:
        # Allocations MAY be negative: a planned withdrawal (investment → cash)
        # that funds a shortfall — the mirror of a contribution.
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Assets:Investments:Stocks",
                "amount": "-500",
            },
        )
        assert r.status_code == 200
        body = r.json()
        env = _envelope(body, "allocations", "Assets:Investments:Stocks")
        assert env["allocated"] == -500.00

    def test_equity_rejected(self, budget_client: TestClient) -> None:
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-01",
                "account": "Equity:OpeningBalances",
                "amount": "100.00",
            },
        )
        assert r.status_code == 400

    def test_unknown_account_rejected(self, budget_client: TestClient) -> None:
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-01",
                "account": "Expenses:DoesNotExist",
                "amount": "100.00",
            },
        )
        assert r.status_code == 400

    def test_cash_account_rejected(self, budget_client: TestClient) -> None:
        # Cash accounts are funding sources, not allocation envelopes → 400.
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Assets:Bank:Checking",
                "amount": "100.00",
            },
        )
        assert r.status_code == 400

    def test_credit_card_rejected(self, budget_client: TestClient) -> None:
        # Credit card is a payment instrument, not an allocation → 400.
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Liabilities:CreditCard",
                "amount": "100.00",
            },
        )
        assert r.status_code == 400

    def test_investment_and_loan_accepted(
        self, budget_client: TestClient
    ) -> None:
        # The two valid allocation types succeed.
        r1 = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Assets:Investments:Stocks",
                "amount": "100.00",
            },
        )
        assert r1.status_code == 200
        r2 = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Liabilities:Loan",
                "amount": "100.00",
            },
        )
        assert r2.status_code == 200

    @staticmethod
    def _nov_rent_lines() -> list[str]:
        path = ledger_mod.get_ledger().beancount_file_path
        return [
            ln
            for ln in Path(path).read_text().splitlines()
            if ln.startswith("2024-11-01")
            and "Expenses:Rent" in ln
            and 'custom "budget"' in ln
        ]

    def test_edit_dedupes_duplicate_directives(
        self, budget_client: TestClient
    ) -> None:
        # November has TWO budget directives for Expenses:Rent (both 500). Fava
        # uses the last; editing must converge to a single directive at the new
        # value (regression: previously the edit silently no-op'd).
        before = budget_client.get("/api/budget?month=2024-11").json()
        assert _envelope(before, "expenses", "Expenses:Rent")["allocated"] == 500.00
        assert len(self._nov_rent_lines()) == 2  # the duplicate exists

        r = budget_client.put(
            "/api/budget",
            json={"month": "2024-11", "account": "Expenses:Rent", "amount": "750"},
        )
        assert r.status_code == 200
        assert _envelope(r.json(), "expenses", "Expenses:Rent")["allocated"] == 750.00

        # The file now has exactly one Rent directive for November, at 750.
        lines = self._nov_rent_lines()
        assert len(lines) == 1
        assert "750" in lines[0]

    def test_clear_removes_all_duplicates(
        self, budget_client: TestClient
    ) -> None:
        budget_client.put(
            "/api/budget",
            json={"month": "2024-11", "account": "Expenses:Rent", "amount": None},
        )
        assert self._nov_rent_lines() == []


class TestCopyBudget:
    def test_copies_into_empty_month(self, budget_client: TestClient) -> None:
        r = budget_client.post(
            "/api/budget/copy",
            json={"from_month": "2024-01", "to_month": "2024-04"},
        )
        assert r.status_code == 200
        body = r.json()
        # April now mirrors January's allocations.
        assert body["pool"]["income_allocated"] == 12000.00
        assert body["pool"]["unallocated"] == 6000.00

    def test_overwrites_populated_target(self, budget_client: TestClient) -> None:
        # February already has a single Rent directive (3100). Copying Jan→Feb
        # OVERWRITES: February ends as an exact mirror of January.
        r = budget_client.post(
            "/api/budget/copy",
            json={"from_month": "2024-01", "to_month": "2024-02"},
        )
        assert r.status_code == 200
        body = r.json()
        # February now mirrors January, not its old 3100 Rent.
        assert body["pool"]["income_allocated"] == 12000.00
        assert body["pool"]["unallocated"] == 6000.00
        rent = _envelope(body, "expenses", "Expenses:Rent")
        assert rent["allocated"] == 3000.00  # January's value, overwriting 3100

    def test_overwrite_leaves_no_duplicates(
        self, budget_client: TestClient
    ) -> None:
        # November has a DUPLICATE Rent directive. Copying into it overwrites
        # both, leaving exactly one Rent directive (January's 3000).
        budget_client.post(
            "/api/budget/copy",
            json={"from_month": "2024-01", "to_month": "2024-11"},
        )
        path = ledger_mod.get_ledger().beancount_file_path
        nov_rent = [
            ln
            for ln in Path(path).read_text().splitlines()
            if ln.startswith("2024-11-01")
            and "Expenses:Rent" in ln
            and 'custom "budget"' in ln
        ]
        assert len(nov_rent) == 1
        assert "3000" in nov_rent[0]

    def test_rejects_empty_source(self, budget_client: TestClient) -> None:
        r = budget_client.post(
            "/api/budget/copy",
            json={"from_month": "2024-09", "to_month": "2024-11"},
        )
        assert r.status_code == 400

    def test_copy_skips_excluded_type_directives(
        self, budget_client: TestClient
    ) -> None:
        # October has a legacy credit-card directive + a valid Rent one. Copying
        # to an empty month must carry the Rent envelope but drop the
        # now-excluded credit-card directive (PUT rejects it; copy must too).
        r = budget_client.post(
            "/api/budget/copy",
            json={"from_month": "2024-10", "to_month": "2025-01"},
        )
        assert r.status_code == 200
        body = r.json()
        expense_accounts = {
            e["account"] for e in _section(body, "expenses")["envelopes"]
        }
        assert "Expenses:Rent" in expense_accounts
        # The credit-card directive is not carried forward anywhere.
        all_accounts = {
            e["account"] for s in body["sections"] for e in s["envelopes"]
        }
        assert "Liabilities:CreditCard" not in all_accounts


class TestOverlapWarningEndToEnd:
    def test_overlapping_envelope_warning(self, budget_client: TestClient) -> None:
        # Budget the parent Expenses:Food while its descendant Restaurant is
        # already budgeted → overlap warning.
        budget_client.put(
            "/api/budget",
            json={
                "month": "2024-01",
                "account": "Expenses:Food",
                "amount": "800.00",
            },
        )
        body = budget_client.get("/api/budget?month=2024-01").json()
        assert any(
            "Expenses:Food:Restaurant" in w and "Expenses:Food" in w
            for w in body["warnings"]
        )


class TestDescendantAllocation:
    """v4 Change 1 — budgeting an untyped parent whose child is a loan works."""

    def test_is_budgetable_allocation_descendant(
        self, budget_ledger: FavaLedger
    ) -> None:
        type_map = build_account_type_map(budget_ledger.all_entries)
        # Untyped parent with a loan-typed child → budgetable.
        assert is_budgetable_allocation("Liabilities:Mortgage", type_map) is True
        # The typed child itself → budgetable.
        assert (
            is_budgetable_allocation("Liabilities:Mortgage:BankA", type_map) is True
        )
        # A cash account with no investment/loan descendant → not budgetable.
        assert is_budgetable_allocation("Assets:Bank:Checking", type_map) is False

    def test_parent_loan_budget_renders(self, budget_client: TestClient) -> None:
        # December: parent Liabilities:Mortgage is budgeted (800); the payment
        # posts to the typed child. The parent must appear in allocations with
        # the child's 800 rolled up.
        body = budget_client.get("/api/budget?month=2024-12").json()
        mortgage = _envelope(body, "allocations", "Liabilities:Mortgage")
        assert mortgage["allocated"] == 800.00
        assert mortgage["realized"] == 800.00
        assert mortgage["is_ghost"] is False

    def test_parent_loan_budget_accepted_at_write(
        self, budget_client: TestClient
    ) -> None:
        r = budget_client.put(
            "/api/budget",
            json={
                "month": "2024-03",
                "account": "Liabilities:Mortgage",
                "amount": "500",
            },
        )
        assert r.status_code == 200


class TestCashBridge:
    """v4 Change 2 — indirect-method bridge ties to the Cash Flow Statement."""

    def _cashflow_net(self, month: str) -> float:
        ledger = ledger_mod.get_ledger()
        year, mon = (int(x) for x in month.split("-"))
        start = datetime.date(year, mon, 1)
        end = (
            datetime.date(year + 1, 1, 1)
            if mon == 12
            else datetime.date(year, mon + 1, 1)
        )
        entries = get_filtered_entries(
            ledger, "combined", from_date=start, to_date=end
        )
        tm = build_account_type_map(ledger.all_entries)
        cf = compute_cashflow(entries, "monthly", "BRL", type_map=tm)
        return list(cf["net_cashflow"].values())[0]

    def test_bridge_ties_to_cashflow_jan(
        self, budget_client: TestClient
    ) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        ncf = body["bridge"]["net_cash_flow"]["realized"]
        assert ncf == self._cashflow_net("2024-01")

    def test_bridge_ties_to_cashflow_aug(
        self, budget_client: TestClient
    ) -> None:
        body = budget_client.get("/api/budget?month=2024-08").json()
        ncf = body["bridge"]["net_cash_flow"]["realized"]
        assert ncf == self._cashflow_net("2024-08")

    def test_bridge_components_sum(self, budget_client: TestClient) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        b = body["bridge"]
        inc = _section(body, "income")["subtotal"]["realized"]
        exp = _section(body, "expenses")["subtotal"]["realized"]
        # net_income = income - expenses
        assert b["net_income"]["realized"] == round(inc - exp, 2)
        # net_income - allocations - other = net_cash_flow
        assert round(
            b["net_income"]["realized"]
            - b["allocations"]["realized"]
            - b["other_non_cash"]["realized"],
            2,
        ) == b["net_cash_flow"]["realized"]

    def test_bridge_allocations_matches_section(
        self, budget_client: TestClient
    ) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        assert (
            body["bridge"]["allocations"]["realized"]
            == _section(body, "allocations")["subtotal"]["realized"]
        )

    def test_bridge_has_three_columns(self, budget_client: TestClient) -> None:
        body = budget_client.get("/api/budget?month=2024-01").json()
        for row in ("net_income", "allocations", "other_non_cash", "net_cash_flow"):
            assert set(body["bridge"][row].keys()) == {
                "allocated",
                "realized",
                "pending",
            }

    def test_allocated_column_is_projection(
        self, budget_client: TestClient
    ) -> None:
        # "Allocated = will-be": Net Cash Flow.allocated is the projected cash if
        # the plan plays out = budgeted income − budgeted expenses/allocations −
        # actual non-cash. It ties down the Allocated column like Realized does.
        body = budget_client.get("/api/budget?month=2024-01").json()
        b = body["bridge"]
        assert round(
            b["net_income"]["allocated"]
            - b["allocations"]["allocated"]
            - b["other_non_cash"]["allocated"],
            2,
        ) == b["net_cash_flow"]["allocated"]
        # net_income.allocated = budgeted income − budgeted expenses
        inc = _section(body, "income")["subtotal"]["allocated"]
        exp = _section(body, "expenses")["subtotal"]["allocated"]
        assert b["net_income"]["allocated"] == round(inc - exp, 2)

    def test_other_allocated_mirrors_realized(
        self, budget_client: TestClient
    ) -> None:
        # "Other non-cash" has no budget, so its Allocated mirrors its Realized.
        body = budget_client.get("/api/budget?month=2024-08").json()
        other = body["bridge"]["other_non_cash"]
        assert other["allocated"] == other["realized"]


class TestSumCashDelta:
    def test_sums_only_cash_accounts(self, budget_ledger: FavaLedger) -> None:
        type_map = build_account_type_map(budget_ledger.all_entries)
        entries = get_filtered_entries(
            budget_ledger,
            "combined",
            from_date=datetime.date(2024, 12, 1),
            to_date=datetime.date(2025, 1, 1),
        )
        # December has only the 800 mortgage payment: cash out 800.
        assert sum_cash_delta(entries, "BRL", "combined", type_map) == Decimal(
            "-800.00"
        )


class TestInvalidMonth:
    def test_bad_month_format(self, budget_client: TestClient) -> None:
        r = budget_client.get("/api/budget?month=2024-13")
        assert r.status_code == 400


# ------------------------------------------------------------------
# The cash rule applies to expenses too
# ------------------------------------------------------------------

NONCASH_FIXTURE = """\
option "operating_currency" "BRL"

2026-01-01 open Assets:Bank:Main            BRL
  ledgr-type: "cash"
2026-01-01 open Assets:Prepaid:AdminFee     BRL
  ledgr-type: "prepaid"
2026-01-01 open Assets:Vehicle:Moto         BRL
  ledgr-type: "investment"
2026-01-01 open Liabilities:Card            BRL
  ledgr-type: "credit-card"
2026-01-01 open Liabilities:Payables:Vendor BRL
  ledgr-type: "payable"
2026-01-01 open Income:Salary               BRL
2026-01-01 open Expenses:Meals              BRL
2026-01-01 open Expenses:AdminFee           BRL
2026-01-01 open Expenses:Depreciation       BRL
2026-01-01 open Expenses:Services           BRL

2026-01-05 * "salary"
  Assets:Bank:Main    5000.00 BRL
  Income:Salary      -5000.00 BRL

; cash expense — budgetable
2026-01-10 * "lunch, paid from the bank"
  Expenses:Meals        100.00 BRL
  Assets:Bank:Main     -100.00 BRL

; card expense — no cash yet, but budgetable (deliberate accrual)
2026-01-11 * "dinner on the card"
  Expenses:Meals         80.00 BRL
  Liabilities:Card      -80.00 BRL

; payable — invoice received, cash follows later. Budgetable.
2026-01-12 * "consultant invoice"
  Expenses:Services            300.00 BRL
  Liabilities:Payables:Vendor -300.00 BRL

; appropriating a prepaid — accounting only, must NOT be budgetable
2026-01-15 * "admin fee appropriated"
  Expenses:AdminFee         64.68 BRL
  Assets:Prepaid:AdminFee  -64.68 BRL

; depreciation — accounting only, must NOT be budgetable
2026-01-31 * "depreciation"
  Expenses:Depreciation    200.00 BRL
  Assets:Vehicle:Moto     -200.00 BRL
"""


@pytest.fixture()
def noncash_ledger(tmp_path: Path) -> FavaLedger:
    dst = tmp_path / "noncash.beancount"
    dst.write_text(NONCASH_FIXTURE)
    fava = FavaLedger(str(dst))
    fava.load_file()
    return fava


class TestExpenseCashRule:
    """An expense is budgetable only when the transaction moves cash.

    Cash and deferred cash (card / payable) qualify. Accounting-only expenses —
    appropriating a prepaid, depreciation, write-offs, unrealised losses — do
    not: they reduce profit without consuming cash, so an envelope for them
    would ask for money that never moves and the ZBB could never close.
    """

    def _active(self, ledger: FavaLedger) -> set[str]:
        type_map = build_account_type_map(ledger.all_entries)
        entries = get_filtered_entries(
            ledger,
            "combined",
            from_date=datetime.date(2026, 1, 1),
            to_date=datetime.date(2026, 2, 1),
        )
        return accounts_with_activity(entries, "BRL", "combined", type_map)

    def test_cash_expense_is_budgetable(self, noncash_ledger: FavaLedger) -> None:
        assert "Expenses:Meals" in self._active(noncash_ledger)

    def test_payable_expense_is_budgetable(self, noncash_ledger: FavaLedger) -> None:
        """An invoice received but unpaid is this month's expense."""
        assert "Expenses:Services" in self._active(noncash_ledger)

    def test_prepaid_appropriation_is_not_budgetable(
        self, noncash_ledger: FavaLedger
    ) -> None:
        """Its cash left when the prepayment was made — counting again doubles."""
        assert "Expenses:AdminFee" not in self._active(noncash_ledger)

    def test_depreciation_is_not_budgetable(
        self, noncash_ledger: FavaLedger
    ) -> None:
        assert "Expenses:Depreciation" not in self._active(noncash_ledger)

    def test_sums_exclude_the_noncash_expense(
        self, noncash_ledger: FavaLedger
    ) -> None:
        """Not just the ghost list — the envelope total must exclude it too."""
        type_map = build_account_type_map(noncash_ledger.all_entries)
        entries = get_filtered_entries(
            noncash_ledger,
            "combined",
            from_date=datetime.date(2026, 1, 1),
            to_date=datetime.date(2026, 2, 1),
        )
        realized, _ = sum_account_postings(
            entries, "Expenses:AdminFee", "BRL",
            require_cash_counterpart=True, type_map=type_map,
        )
        assert realized == Decimal(0)

    def test_card_expense_still_counts_on_accrual(
        self, noncash_ledger: FavaLedger
    ) -> None:
        """The card is the deliberate exception: 100 cash + 80 card = 180."""
        type_map = build_account_type_map(noncash_ledger.all_entries)
        entries = get_filtered_entries(
            noncash_ledger,
            "combined",
            from_date=datetime.date(2026, 1, 1),
            to_date=datetime.date(2026, 2, 1),
        )
        realized, _ = sum_account_postings(
            entries, "Expenses:Meals", "BRL",
            require_cash_counterpart=True, type_map=type_map,
        )
        assert realized == Decimal("180.00")


class TestPayableIsAnAllocationEnvelope:
    """Settling what you owe is a planned outflow, like paying down a loan."""

    def test_payable_is_budgetable_allocation(self) -> None:
        tmap = {"Liabilities:Payables:Vendor": "payable"}
        assert is_budgetable_allocation("Liabilities:Payables:Vendor", tmap)

    def test_prepaid_is_not(self) -> None:
        tmap = {"Assets:Prepaid:AdminFee": "prepaid"}
        assert not is_budgetable_allocation("Assets:Prepaid:AdminFee", tmap)

    def test_receivable_is_not(self) -> None:
        """That cash leaves and comes back — it is not an allocation."""
        tmap = {"Assets:Receivables:X": "receivable"}
        assert not is_budgetable_allocation("Assets:Receivables:X", tmap)


# ==================================================================
# Month-by-month series (Reports → Charts)
# ==================================================================


def _row(
    section: str,
    account: str,
    value: str,
    planned: str = "0",
    allocated: str = "0",
    unposted: str = "0",
) -> dict:
    return {
        "section": section,
        "account": account,
        "value": Decimal(value),
        "planned": Decimal(planned),
        "allocated": Decimal(allocated),
        "unposted": Decimal(unposted),
    }


class TestUnpostedBudget:
    def test_open_month_owes_what_nothing_was_posted_against(self) -> None:
        assert unposted_budget(Decimal("500"), Decimal("120"), month_open=True) == Decimal("380")

    def test_overspent_envelope_owes_nothing(self) -> None:
        assert unposted_budget(Decimal("500"), Decimal("650"), month_open=True) == 0

    def test_closed_month_owes_nothing(self) -> None:
        # Unspent budget of a month that ended was simply not spent.
        assert unposted_budget(Decimal("500"), Decimal("120"), month_open=False) == 0

    def test_unbudgeted_activity_owes_nothing(self) -> None:
        assert unposted_budget(Decimal("0"), Decimal("75"), month_open=True) == 0

    def test_planned_withdrawal_is_mirrored(self) -> None:
        assert unposted_budget(Decimal("-900"), Decimal("-300"), month_open=True) == Decimal("-600")
        assert unposted_budget(Decimal("-900"), Decimal("-1000"), month_open=True) == 0


class TestBudgetInScope:
    def test_no_filter_keeps_every_budget(self) -> None:
        assert budget_in_scope("Expenses:Food", {})

    def test_tag_or_payee_leaves_no_budget(self) -> None:
        assert not budget_in_scope("Expenses:Food", {"tags": ["trip"]})
        assert not budget_in_scope("Expenses:Food", {"payee": "Uber"})

    def test_account_filter_keeps_envelopes_at_or_under_it(self) -> None:
        assert budget_in_scope("Expenses:Food", {"account": "Expenses:Food"})
        assert budget_in_scope("Expenses:Food:Lunch", {"account": "Expenses:Food"})
        assert not budget_in_scope("Expenses:Foodie", {"account": "Expenses:Food"})
        assert not budget_in_scope("Expenses:Rent", {"account": ["Expenses:Food"]})


class TestGroupEnvelopeSeries:
    def test_group_is_the_first_two_components(self) -> None:
        assert envelope_group("Expenses:House:Rent") == "Expenses:House"
        assert envelope_group("Expenses:House:Rent:Extra") == "Expenses:House"
        assert envelope_group("Income:Interest") == "Income:Interest"

    def test_children_roll_up_into_their_group_per_month(self) -> None:
        grouped = group_envelope_series([
            [_row("expenses", "Expenses:House:Rent", "3000", allocated="3000"),
             _row("expenses", "Expenses:House:Power", "200", planned="50")],
            [_row("expenses", "Expenses:House:Rent", "3100")],
        ])
        (house,) = grouped["expenses"]
        assert house["account"] == "Expenses:House"
        assert house["label"] == "House"
        assert house["value"] == [Decimal("3200"), Decimal("3100")]
        assert house["planned"] == [Decimal("50"), Decimal("0")]
        assert house["allocated"] == [Decimal("3000"), Decimal("0")]
        # Largest first; a month an envelope is missing from is zero.
        assert [c["label"] for c in house["children"]] == ["Rent", "Power"]
        assert house["children"][1]["value"] == [Decimal("200"), Decimal("0")]

    def test_a_group_that_is_its_only_envelope_has_no_children(self) -> None:
        grouped = group_envelope_series([[_row("income", "Income:Interest", "5")]])
        assert grouped["income"][0]["children"] == []

    def test_the_groups_own_envelope_sits_beside_its_children(self) -> None:
        grouped = group_envelope_series([
            [_row("expenses", "Expenses:Food", "150"),
             _row("expenses", "Expenses:Food:Restaurant", "300")],
        ])
        (food,) = grouped["expenses"]
        assert food["value"] == [Decimal("450")]
        assert [c["label"] for c in food["children"]] == ["Restaurant", "Food"]

    def test_groups_are_ordered_by_size_and_net_of_withdrawals(self) -> None:
        grouped = group_envelope_series([
            [_row("allocations", "Assets:Investments:A", "1000"),
             _row("allocations", "Assets:Investments:B", "-1500"),
             _row("allocations", "Liabilities:Loans:X", "200")],
        ])
        assert [g["label"] for g in grouped["allocations"]] == ["Investments", "Loans"]
        assert grouped["allocations"][0]["value"] == [Decimal("-500")]


class TestBudgetSeriesEndpoint:
    def _series(self, client: TestClient, query: str) -> dict:
        r = client.get(f"/api/budget/series?{query}")
        assert r.status_code == 200, r.text
        return r.json()

    def test_each_month_is_the_budget_page_for_that_month(
        self, budget_client: TestClient
    ) -> None:
        body = self._series(budget_client, "from_date=2024-01-01&to_date=2024-03-01")
        assert body["months"] == ["2024-01", "2024-02"]
        assert body["capped"] is False and body["filtered"] is False
        for i, month in enumerate(body["months"]):
            page = budget_client.get(f"/api/budget?month={month}").json()
            for section in page["sections"]:
                total = body["totals"][i][section["key"]]
                assert total["value"] == section["subtotal"]["realized"]
                assert total["allocated"] == section["subtotal"]["allocated"]
            assert body["totals"][i]["net_cash_flow"] == page["bridge"]["net_cash_flow"]["realized"]
            assert body["totals"][i]["cash_timing"] == page["bridge"]["other_non_cash"]["realized"]

    def test_groups_reconcile_with_the_section_total(
        self, budget_client: TestClient
    ) -> None:
        body = self._series(budget_client, "from_date=2024-01-01&to_date=2024-02-01")
        for section in body["sections"]:
            total = sum(g["value"][0] for g in section["groups"])
            assert total == pytest.approx(body["totals"][0][section["key"]]["value"])
            for group in section["groups"]:
                if group["children"]:
                    assert sum(c["value"][0] for c in group["children"]) == pytest.approx(
                        group["value"][0]
                    )

    def test_planned_is_folded_in_combined_and_absent_in_actual(
        self, budget_client: TestClient
    ) -> None:
        window = "from_date=2024-01-01&to_date=2024-02-01"
        combined = self._series(budget_client, window)["totals"][0]["expenses"]
        actual = self._series(budget_client, window + "&view_mode=actual")["totals"][0]["expenses"]
        # The 100.00 planned lunch counts, and is flagged, only in combined.
        assert combined["planned"] == 100.0
        assert actual["planned"] == 0.0
        assert combined["value"] == actual["value"] + 100.0

    def test_period_ends_are_exclusive_and_partial_months_count_whole(
        self, budget_client: TestClient
    ) -> None:
        body = self._series(budget_client, "from_date=2024-01-15&to_date=2024-02-01")
        assert body["months"] == ["2024-01"]

    def test_no_period_spans_the_ledger(self, budget_client: TestClient) -> None:
        body = self._series(budget_client, "")
        assert body["months"][0] == "2024-01"
        assert len(body["months"]) == len(set(body["months"])) >= 2

    def test_a_filter_narrows_the_transactions_and_says_so(
        self, budget_client: TestClient
    ) -> None:
        window = "from_date=2024-01-01&to_date=2024-02-01"
        whole = self._series(budget_client, window)["totals"][0]
        rent = self._series(budget_client, window + "&account=Expenses:Rent")
        assert rent["filtered"] is True
        assert rent["totals"][0]["expenses"]["value"] == 3000.0
        assert rent["totals"][0]["expenses"]["value"] < whole["expenses"]["value"]
        assert rent["totals"][0]["income"]["value"] == 0.0

    def test_bad_date_is_rejected(self, budget_client: TestClient) -> None:
        assert budget_client.get("/api/budget/series?from_date=nope").status_code == 400

    # -- budget → planned → actual: the unposted part of an open month ------

    @staticmethod
    def _envelopes(body: dict):
        for section in body["sections"]:
            for group in section["groups"]:
                yield from group["children"] or [group]

    def test_closed_months_carry_no_unposted_budget(
        self, budget_client: TestClient
    ) -> None:
        # The fixture's months ended long ago: what was not spent stayed unspent.
        body = self._series(budget_client, "from_date=2024-01-01&to_date=2024-03-01")
        assert body["budget_applies"] is True
        assert all(e["unposted"] == [0.0, 0.0] for e in self._envelopes(body))
        assert all(t[k]["unposted"] == 0.0 for t in body["totals"] for k in ("income", "expenses", "allocations"))

    def test_open_month_fills_the_gap_with_the_budget(
        self, budget_client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        import routers.budget as budget_router

        monkeypatch.setattr(budget_router, "_today", lambda: datetime.date(2024, 1, 15))
        window = "from_date=2024-01-01&to_date=2024-02-01"
        body = self._series(budget_client, window)
        envelopes = {e["account"]: e for e in self._envelopes(body)}

        # Restaurant: 500 budgeted, less posted — the rest is still expected.
        food = envelopes["Expenses:Food:Restaurant"]
        assert food["allocated"][0] == 500.0
        assert 0 < food["value"][0] < 500.0
        assert food["unposted"][0] == pytest.approx(500.0 - food["value"][0])
        # Rent was paid in full; unbudgeted activity has no budget to fill.
        assert envelopes["Expenses:Rent"]["unposted"][0] == 0.0
        assert all(e["unposted"][0] == 0.0 for e in envelopes.values() if e["allocated"][0] == 0.0)
        # The forecast of every envelope is the larger of budget and posted.
        for e in envelopes.values():
            assert e["value"][0] + e["unposted"][0] == pytest.approx(
                max(e["allocated"][0], e["value"][0])
            )
        # Section totals are the sum of their envelopes.
        for section in body["sections"]:
            assert body["totals"][0][section["key"]]["unposted"] == pytest.approx(
                sum(g["unposted"][0] for g in section["groups"])
            )

        # Turning planned off uncovers the 100.00 the planned lunch had covered.
        actual = self._series(budget_client, window + "&view_mode=actual")
        actual_food = next(
            e for e in self._envelopes(actual) if e["account"] == "Expenses:Food:Restaurant"
        )
        assert actual_food["unposted"][0] == pytest.approx(food["unposted"][0] + 100.0)

    def test_a_budget_follows_only_an_account_filter(
        self, budget_client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        import routers.budget as budget_router

        monkeypatch.setattr(budget_router, "_today", lambda: datetime.date(2024, 1, 15))
        window = "from_date=2024-01-01&to_date=2024-02-01"

        rent = self._series(budget_client, window + "&account=Expenses:Rent")
        assert rent["budget_applies"] is True
        kept = {e["account"] for e in self._envelopes(rent) if e["allocated"][0] != 0.0}
        assert kept == {"Expenses:Rent"}
        assert rent["totals"][0]["expenses"]["allocated"] == 3000.0

        # A payee has no budget: nothing budgeted, nothing left to post.
        by_payee = self._series(budget_client, window + "&payee=Bistro")
        assert by_payee["budget_applies"] is False
        assert all(
            e["allocated"][0] == 0.0 and e["unposted"][0] == 0.0
            for e in self._envelopes(by_payee)
        )
