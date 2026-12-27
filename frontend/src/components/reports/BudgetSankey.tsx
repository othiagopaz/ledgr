import { useMemo, useState } from "react";
import { ResponsiveContainer, Sankey, Tooltip } from "recharts";
import type { SankeyLinkProps, SankeyNodeProps } from "recharts";
import { useAppStore } from "../../stores/appStore";
import { useBudgetOpen } from "../../hooks/useBudgetOpen";
import { formatAmount, getLocale } from "../../utils/format";
import { periodToDateRange } from "../../utils/dateUtils";
import {
  classifyFlows,
  drawBudgetSankey,
  formatCompact,
  formatShare,
  sankeyPath,
  share,
  type BudgetSankeyNode,
  type SankeyKind,
} from "../../utils/budgetSeries";
import type { BudgetBasis, BudgetSeriesResponse } from "../../types";

interface Props {
  series: BudgetSeriesResponse;
  /** Posted, forecast or the budget alone — see `BudgetBasis`. */
  basis: BudgetBasis;
  /** Label flows by their share of everything that came in, not by amount. */
  asShare: boolean;
}

const KIND_COLOR: Record<SankeyKind, string> = {
  income: "var(--midnight-600)",
  withdrawal: "var(--midnight-400)",
  cash: "var(--color-text-tertiary)",
  pool: "var(--midnight-800)",
  expenses: "var(--midnight-800)",
  allocations: "var(--midnight-400)",
};

const MARGIN = { left: 176, right: 170 };
const NODE_WIDTH = 8;
/** Room a hub's label needs beside its bar before the next column begins. */
const LABEL_ROOM = 130;

/** What the pointer is on: a node, or a flow between two. */
type Hover = { node: number } | { link: number } | null;

/** More than half of the figure is of this kind: the node is drawn as it. */
function styleOf(node: BudgetSankeyNode | undefined): "unposted" | "planned" | "" {
  const layers = node?.layers;
  if (!layers || layers.total === 0) return "";
  if (Math.abs(layers.unposted) > Math.abs(layers.total) / 2) return "unposted";
  if (Math.abs(layers.planned + layers.unposted) > Math.abs(layers.total) / 2) return "planned";
  return "";
}

/**
 * Where the money came from and where it went, over the whole period (see
 * `classifyFlows` and `drawBudgetSankey`) — and as deep as the reader wants: a click on an
 * account opens it into the accounts beneath it, another closes it; a click
 * on an account with nothing beneath it lists its transactions. Pointing at
 * anything lights its money's path and dims the rest.
 *
 * Sources label on the left, destinations on the right, whatever passes money
 * on — Available, Expenses, Allocations, an opened account — beside its own
 * bar, or above it when the columns are too close for that.
 */
