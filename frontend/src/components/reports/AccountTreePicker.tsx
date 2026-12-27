import { useEffect, useMemo, useRef, useState } from "react";
import {
  checkState,
  compactSelection,
  filterTree,
  selectionSummary,
  subtreeNames,
  toggleAccount,
  toggleSubtree,
  type AccountTreeNode,
} from "../../utils/accountSelection";

interface Row {
  node: AccountTreeNode;
  depth: number;
  expanded: boolean;
}

function flatten(
  nodes: AccountTreeNode[],
  isExpanded: (name: string) => boolean,
  depth = 0,
  out: Row[] = [],
): Row[] {
  for (const node of nodes) {
    const expanded = node.children.length > 0 && isExpanded(node.name);
    out.push({ node, depth, expanded });
    if (expanded) flatten(node.children, isExpanded, depth + 1, out);
  }
  return out;
}

/** Roots, plus every branch that holds part of the selection — so reopening
 *  the picker shows what is checked without hunting for it. */
function initialExpanded(
  tree: AccountTreeNode[],
  selected: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  const walk = (nodes: AccountTreeNode[], depth: number) => {
    for (const node of nodes) {
      if (!node.children.length) continue;
      if (depth === 0 || checkState(node, selected) === "some") out.add(node.name);
      walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return out;
}

/**
 * Multi-select over the account tree.
 *
 * Clicking an account takes it **with its children** — the common ask, so it
 * is the plain gesture; ⌥-click flips that one account alone. A parent's box
 * is tri-state: full, partial, empty.
 */
export default function AccountTreePicker({
  tree,
  selected,
  onChange,
}: {
  tree: AccountTreeNode[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const scopes = useMemo(() => compactSelection(tree, selected), [tree, selected]);
  const searching = search.trim() !== "";
  const visible = useMemo(() => filterTree(tree, search), [tree, search]);
  // A search shows every match, so its branches are all open.
  const rows = flatten(visible, (name) => searching || expanded.has(name));

  function openPicker() {
    setSearch("");
    setExpanded(initialExpanded(tree, selected));
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    // The chart sits at the end of the page, so the panel would open half
    // below the fold: bring it into view before focusing the search.
    panelRef.current?.scrollIntoView({ block: "nearest" });
    searchRef.current?.focus({ preventScroll: true });
    function handleClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  function setBranchOpen(name: string, isOpen: boolean) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (isOpen) next.add(name);
      else next.delete(name);
      return next;
    });
  }

  function focusItem(index: number) {
    const items = listRef.current?.querySelectorAll<HTMLButtonElement>(
      ".account-picker-item",
    );
    if (!items?.length) return;
    items[Math.max(0, Math.min(index, items.length - 1))].focus();
  }

  function handleItemKey(e: React.KeyboardEvent, index: number, row: Row) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusItem(index + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (index === 0) searchRef.current?.focus();
      else focusItem(index - 1);
    } else if (e.key === "ArrowRight" && row.node.children.length && !row.expanded) {
      e.preventDefault();
      setBranchOpen(row.node.name, true);
    } else if (e.key === "ArrowLeft" && row.expanded && !searching) {
      e.preventDefault();
      setBranchOpen(row.node.name, false);
    }
  }

  return (
    <div className="account-picker" ref={rootRef}>
      <button
        type="button"
        className={`report-select account-picker-trigger${scopes.length ? "" : " empty"}`}
        aria-haspopup="tree"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPicker())}
      >
        <span className="account-picker-summary">{selectionSummary(scopes)}</span>
        <span className="account-picker-caret" aria-hidden>▾</span>
      </button>

      {open && (
        <div className="account-picker-panel" ref={panelRef}>
          <input
            ref={searchRef}
            className="filter-search-input"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                focusItem(0);
              }
            }}
            placeholder="Search accounts…"
            aria-label="Search accounts"
          />
          <div className="account-picker-list" role="tree" aria-multiselectable ref={listRef}>
            {rows.length === 0 && <div className="filter-dropdown-empty">No matches</div>}
            {rows.map((row, index) => {
              const { node, depth } = row;
              const state = checkState(node, selected);
              const hasChildren = node.children.length > 0;
              return (
                <div
                  key={node.name}
                  className="account-picker-row"
                  style={{ paddingLeft: 4 + depth * 16 }}
                  role="treeitem"
                  aria-level={depth + 1}
                  aria-selected={state !== "none"}
                  aria-expanded={hasChildren ? row.expanded : undefined}
                >
                  {hasChildren ? (
                    <button
                      type="button"
                      className="account-picker-chevron"
                      tabIndex={-1}
                      disabled={searching}
                      aria-label={`${row.expanded ? "Collapse" : "Expand"} ${node.name}`}
                      onClick={() => setBranchOpen(node.name, !row.expanded)}
                    >
                      {row.expanded ? "▾" : "▸"}
                    </button>
                  ) : (
                    <span className="account-picker-chevron" aria-hidden />
                  )}
                  <button
                    type="button"
                    className={`account-picker-item${state !== "none" ? " active" : ""}`}
                    title={
                      hasChildren
                        ? `${node.name} — click: with its children · ⌥-click: this account only`
                        : node.name
                    }
                    onClick={(e) =>
                      onChange(
                        e.altKey
                          ? toggleAccount(selected, node.name)
                          : toggleSubtree(selected, node),
                      )
                    }
                    onKeyDown={(e) => handleItemKey(e, index, row)}
                  >
                    <span
                      className={`filter-check${
                        state === "all" ? " checked" : state === "some" ? " partial" : ""
                      }`}
                    />
                    <span className="account-picker-label">{node.label}</span>
                    {hasChildren && (
                      <span className="account-picker-count">
                        +{subtreeNames(node).length - 1}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="account-picker-footer">
            <span>Click: with children · ⌥-click: that account only</span>
            <button
              type="button"
              className="filter-clear-all"
              disabled={selected.size === 0}
              onClick={() => onChange(new Set())}
            >
              Clear
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
