import { describe, it, expect } from 'vitest';
import { columnSides, mergeNetWorth, readableExtent } from './netWorthSeries';

const point = (period: string, assets: number, liabilities: number) => ({
  period,
  assets,
  liabilities,
  net_worth: assets + liabilities,
});

const actual = [
  point('2026-01', 1000, -200),
  point('2026-02', 1200, -150),
  point('2026-03', 1250, -100),
];

describe('mergeNetWorth', () => {
  it('adds planned to assets, liabilities and net worth alike', () => {
    const rows = mergeNetWorth(actual, [point('2026-03', 300, -500)], true);
    expect(rows[2].total).toEqual({ assets: 1550, liabilities: -600, net_worth: 950 });
    expect(rows[2].planned).toEqual({ assets: 300, liabilities: -500, net_worth: -200 });
  });

  it('draws a line solid until planned weighs in, dashed from there', () => {
    const rows = mergeNetWorth(actual, [point('2026-03', 300, -500)], true);
    expect(rows.map((r) => r.assets)).toEqual([1000, 1200, null]);
    // The dashed stretch starts on the last solid point so the two connect.
    expect(rows.map((r) => r.assets_planned)).toEqual([null, 1200, 1550]);
    expect(rows.map((r) => r.liabilities_planned)).toEqual([null, -150, -600]);
  });

  it('is all solid when nothing is planned', () => {
    const rows = mergeNetWorth(actual, [], true);
    expect(rows.map((r) => r.assets)).toEqual([1000, 1200, 1250]);
    expect(rows.every((r) => r.assets_planned === null)).toBe(true);
    expect(rows.map((r) => r.net_worth)).toEqual([800, 1050, 1150]);
    expect(rows.every((r) => r.net_worth_planned === 0 && !r.net_worth_cut)).toBe(true);
  });

  it('is all dashed when planned starts in the first period', () => {
    const rows = mergeNetWorth(actual, [point('2026-01', 10, 0)], true);
    expect(rows.every((r) => r.assets === null)).toBe(true);
    expect(rows.map((r) => r.assets_planned)).toEqual([1010, 1210, 1260]);
  });

  it('stacks what planned adds on top of the actual net worth column', () => {
    const rows = mergeNetWorth(actual, [point('2026-03', 400, -100)], true);
    expect(rows[1]).toMatchObject({ net_worth: 1050, net_worth_planned: 0, net_worth_cut: false });
    expect(rows[2]).toMatchObject({ net_worth: 1150, net_worth_planned: 300, net_worth_cut: false });
  });

  it('marks the column instead of stacking when planned lowers net worth', () => {
    const rows = mergeNetWorth(actual, [point('2026-03', 0, -500)], true);
    // 1150 actual, 650 with planned: the column is 650, nothing on top.
    expect(rows[2]).toMatchObject({ net_worth: 650, net_worth_planned: 0, net_worth_cut: true });
  });

  it('draws the whole column as planned when it flips sign', () => {
    const rows = mergeNetWorth(actual, [point('2026-03', 0, -2000)], true);
    expect(rows[2]).toMatchObject({ net_worth: 0, net_worth_planned: -850, net_worth_cut: false });
  });

  it('carries the last actual balance into planned-only future periods', () => {
    const rows = mergeNetWorth(actual, [point('2026-05', 100, 0)], true);
    expect(rows.map((r) => r.period)).toEqual([
      '2026-01', '2026-02', '2026-03', '2026-05',
    ]);
    expect(rows[3].total.assets).toBe(1350);
    expect(rows.map((r) => r.assets_planned)).toEqual([null, null, 1250, 1350]);
  });

  it('keeps earlier planned amounts in a period with no planned entry', () => {
    // Planned is cumulative: February has no planned point of its own, but
    // what was planned in January has not gone away.
    const rows = mergeNetWorth(
      actual,
      [point('2026-01', 50, -10), point('2026-03', 80, -10)],
      true,
    );
    expect(rows[1].total.assets).toBe(1250);
    expect(rows[1].total.liabilities).toBe(-160);
    expect(rows[2].total.assets).toBe(1330);
  });

  it('ignores planned altogether when the layer is off', () => {
    const rows = mergeNetWorth(actual, [point('2026-05', 100, 0)], false);
    expect(rows.map((r) => r.period)).toEqual(['2026-01', '2026-02', '2026-03']);
    expect(rows.map((r) => r.assets)).toEqual([1000, 1200, 1250]);
    expect(rows.every((r) => r.assets_planned === null)).toBe(true);
  });
});

describe('readableExtent', () => {
  it('fits the series instead of stretching down to zero', () => {
    expect(readableExtent([143_000, 250_000, 371_000])).toEqual([143_000, 371_000]);
  });

  it('keeps zero as the baseline when the series comes close to it', () => {
    expect(readableExtent([10_000, 80_000, 143_000])).toEqual([0, 143_000]);
    expect(readableExtent([-400_000, -90_000])).toEqual([-400_000, 0]);
  });

  it('leaves a series that crosses zero as it is', () => {
    expect(readableExtent([-408_000, 680_000])).toEqual([-408_000, 680_000]);
  });

  it('does not let a wobble fill the chart', () => {
    // ±0.5% around 200k keeps a band of a fifth of its size around it.
    expect(readableExtent([199_000, 201_000])).toEqual([179_900, 220_100]);
  });

  it('gives a flat series a band, and no data an empty extent', () => {
    expect(readableExtent([500, 500])).toEqual([450, 550]);
    expect(readableExtent([])).toEqual([]);
  });
});

describe('columnSides', () => {
  it('shows both sides when both carry weight', () => {
    expect(columnSides([-40_000, 20_000, 90_000])).toEqual({ negative: true, positive: true });
  });

  it('drops a side too small to see against the other', () => {
    expect(columnSides([-300, 12_000, 143_000])).toEqual({ negative: false, positive: true });
    expect(columnSides([-90_000, -40_000, 150])).toEqual({ negative: true, positive: false });
  });

  it('handles one-sided and empty data', () => {
    expect(columnSides([10, 20])).toEqual({ negative: false, positive: true });
    expect(columnSides([-10, -20])).toEqual({ negative: true, positive: false });
    expect(columnSides([])).toEqual({ negative: false, positive: false });
  });
});
