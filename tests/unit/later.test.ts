import { describe, expect, it } from 'vitest';
import { laterWind } from '../../src/panels/later';
import type { TableSeries } from '../../src/panels/table-model';

const HOUR = 3600;
const kt = (v: number) => v / 1.943844;
const T0 = Date.parse('2026-12-23T00:00:00Z') / 1000;
type Row = [wind: number | null, gust: number | null, dir: number | null];
/** One row an hour, in knots. */
const series = (rows: Row[]): TableSeries => {
  const col = (k: 0 | 1 | 2) => rows.map((r) => (r[k] === null ? null : k === 2 ? r[k] : kt(r[k]!)));
  return { time: rows.map((_, i) => T0 + i * HOUR), wind: col(0), gust: col(1), dir: col(2) } as TableSeries;
};
const steady: Row = [12, 17, 260];

describe('the wind three hours from now', () => {
  it('is the hour three steps after the one on the tile', () => {
    expect(laterWind(series([steady, steady, steady, steady, [13, 18, 265]]), 1)).toMatchObject({ t: T0 + 4 * HOUR, wind: kt(13), gust: kt(18), dir: 265, change: { wind: false, gust: false, dir: false }, peak: null });
  });
  it('marks what changes by a lot: the wind from 5 kt, the gusts from 7 kt, the direction from 45°', () => {
    const to = (r: Row) => laterWind(series([steady, steady, steady, r]), 0)!.change;
    expect(to([16, 23, 300])).toEqual({ wind: false, gust: false, dir: false });
    expect(to([17.1, 24.1, 306])).toEqual({ wind: true, gust: true, dir: true });
    expect(to([6, 9, 210])).toEqual({ wind: true, gust: true, dir: true });
  });
  it('turns the short way round the compass, and not at all in a wind too light to have a direction', () => {
    expect(laterWind(series([[12, 17, 350], steady, steady, [12, 17, 20]]), 0)!.change.dir).toBe(false);
    expect(laterWind(series([[3, 5, 90], steady, steady, [4, 6, 270]]), 0)!.change.dir).toBe(false);
  });
  it('never hides a squall between now and then', () => {
    expect(laterWind(series([steady, steady, [14, 30, 270], steady]), 0)!.peak).toEqual({ t: T0 + 2 * HOUR, gust: kt(30) });
    expect(laterWind(series([steady, steady, [14, 22, 270], steady]), 0)!.peak).toBeNull();
    // Rising all along: the last hour is the strongest, nothing more to say
    expect(laterWind(series([steady, [14, 25, 270], [16, 30, 270], [20, 34, 270]]), 0)!.peak).toBeNull();
  });
  it('keeps the unknown unknown, and is silent without a present', () => {
    expect(laterWind(series([steady, steady, steady, [null, null, null]]), 0)).toMatchObject({ wind: null, gust: null, dir: null, change: { wind: false, gust: false, dir: false } });
    expect(laterWind(series([steady, steady]), 0)).toMatchObject({ t: T0 + 3 * HOUR, wind: null, gust: null, dir: null });
    expect(laterWind(series([steady]), -1)).toBeNull();
  });
});