export default function BudgetSankey({ series, basis, asShare }: Props) {
  const currency = series.operating_currency;
  const locale = getLocale(currency);
  const { isOpen, toggle } = useBudgetOpen(series);
  const openDrill = useAppStore((s) => s.openDrill);
  // Classified once per period and basis; only the drawing follows the clicks.
  const flows = useMemo(() => classifyFlows(series, basis), [series, basis]);
  const sankey = useMemo(() => drawBudgetSankey(flows, isOpen), [flows, isOpen]);
  const data = useMemo(() => ({ nodes: sankey.nodes, links: sankey.links }), [sankey]);

  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<Hover>(null);

  const figure = (value: number) =>
    asShare ? formatShare(share(value, sankey.inflow), locale) : formatCompact(value, locale);

  const { values, parents, firstColumn, lastColumn } = useMemo(() => {
    const into = sankey.nodes.map(() => 0);
    const outOf = sankey.nodes.map(() => 0);
    const feeds = sankey.nodes.map(() => false);
    const fed = sankey.nodes.map(() => false);
    for (const l of sankey.links) {
      outOf[l.source] += l.value;
      into[l.target] += l.value;
      feeds[l.source] = true;
      fed[l.target] = true;
    }
    const pool = sankey.nodes.findIndex((n) => n.kind === "pool");
    // What a node is a part of: the node it flows from — or, on the income
    // side, the one it flows into.
    const parents = sankey.nodes.map((_, i) => {
      if (i === pool) return -1;
      const down = sankey.links.find((l) => l.target === i);
      const up = sankey.links.find((l) => l.source === i);
      return down ? down.source : up ? up.target : -1;
    });
    return {
      values: sankey.nodes.map((_, i) => Math.max(into[i], outOf[i])),
      parents,
      firstColumn: fed.filter((f) => !f).length,
      lastColumn: feeds.filter((f) => !f).length,
    };
  }, [sankey]);

  // The lit path: of the node pointed at, or of a flow's outer end.
  const lit = useMemo(() => {
    if (!hover) return null;
    if ("node" in hover) return sankey.nodes[hover.node] ? sankeyPath(sankey, hover.node) : null;
    const link = sankey.links[hover.link];
    if (!link) return null;
    const towardsPool = parents[link.source] === link.target;
    return sankeyPath(sankey, towardsPool ? link.source : link.target);
  }, [hover, sankey, parents]);

  // Beside its bar a hub's label runs into the next column when they are
  // close; then it sits above the bar, name over figure, which needs more air.
  const gap = (width - MARGIN.left - MARGIN.right - NODE_WIDTH) / Math.max(sankey.columns - 1, 1);
  const labelsAbove = width > 0 && gap < LABEL_ROOM;
  const padding = labelsAbove ? 34 : 14;
  const height = Math.max(300, Math.max(firstColumn, lastColumn) * (16 + padding) + 16);

  const period = () => ({
    fromDate: periodToDateRange(series.months[0]).from_date,
    toDate: periodToDateRange(series.months[series.months.length - 1]).to_date,
  });
  /** What a click on the node does, if anything. */
  const actionOf = (node: BudgetSankeyNode): { hint: string; run: () => void } | null => {
    const account = node.account;
    if (!account) return null;
    if (node.openable) {
      return {
        hint: node.open ? "Click to close" : "Click to open",
        run: () => {
          setHover(null);
          toggle(node.openKey ?? account);
        },
      };
    }
    // Only transactions can be listed; a figure that is budget alone has none.
    const posted = node.layers ? node.layers.total - node.layers.unposted : 1;
    if (basis === "budget" || posted === 0) return null;
    return {
      hint: "Click for its transactions",
      run: () =>
        openDrill({
          account,
          ...period(),
          label: account.split(":").slice(1).join(":"),
        }),
    };
  };

  const renderNode = ({ x, y, width: w, height: h, index, payload }: SankeyNodeProps) => {
    const node = sankey.nodes[index];
    if (!node) return <g />;
    const isSource = payload.sourceNodes.length === 0;
    const onLeft = isSource && !node.hub;
    const above = labelsAbove && !!node.hub;
    const labelX = above ? x + w / 2 : onLeft ? x - 8 : x + w + 8;
    const action = actionOf(node);
    const style = styleOf(node);
    const color = KIND_COLOR[node.kind];
    const classes = [
      "budget-sankey-node",
      action ? "action" : "",
      lit && !lit.has(index) ? "dim" : "",
    ];
    // Which way the node opens: income to the left, the rest to the right.
    const mark = !node.openable ? "" : node.open ? "–" : "+";
    return (
      <g
        className={classes.filter(Boolean).join(" ")}
        onMouseEnter={() => setHover({ node: index })}
        onMouseLeave={() => setHover(null)}
        onClick={action?.run}
        {...(action
          ? {
              role: "button",
              tabIndex: 0,
              "aria-label": `${node.name}: ${action.hint.toLowerCase()}`,
              ...(node.openable ? { "aria-expanded": !!node.open } : {}),
              onKeyDown: (e: React.KeyboardEvent) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                action.run();
              },
            }
          : {})}
      >
        {/* A wider target than the bar itself. */}
        <rect x={x - 6} y={y - 3} width={w + 12} height={Math.max(h, 1) + 6} fill="transparent" />
        <rect
          x={x}
          y={y}
          width={w}
          height={Math.max(h, 1)}
          rx={1.5}
          fill={color}
          // Mostly budget with nothing behind it: hollow and dotted, as in
          // the columns and the grid. Mostly planned: lighter and dashed.
          fillOpacity={style === "unposted" ? 0.08 : style === "planned" ? 0.35 : 1}
          stroke={style ? color : undefined}
          strokeDasharray={style === "unposted" ? "1 3" : style === "planned" ? "4 3" : undefined}
        />
        <text
          x={labelX}
          y={above ? y - 22 : y + h / 2}
          textAnchor={above ? "middle" : onLeft ? "end" : "start"}
          dominantBaseline="central"
          className={node.hub ? "budget-sankey-label hub" : "budget-sankey-label"}
        >
          {node.name}
          {above && mark && (
            <tspan dx={5} className="budget-sankey-mark">
              {mark}
            </tspan>
          )}
          <tspan
            className="budget-sankey-figure"
            {...(above ? { x: labelX, dy: 13 } : { dx: 6 })}
          >
            {figure(Number(payload.value))}
          </tspan>
          {!above && mark && (
            <tspan dx={6} className="budget-sankey-mark">
              {mark}
            </tspan>
          )}
        </text>
      </g>
    );
  };

  const renderLink = ({
    sourceX,
    targetX,
    sourceY,
    targetY,
    sourceControlX,
    targetControlX,
    linkWidth,
    index,
  }: SankeyLinkProps) => {
    const link = sankey.links[index];
    if (!link) return <g />;
    const source = sankey.nodes[link.source];
    const target = sankey.nodes[link.target];
    // A flow takes the colour and the style of its specific end: the source
    // going into the pool, the destination coming out of it.
    const towardsPool = parents[link.source] === link.target;
    const end = towardsPool ? source : target;
    const kind = end?.kind ?? "pool";
    const fromOutside = kind === "withdrawal" || (kind === "cash" && towardsPool);
    const style = styleOf(end);
    const classes = [
      "budget-sankey-link",
      style,
      lit ? (lit.has(link.source) && lit.has(link.target) ? "lit" : "dim") : "",
    ];
    return (
      <path
        className={classes.filter(Boolean).join(" ")}
        d={`M${sourceX},${sourceY} C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`}
        fill="none"
        stroke={KIND_COLOR[kind]}
        strokeWidth={Math.max(linkWidth, 1)}
        // Money that was not income — a withdrawal, cash drawn down — is
        // dashed. Planned and not-yet-posted money is only paler (see the
        // stylesheet): its bar carries the dashes, a band of them is noise.
        strokeDasharray={fromOutside ? "5 4" : undefined}
        onMouseEnter={() => setHover({ link: index })}
        onMouseLeave={() => setHover(null)}
      />
    );
  };

  /** Rows of a tooltip: the amount and what it is a share of. */
  const shares = (value: number, parent: number) => (
    <>
      <div className="budget-tooltip-row">
        <span>{formatAmount(value, currency)}</span>
        <span>{formatShare(share(value, sankey.inflow), locale)} of all</span>
      </div>
      {parent >= 0 && sankey.nodes[parent].kind !== "pool" && (
        <div className="budget-tooltip-row sub">
          <span>of {sankey.nodes[parent].name}</span>
          <span>{formatShare(share(value, values[parent]), locale)}</span>
        </div>
      )}
    </>
  );

  const tooltip = () => {
    if (!hover) return null;
    if ("link" in hover) {
      const link = sankey.links[hover.link];
      if (!link) return null;
      const towardsPool = parents[link.source] === link.target;
      return (
        <div className="budget-tooltip">
          <div className="budget-tooltip-title">
            {sankey.nodes[link.source].name} → {sankey.nodes[link.target].name}
          </div>
          {shares(link.value, towardsPool ? link.target : link.source)}
        </div>
      );
    }
    const node = sankey.nodes[hover.node];
    if (!node) return null;
    const layers = node.layers;
    const action = actionOf(node);
    return (
      <div className="budget-tooltip">
        <div className="budget-tooltip-title">
          {node.kind === "withdrawal" && "From "}
          {node.account ? node.account.split(":").slice(1).join(" › ") : node.name}
        </div>
        {shares(values[hover.node], parents[hover.node])}
        {layers && layers.planned !== 0 && (
          <div className="budget-tooltip-row sub">
            <span>planned</span>
            <span>{formatAmount(layers.planned, currency)}</span>
          </div>
        )}
        {layers && layers.unposted !== 0 && (
          <div className="budget-tooltip-row sub">
            <span>budgeted, not posted</span>
            <span>{formatAmount(layers.unposted, currency)}</span>
          </div>
        )}
        {action && <div className="budget-tooltip-hint">{action.hint}</div>}
      </div>
    );
  };

  return (
    <div className="report-chart">
      <ResponsiveContainer width="100%" height={height} onResize={(w) => setWidth(w)}>
        <Sankey
          data={data}
          nodePadding={padding}
          nodeWidth={NODE_WIDTH}
          sort={false}
          margin={{ top: labelsAbove ? 34 : 8, bottom: 8, ...MARGIN }}
          node={renderNode}
          link={renderLink}
        >
          <Tooltip content={tooltip} />
        </Sankey>
      </ResponsiveContainer>
    </div>
  );
}
