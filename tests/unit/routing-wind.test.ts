import { describe, expect, it } from 'vitest';
import { KN_PER_MS } from '../../src/data/units';
import { alongRouteWind, gridAround, planGrid, seriesFromBlock, WindGrid, windFromSeries, type HourlySeries } from '../../src/tools/routing/wind';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 19, 0, 0);
const hours = (n: number) => Array.from({ length: n }, (_, i) => T0 + i * H);
const series = (speed: (number | null)[], dir: (number | null)[]): HourlySeries => ({ timesMs: hours(speed.length), speedKn: speed, dir });

describe('windFromSeries', () => {
  it('reads an hour exactly and interpolates linearly in time between hours', () => {
    const s = series([10, 20, 20], [90, 90, 90]);
    expect(windFromSeries(s, T0)).toEqual({ twsKn: 10, twd: 90 });
    const mid = windFromSeries(s, T0 + H / 2)!;
    expect(mid.twsKn).toBeCloseTo(15, 9);
    expect(mid.twd).toBeCloseTo(90, 9);
  });
  it('turns the short way round the north when the wind veers 350° to 10°', () => {
    const w = windFromSeries(series([10, 10], [350, 10]), T0 + H / 2)!;
    const diff = Math.min(w.twd, 360 - w.twd);
    expect(diff).toBeLessThan(0.01);
  });
  it('is null outside the forecast period and never invents a calm', () => {
    const s = series([10, 10], [0, 0]);
    expect(windFromSeries(s, T0 - 1)).toBeNull();
    expect(windFromSeries(s, T0 + H + 1)).toBeNull();
  });
  it('is null when either neighbouring hour is missing', () => {
    const s = series([10, null, 10], [0, 0, 0]);
    expect(windFromSeries(s, T0 + H / 2)).toBeNull();
    expect(windFromSeries(s, T0 + 1.5 * H)).toBeNull();
    expect(windFromSeries(s, T0)).not.toBeNull();
  });
});

describe('seriesFromBlock', () => {
  it('converts unix seconds and m/s to ms and knots', () => {
    const s = seriesFromBlock({ time: [T0 / 1000, T0 / 1000 + 3600], wind_speed_10m: [5, null], wind_direction_10m: [200, 210] }, KN_PER_MS)!;
    expect(s.timesMs).toEqual([T0, T0 + H]);
    expect(s.speedKn[0]).toBeCloseTo(5 * KN_PER_MS, 6);
    expect(s.speedKn[1]).toBeNull();
    expect(s.dir).toEqual([200, 210]);
  });
  it('is undefined without any usable data', () => {
    expect(seriesFromBlock(undefined, 1)).toBeUndefined();
    expect(seriesFromBlock({ time: [] }, 1)).toBeUndefined();
  });
});

describe('WindGrid', () => {
  const uniform = (ws: number, wd: number): HourlySeries => series([ws, ws, ws], [wd, wd, wd]);
  it('returns the same wind everywhere on a uniform field', () => {
    const g = new WindGrid({ lats: [47, 48], lons: [-4, -3], series: [uniform(12, 270), uniform(12, 270), uniform(12, 270), uniform(12, 270)] });
    const w = g.at({ lat: 47.3, lon: -3.4 }, T0 + H / 3)!;
    expect(w.twsKn).toBeCloseTo(12, 9);
    expect(w.twd).toBeCloseTo(270, 6);
  });
  it('interpolates bilinearly in space (series order: row by row from the south)', () => {
    // wind speed 10 on the south edge, 20 on the north edge, constant west-east
    const g = new WindGrid({ lats: [47, 48], lons: [-4, -3], series: [uniform(10, 0), uniform(10, 0), uniform(20, 0), uniform(20, 0)] });
    expect(g.at({ lat: 47.5, lon: -3.5 }, T0)!.twsKn).toBeCloseTo(15, 9);
    expect(g.at({ lat: 47.25, lon: -3.9 }, T0)!.twsKn).toBeCloseTo(12.5, 9);
  });
  it('is null outside the grid and when a corner has no data', () => {
    const g = new WindGrid({ lats: [47, 48], lons: [-4, -3], series: [uniform(10, 0), series([null, null, null], [0, 0, 0]), uniform(10, 0), uniform(10, 0)] });
    expect(g.at({ lat: 49, lon: -3.5 }, T0)).toBeNull();
    expect(g.at({ lat: 47.5, lon: -2 }, T0)).toBeNull();
    expect(g.at({ lat: 47.5, lon: -3.5 }, T0)).toBeNull();
  });
  it('finds a point on either side of the 180th meridian, however its longitude is written', () => {
    const g = new WindGrid({ lats: [-18, -17], lons: [179, 181], series: [uniform(10, 0), uniform(20, 0), uniform(10, 0), uniform(20, 0)] });
    expect(g.at({ lat: -17.5, lon: 179.5 }, T0)!.twsKn).toBeCloseTo(12.5, 6);
    expect(g.at({ lat: -17.5, lon: -179.5 }, T0)!.twsKn).toBeCloseTo(17.5, 6);
    expect(g.at({ lat: -17.5, lon: -178.9 }, T0)).toBeNull();
    const west = new WindGrid({ lats: [-18, -17], lons: [-181, -179], series: [uniform(10, 0), uniform(20, 0), uniform(10, 0), uniform(20, 0)] });
    expect(west.at({ lat: -17.5, lon: 179.5 }, T0)!.twsKn).toBeCloseTo(12.5, 6);
  });
  it('is null outside the forecast period', () => {
    const g = new WindGrid({ lats: [47, 48], lons: [-4, -3], series: [uniform(10, 0), uniform(10, 0), uniform(10, 0), uniform(10, 0)] });
    expect(g.at({ lat: 47.5, lon: -3.5 }, T0 + 10 * H)).toBeNull();
  });
});

