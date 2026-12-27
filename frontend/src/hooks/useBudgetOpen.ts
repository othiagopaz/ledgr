import { useCallback, useMemo } from "react";
import { useAppStore } from "../stores/appStore";
import { defaultOpenAccounts } from "../utils/budgetSeries";
import type { BudgetSeriesResponse } from "../types";

/**
 * Which accounts of the budget charts are opened into the ones beneath them.
 * The flow and the grid ask the same question and get the same answer: a
 * click in one opens the account in the other.
 */
export function useBudgetOpen(series: BudgetSeriesResponse) {
  const mode = useAppStore((s) => s.budgetReportExpandMode);
  const expanded = useAppStore((s) => s.budgetReportExpanded);
  const setOpen = useAppStore((s) => s.setBudgetReportOpen);
  const defaults = useMemo(() => defaultOpenAccounts(series), [series]);

  const isOpen = useCallback(
    (account: string) =>
      expanded[account] ?? (mode === "all" ? true : mode === "none" ? false : defaults.has(account)),
    [expanded, mode, defaults],
  );
  const toggle = useCallback(
    (account: string) => setOpen(account, !isOpen(account)),
    [setOpen, isOpen],
  );
  return { isOpen, toggle };
}
