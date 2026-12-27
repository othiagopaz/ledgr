import { useState, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchAccountNames, fetchAccounts } from "../api/client";
import type { AccountNode, Conversion } from "../types";
import { useAppStore } from "../stores/appStore";
import { useCommoditiesUi } from "../stores/commoditiesUiStore";

interface PaletteItem {
  id: string;
  label: string;
  group: string;
  action: () => void;
}

function fuzzyMatch(text: string, query: string): boolean {
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let qi = 0;
  for (let i = 0; i < lower.length && qi < q.length; i++) {
    if (lower[i] === q[qi]) qi++;
  }
  return qi === q.length;
}

export default function CommandPalette() {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const { setCommandPaletteOpen, openTab, toggleTheme, openComposer, requestBudgetNav, tabs, activeTabId } = useAppStore();

  const accountNamesQuery = useQuery({
    queryKey: ["account-names"],
    queryFn: fetchAccountNames,
  });

  const items: PaletteItem[] = [];

  // Accounts
  for (const name of accountNamesQuery.data?.accounts || []) {
    const shortName =
      name.split(":").length > 2
        ? name.split(":").slice(1).join(":")
        : name;
    items.push({
      id: `account:${name}`,
      label: name,
      group: "Accounts",
      action: () => {
        openTab({
          id: `register:${name}`,
          type: "register",
          account: name,
          label: shortName,
        });
        setCommandPaletteOpen(false);
      },
    });
  }

  // Actions — one Composer, opened at the level the user asks for.
  const newActions: { id: string; label: string; open: () => void }[] = [
    { id: "action:new-txn", label: "New", open: () => openComposer() },
    { id: "action:new-split", label: "New — Split (multiple postings)", open: () => openComposer({ initial: 'split' }) },
    { id: "action:new-repeat", label: "New — Repeat (recurring / installments)", open: () => openComposer({ initial: 'repeat' }) },
    // ── FE-writes: commodities ──
    { id: "action:new-commodity", label: "New — Commodity (buy / sell / exchange)", open: () => openComposer({ initial: 'commodity' }) },
    // ── end FE-writes ──
  ];
  for (const a of newActions) {
    items.push({
      id: a.id, label: a.label, group: "Actions",
      action: () => { a.open(); setCommandPaletteOpen(false); },
    });
  }

  items.push({
    id: "action:new-account",
    label: "New Account",
    group: "Actions",
    action: () => {
      useAppStore.getState().openAcctModal();
      setCommandPaletteOpen(false);
    },
  });

  // Only while the Account Balance chart has a selection — a palette entry
  // that can only do nothing is worse than no entry.
  if (useAppStore.getState().balanceChartAccounts.length > 0) {
    items.push({
      id: "action:clear-chart-accounts",
      label: "Clear Chart Accounts (Account Balance)",
      group: "Actions",
      action: () => {
        useAppStore.getState().setBalanceChartAccounts([]);
        setCommandPaletteOpen(false);
      },
    });
  }

  // Account management. Rename and deactivate act on the account the user is
  // looking at (the open register tab), so they only appear when there is one —
  // a palette entry that can only fail is worse than no entry.
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const focusedAccount =
    activeTab?.type === "register" ? activeTab.account || null : null;

  if (focusedAccount) {
    const openAccountModal = async () => {
      // The modal needs the full AccountNode (closed state, children, type),
      // and the palette only has the name — fetch the tree and find it.
      const { accounts } = await fetchAccounts("combined", undefined, true);
      const find = (nodes: AccountNode[]): AccountNode | null => {
        for (const n of nodes) {
          if (n.name === focusedAccount) return n;
          const hit = find(n.children);
          if (hit) return hit;
        }
        return null;
      };
      const node = find(accounts);
      if (node) useAppStore.getState().openAcctModal(node);
      setCommandPaletteOpen(false);
    };

    items.push({
      id: "action:chart-account-balance",
      label: `Chart Balance — ${focusedAccount} + children`,
      group: "Actions",
      action: () => {
        // The chart's selection is a set of names, each its own postings, so
        // "with children" is the account plus everything beneath it.
        const names = accountNamesQuery.data?.accounts || [];
        useAppStore.getState().setBalanceChartAccounts([
          focusedAccount,
          ...names.filter((n) => n.startsWith(focusedAccount + ":")),
        ]);
        openTab({ id: "reports", type: "report", label: "Reports" });
        useCommoditiesUi.getState().setReportsTab("charts");
        setCommandPaletteOpen(false);
      },
    });
    items.push({
      id: "action:rename-account",
      label: `Rename Account — ${focusedAccount}`,
      group: "Actions",
      action: openAccountModal,
    });
    items.push({
      id: "action:deactivate-account",
      label: `Deactivate Account — ${focusedAccount}`,
      group: "Actions",
      action: openAccountModal,
    });
  }

  items.push({
    id: "action:toggle-inactive-accounts",
    label: "Toggle Inactive Accounts",
    group: "Actions",
    action: () => {
      useAppStore.getState().toggleShowClosedAccounts();
      openTab({ id: "accounts", type: "accounts", label: "Accounts & Commodities" });
      setCommandPaletteOpen(false);
    },
  });

  items.push({
    id: "action:toggle-theme",
    label: "Toggle Theme",
    group: "Actions",
    action: () => {
      toggleTheme();
      setCommandPaletteOpen(false);
    },
  });

  items.push({
    id: "action:clear-filters",
    label: "Clear All Filters",
    group: "Actions",
    action: () => {
      useAppStore.getState().clearFilters();
      setCommandPaletteOpen(false);
    },
  });

  items.push({
    id: "action:filter-this-month",
    label: "Filter: This Month",
    group: "Actions",
    action: () => {
      useAppStore.getState().setFilter({ periodPreset: 'this-month' });
      setCommandPaletteOpen(false);
    },
  });

  items.push({
    id: "action:filter-this-year",
    label: "Filter: This Year",
    group: "Actions",
    action: () => {
      useAppStore.getState().setFilter({ periodPreset: 'this-year' });
      setCommandPaletteOpen(false);
    },
  });

  items.push({
    id: "action:filter-ytd",
    label: "Filter: Year to Date",
    group: "Actions",
    action: () => {
      useAppStore.getState().setFilter({ periodPreset: 'ytd' });
      setCommandPaletteOpen(false);
    },
  });

  // Widening to All time is the escape hatch from the default current-year
  // scope, so it needs to be reachable from the palette like every other
  // user-facing action.
  items.push({
    id: "action:filter-all-time",
    label: "Filter: All Time",
    group: "Actions",
    action: () => {
      useAppStore.getState().setFilter({
        periodPreset: null, fromDate: null, toDate: null,
      });
      setCommandPaletteOpen(false);
    },
  });

  // Views
  items.push({
    id: "view:series",
    label: "View Transactions & Schedule",
    group: "Views",
    action: () => {
      openTab({ id: "series", type: "series", label: "Transactions & Schedule" });
      setCommandPaletteOpen(false);
    },
  });

  items.push({
    id: "view:accounts",
    label: "View Accounts",
    group: "Views",
    action: () => {
      openTab({ id: "accounts", type: "accounts", label: "Accounts & Commodities" });
      setCommandPaletteOpen(false);
    },
  });

  items.push({
    id: "view:reports",
    label: "View Reports",
    group: "Views",
    action: () => {
      openTab({ id: "reports", type: "report", label: "Reports" });
      setCommandPaletteOpen(false);
    },
  });

  items.push({
    id: "view:budget",
    label: "Go to Budget",
    group: "Views",
    action: () => {
      openTab({ id: "budget", type: "budget", label: "Budget" });
      setCommandPaletteOpen(false);
    },
  });

  // Budget stepper actions — open the Budget tab, then fire the nav signal
  // BudgetView consumes (it owns the month state).
  function budgetAction(
    id: string,
    label: string,
    nav: 'next-month' | 'prev-month' | 'copy-last-month' | 'add-envelope',
  ) {
    items.push({
      id,
      label,
      group: "Budget",
      action: () => {
        openTab({ id: "budget", type: "budget", label: "Budget" });
        requestBudgetNav(nav);
        setCommandPaletteOpen(false);
      },
    });
  }
  budgetAction("budget:add-envelope", "Budget: Add Envelope", "add-envelope");
  budgetAction("budget:next-month", "Budget: Next Month", "next-month");
  budgetAction("budget:prev-month", "Budget: Previous Month", "prev-month");
  budgetAction("budget:copy-last-month", "Budget: Copy From Last Month", "copy-last-month");
  for (const collapsed of [true, false]) {
    items.push({
      id: collapsed ? "budget:collapse-categories" : "budget:expand-categories",
      label: collapsed ? "Budget: Collapse All Categories" : "Budget: Expand All Categories",
      group: "Budget",
      action: () => {
        openTab({ id: "budget", type: "budget", label: "Budget" });
        useAppStore.getState().setBudgetGroupsCollapsed(collapsed);
        setCommandPaletteOpen(false);
      },
    });
  }

  items.push({
    id: "view:dashboard",
    label: "View Dashboard",
    group: "Views",
    action: () => {
      openTab({ id: "dashboard", type: "dashboard", label: "Dashboard" });
      setCommandPaletteOpen(false);
    },
  });

  // ── FE-reads: commodities ──
  // Conversion lens (PLAN-commodities-ux §3.1). Mirrors the "Filter: …" entries.
  const lenses: { id: string; label: string; value: Conversion }[] = [
    { id: "action:value-units", label: "Value: Units", value: "units" },
    { id: "action:value-at-cost", label: "Value: At cost", value: "at_cost" },
    { id: "action:value-at-market", label: "Value: At market", value: "at_value" },
  ];
  for (const lens of lenses) {
    items.push({
      id: lens.id,
      label: lens.label,
      group: "Actions",
      action: () => {
        useAppStore.getState().setConversion(lens.value);
        setCommandPaletteOpen(false);
      },
    });
  }

  // Holdings lives inside Reports; Commodities inside Accounts. The sub-tab is
  // state in the commodities UI store, so the palette sets it and opens the tab.
  items.push({
    id: "view:holdings",
    label: "View Holdings",
    group: "Views",
    action: () => {
      openTab({ id: "reports", type: "report", label: "Reports" });
      useCommoditiesUi.getState().setReportsTab("holdings");
      setCommandPaletteOpen(false);
    },
  });
  // Reports → Charts, the budget block, and its display choices (store state,
  // so they apply whether or not the tab is mounted yet).
  const budgetCharts = (id: string, label: string, apply?: () => void) =>
    items.push({
      id,
      label,
      group: id.startsWith("view:") ? "Views" : "Actions",
      action: () => {
        apply?.();
        openTab({ id: "reports", type: "report", label: "Reports" });
        useCommoditiesUi.getState().setReportsTab("charts");
        setCommandPaletteOpen(false);
      },
    });
  budgetCharts("view:budget-charts", "View Budget Charts (Month by Month)");
  const budgetUi = useAppStore.getState();
  const bases = [
    ["posted", "Budget Charts: Show Posted (Transactions Only)"],
    ["forecast", "Budget Charts: Show Forecast (Posted + Unposted Budget)"],
    ["budget", "Budget Charts: Show Budget (The Plan Alone)"],
  ] as const;
  for (const [basis, label] of bases) {
    if (budgetUi.budgetReportBasis === basis) continue;
    budgetCharts(`budget-charts:${basis}`, label, () =>
      useAppStore.getState().setBudgetReportBasis(basis),
    );
  }
  if (budgetUi.budgetReportShare) {
    budgetCharts("budget-charts:amounts", "Budget Charts: Show Amounts", () =>
      useAppStore.getState().setBudgetReportShare(false),
    );
  } else {
    budgetCharts("budget-charts:share", "Budget Charts: Show % of Spending", () =>
      useAppStore.getState().setBudgetReportShare(true),
    );
  }
  budgetCharts("budget-charts:expand", "Budget Charts: Expand All Sub-accounts", () =>
    useAppStore.getState().setBudgetReportExpandMode("all"),
  );
  budgetCharts("budget-charts:collapse", "Budget Charts: Collapse All Sub-accounts", () =>
    useAppStore.getState().setBudgetReportExpandMode("none"),
  );
  budgetCharts("budget-charts:reset", "Budget Charts: Reset Open Accounts (Flow and Grid)", () =>
    useAppStore.getState().setBudgetReportExpandMode("auto"),
  );

  items.push({
    id: "view:commodities",
    label: "View Commodities",
    group: "Views",
    action: () => {
      openTab({ id: "accounts", type: "accounts", label: "Accounts & Commodities" });
      useCommoditiesUi.getState().setAccountsTab("commodities");
      setCommandPaletteOpen(false);
    },
  });
  items.push({
    id: "action:new-commodity",
    label: "New Commodity",
    group: "Actions",
    action: () => {
      openTab({ id: "accounts", type: "accounts", label: "Accounts & Commodities" });
      useCommoditiesUi.getState().setAccountsTab("commodities");
      useCommoditiesUi.getState().openCommodityModal();
      setCommandPaletteOpen(false);
    },
  });
  items.push({
    id: "action:update-price",
    label: "Update Price",
    group: "Actions",
    action: () => {
      openTab({ id: "accounts", type: "accounts", label: "Accounts & Commodities" });
      useCommoditiesUi.getState().setAccountsTab("commodities");
      useCommoditiesUi.getState().openPriceModal();
      setCommandPaletteOpen(false);
    },
  });
  // ── end FE-reads ──

  const filtered = query
    ? items.filter((item) => fuzzyMatch(item.label, query))
    : items;

  // Group results
  const groups = new Map<string, PaletteItem[]>();
  for (const item of filtered.slice(0, 50)) {
    const list = groups.get(item.group) || [];
    list.push(item);
    groups.set(item.group, list);
  }

  const flatFiltered = filtered.slice(0, 50);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, flatFiltered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && flatFiltered[activeIdx]) {
      e.preventDefault();
      flatFiltered[activeIdx].action();
    } else if (e.key === "Escape") {
      setCommandPaletteOpen(false);
    }
  }

  return (
    <div
      className="command-palette-overlay"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div className="command-palette" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="command-palette-input"
          placeholder="Search accounts, actions..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="command-palette-results">
          {Array.from(groups.entries()).map(([group, groupItems]) => (
            <div key={group} className="command-palette-group">
              <div className="command-palette-group-label">{group}</div>
              {groupItems.map((item) => {
                const idx = flatFiltered.indexOf(item);
                return (
                  <div
                    key={item.id}
                    className={`command-palette-item${idx === activeIdx ? " active" : ""}`}
                    onClick={() => item.action()}
                    onMouseEnter={() => setActiveIdx(idx)}
                  >
                    {item.label}
                  </div>
                );
              })}
            </div>
          ))}
          {flatFiltered.length === 0 && (
            <div style={{ padding: "12px 16px", color: "var(--text-muted)", fontSize: 13 }}>
              No results
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