describe('planGrid', () => {
  it('covers the route with a margin using at most 25 locations', () => {
    const a = { lat: 47.75, lon: -3.36 };
    const b = { lat: 47.34, lon: -3.15 };
    const g = planGrid(a, b);
    expect(g.lats.length * g.lons.length).toBeLessThanOrEqual(25);
    expect(g.lats.length).toBeGreaterThanOrEqual(2);
    expect(g.lons.length).toBeGreaterThanOrEqual(2);
    for (const p of [a, b]) {
      expect(p.lat).toBeGreaterThan(g.lats[0]);
      expect(p.lat).toBeLessThan(g.lats[g.lats.length - 1]);
      expect(p.lon).toBeGreaterThan(g.lons[0]);
      expect(p.lon).toBeLessThan(g.lons[g.lons.length - 1]);
    }
    expect([...g.lats].sort((x, y) => x - y)).toEqual(g.lats);
    expect([...g.lons].sort((x, y) => x - y)).toEqual(g.lons);
  });
  it('gives more columns to a wide route than to a tall one', () => {
    const wide = planGrid({ lat: 47, lon: -6 }, { lat: 47.1, lon: -2 });
    const tall = planGrid({ lat: 44, lon: -3 }, { lat: 48, lon: -2.9 });
    expect(wide.lons.length).toBeGreaterThan(wide.lats.length);
    expect(tall.lats.length).toBeGreaterThan(tall.lons.length);
  });
});

describe('a grid across the 180th meridian', () => {
  const [a, b] = [{ lat: -17, lon: 179.6 }, { lat: -17.2, lon: -179.5 }];
  for (const [name, points] of [['eastward', [a, b]], ['westward', [b, a]], ['with a turn at the far end', [a, { lat: -17.1, lon: -179.9 }, b]]] as const)
    it(`goes the short way round, ${name}`, () => {
      const g = gridAround([...points]);
      expect(g.lons.at(-1)! - g.lons[0]).toBeLessThan(2);
      expect(g.lats.length * g.lons.length).toBeLessThanOrEqual(25);
      const still = series([10, 10], [0, 0]);
      const field = new WindGrid({ ...g, series: g.lats.flatMap(() => g.lons.map(() => still)) });
      for (const p of points) expect(field.at(p, T0)?.twsKn).toBeCloseTo(10, 6);
    });
  it('is the grid of the two corners elsewhere', () => {
    const [p, q, r] = [{ lat: 47.75, lon: -3.36 }, { lat: 47.9, lon: -3.2 }, { lat: 47.34, lon: -3.15 }];
    expect(gridAround([p, q, r], 20)).toEqual(planGrid({ lat: 47.34, lon: -3.36 }, { lat: 47.9, lon: -3.15 }, 20));
  });
});

describe('alongRouteWind', () => {
  it('blends the two samples that surround the distance along the route', () => {
    const samples = [{ distKm: 0 }, { distKm: 10 }, { distKm: 20 }];
    const w = alongRouteWind(samples, [series([10, 10], [0, 0]), series([20, 20], [0, 0]), series([40, 40], [0, 0])]);
    const at = (d: number) => w({ lat: 0, lon: 0 }, T0, d)!.twsKn;
    expect(at(0)).toBeCloseTo(10, 9);
    expect(at(5)).toBeCloseTo(15, 9);
    expect(at(15)).toBeCloseTo(30, 9);
    expect(at(20)).toBeCloseTo(40, 9);
  });
  it('is null when a sample has no series', () => {
    const w = alongRouteWind([{ distKm: 0 }, { distKm: 10 }], [series([10, 10], [0, 0]), undefined]);
    expect(w({ lat: 0, lon: 0 }, T0, 5)).toBeNull();
  });
});
