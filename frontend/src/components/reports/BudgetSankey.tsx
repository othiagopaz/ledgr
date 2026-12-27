import { ResponsiveContainer, Sankey, Tooltip } from "recharts";
import type { SankeyLinkProps, SankeyNodeProps } from "recharts";
import { formatAmount, getLocale } from "../../utils/format";
import {
  formatCompact,
  formatShare,
  share,
  type BudgetSankey as SankeyData,
  type SankeyKind,
} from "../../utils/budgetSeries";

interface Props {
  sankey: SankeyData;
  currency: string;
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

/**
 * Where the money came from and where it went, over the whole period (see
 * `buildBudgetSankey`). Sources label on the left, destinations on the right,
 * the three hubs — Available, Expenses, Allocations — beside their own bars.
 */
export default function BudgetSankey({ sankey, currency, asShare }: Props) {
  const locale = getLocale(currency);
  const figure = (value: number) =>
    asShare
      ? formatShare(share(value, sankey.inflow), locale)
      : formatCompact(value, locale);

  const leaves = sankey.nodes.filter((n) => !n.hub && n.kind !== "income" && n.kind !== "withdrawal").length;
  const sources = sankey.nodes.length - leaves - sankey.nodes.filter((n) => n.hub).length;
  const height = Math.max(300, Math.max(leaves, sources) * 30 + 16);

  const renderNode = ({ x, y, width, height: h, index, payload }: SankeyNodeProps) => {
    const node = sankey.nodes[index];
    if (!node) return null;
    const isSource = payload.sourceNodes.length === 0;
    const onLeft = isSource && !node.hub;
    const labelX = onLeft ? x - 8 : x + width + 8;
    return (
      <g>
        <rect
          x={x}
          y={y}
          width={width}
          height={Math.max(h, 1)}
          fill={KIND_COLOR[node.kind]}
          rx={1.5}
        />
        <text
          x={labelX}
          y={y + h / 2}
          textAnchor={onLeft ? "end" : "start"}
          dominantBaseline="central"
          className={node.hub ? "budget-sankey-label hub" : "budget-sankey-label"}
        >
          {node.name}
          <tspan dx={6} className="budget-sankey-figure">
            {figure(Number(payload.value))}
          </tspan>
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
    const source = sankey.nodes[link?.source];
    const target = sankey.nodes[link?.target];
    // A flow takes the colour of its specific end: the source going into the
    // pool, the destination coming out of it.
    const kind = target?.kind === "pool" ? source?.kind : target?.kind;
    const fromOutside = kind === "withdrawal" || (kind === "cash" && target?.kind === "pool");
    return (
      <path
        className="budget-sankey-link"
        d={`M${sourceX},${sourceY} C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`}
        fill="none"
        stroke={KIND_COLOR[kind ?? "pool"]}
        strokeWidth={Math.max(linkWidth, 1)}
        // Money that was not income — a withdrawal, cash drawn down — is
        // marked the way planned is: lighter and dashed.
        strokeDasharray={fromOutside ? "5 4" : undefined}
      />
    );
  };

  return (
    <div className="report-chart">
      <ResponsiveContainer width="100%" height={height}>
        <Sankey
          data={{ nodes: sankey.nodes, links: sankey.links }}
          nodePadding={14}
          nodeWidth={8}
          sort={false}
          margin={{ top: 8, bottom: 8, left: 150, right: 170 }}
          node={renderNode}
          link={renderLink}
        >
          <Tooltip
            content={({ active, payload }) => {
              const item = active ? payload?.[0] : undefined;
              if (!item) return null;
              const value = Number(item.value);
              return (
                <div className="budget-tooltip">
                  <div className="budget-tooltip-title">
                    {String(item.name ?? "").replace(" - ", " → ")}
                  </div>
                  <div className="budget-tooltip-row">
                    <span>{formatAmount(value, currency)}</span>
                    <span>{formatShare(share(value, sankey.inflow), locale)}</span>
                  </div>
                </div>
              );
            }}
          />
        </Sankey>
      </ResponsiveContainer>
    </div>
  );
}
