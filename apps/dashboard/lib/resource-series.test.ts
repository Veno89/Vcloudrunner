import { describe, expect, it } from 'vitest';

import { buildSeries, niceTop } from './resource-series';

const minutes = (value: number) => value * 60_000;

describe('resource series', () => {
  it('uses round scale ends', () => {
    expect([0.4, 3, 7, 42, 180].map(niceTop)).toEqual([0.5, 5, 10, 50, 200]);
    expect(niceTop(150 * 1024 ** 2)).toBe(200 * 1024 ** 2);
    expect(niceTop(0)).toBe(1);
  });

  it('breaks the line where nothing was measured', () => {
    const series = buildSeries([0, 5, 10, 60, 65].map((at) => ({ at: minutes(at), value: 10 })), { width: 100, height: 20 });
    expect(series.segments).toHaveLength(2);
    expect(series.points.map((point) => Math.round(point.x))).toEqual([0, 8, 15, 92, 100]);
  });

  it('leaves out unknown values and keeps a minimum scale', () => {
    const series = buildSeries([{ at: 0, value: null }, { at: minutes(5), value: 0.2 }], { width: 100, height: 20, minimumTop: 5 });
    expect(series.points).toHaveLength(1);
    expect(series.top).toBe(5);
  });
});
