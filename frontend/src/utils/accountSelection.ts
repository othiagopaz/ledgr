/**
 * Selecting several accounts out of the account tree — the logic behind the
 * Account Balance chart's picker.
 *
 * The selection is a plain set of account names, each standing for that
 * account's *own* postings.  "An account and its children" is therefore just
 * the account plus every descendant in the set, which is what makes a parent's
 * checkbox tri-state.  `compactSelection` folds fully-selected branches back
 * into one `subtree` scope, so the request (and the chart legend) carries
 * "Assets:Bank + children" rather than a dozen names.
 */

import type { AccountScope } from "../types";

export interface AccountTreeNode {
  /** Full account name — `Assets:Bank:Checking`. */
  name: string;
  /** Last segment — `Checking`. */
  label: string;
  children: AccountTreeNode[];
}

export type CheckState = "all" | "some" | "none";

/** Build the tree from flat names. Ancestors missing from the list (a closed
 *  parent of a live account) are synthesised so every name has a place. */
export function buildAccountTree(names: string[]): AccountTreeNode[] {
  const roots: AccountTreeNode[] = [];
  const byName = new Map<string, AccountTreeNode>();
  const ensure = (name: string): AccountTreeNode => {
    const hit = byName.get(name);
    if (hit) return hit;
    const cut = name.lastIndexOf(":");
    const node: AccountTreeNode = { name, label: name.slice(cut + 1), children: [] };
    byName.set(name, node);
    if (cut === -1) roots.push(node);
    else ensure(name.slice(0, cut)).children.push(node);
    return node;
  };
  for (const name of [...names].sort()) if (name) ensure(name);
  return roots;
}

/** The node's own name followed by every descendant's. */
export function subtreeNames(node: AccountTreeNode): string[] {
  const out = [node.name];
  for (const child of node.children) out.push(...subtreeNames(child));
  return out;
}

export function findNode(
  nodes: AccountTreeNode[],
  name: string,
): AccountTreeNode | null {
  for (const node of nodes) {
    if (node.name === name) return node;
    if (name.startsWith(node.name + ":")) return findNode(node.children, name);
  }
  return null;
}

/** `all` — the account and every descendant; `some` — part of the branch. */
export function checkState(
  node: AccountTreeNode,
  selected: ReadonlySet<string>,
): CheckState {
  const names = subtreeNames(node);
  const count = names.reduce((n, name) => n + (selected.has(name) ? 1 : 0), 0);
  if (count === 0) return "none";
  return count === names.length ? "all" : "some";
}

/** Toggle an account together with its children: a fully-selected branch is
 *  cleared, anything less is completed. */
export function toggleSubtree(
  selected: ReadonlySet<string>,
  node: AccountTreeNode,
): Set<string> {
  const next = new Set(selected);
  const names = subtreeNames(node);
  if (checkState(node, selected) === "all") for (const n of names) next.delete(n);
  else for (const n of names) next.add(n);
  return next;
}

/** Toggle one account alone, leaving its children as they are. */
export function toggleAccount(
  selected: ReadonlySet<string>,
  name: string,
): Set<string> {
  const next = new Set(selected);
  if (!next.delete(name)) next.add(name);
  return next;
}

/** Fold the selection into the fewest scopes: a branch selected in full is one
 *  `subtree` scope, anything else is listed account by account. */
export function compactSelection(
  tree: AccountTreeNode[],
  selected: ReadonlySet<string>,
): AccountScope[] {
  const out: AccountScope[] = [];
  const walk = (nodes: AccountTreeNode[]) => {
    for (const node of nodes) {
      const state = checkState(node, selected);
      if (state === "none") continue;
      if (state === "all") {
        out.push({ account: node.name, subtree: node.children.length > 0 });
        continue;
      }
      if (selected.has(node.name)) out.push({ account: node.name, subtree: false });
      walk(node.children);
    }
  };
  walk(tree);
  return out;
}

/** Keep the branches that match `query`. A matching account keeps its whole
 *  branch (so its children stay pickable); a non-matching one survives only as
 *  the path to a match further down. */
export function filterTree(
  nodes: AccountTreeNode[],
  query: string,
): AccountTreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const out: AccountTreeNode[] = [];
  for (const node of nodes) {
    if (node.name.toLowerCase().includes(q)) {
      out.push(node);
      continue;
    }
    const children = filterTree(node.children, q);
    if (children.length) out.push({ ...node, children });
  }
  return out;
}

export function scopeLabel(scope: AccountScope): string {
  return scope.subtree ? `${scope.account} + children` : scope.account;
}

/** One-line summary for the picker's button. */
export function selectionSummary(scopes: AccountScope[]): string {
  if (scopes.length === 0) return "Select accounts…";
  if (scopes.length === 1) return scopeLabel(scopes[0]);
  return `${scopes.length} accounts`;
}
