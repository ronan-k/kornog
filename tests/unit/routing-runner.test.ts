import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { BUILTIN_POLARS } from '../../src/tools/polars';
import { runIsochrone, runIsochroneInline } from '../../src/tools/routing/runner';
import { gridAround, type HourlySeries, type WindGridData } from '../../src/tools/routing/wind';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 19, 8, 0);
const START = { lat: 47.7, lon: -3.4 };
const hourly = (n: number): HourlySeries => ({ timesMs: Array.from({ length: n }, (_, i) => DEP + i * H), speedKn: Array(n).fill(12), dir: Array(n).fill(270) });
const gridData = (): WindGridData => ({ lats: [47, 48.5], lons: [-4.5, -2], series: [hourly(130), hourly(130), hourly(130), hourly(130)] });

describe('runIsochrone (no Worker in this environment: runs inline)', () => {
  it('computes a route from serialisable inputs and reports progress', async () => {
    const end = destination(START, 90, 30 * KM_PER_NM);
    const steps: number[] = [];
    const r = await runIsochrone({ start: START, end, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, stepMs: H, grid: gridData() }, { onProgress: (p) => steps.push(p.step) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.etaMs).toBeGreaterThan(DEP);
    expect(steps.length).toBeGreaterThan(1);
  });
  it('rejects with an AbortError when cancelled before it starts', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const end = destination(START, 90, 30 * KM_PER_NM);
    await expect(runIsochrone({ start: START, end, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, stepMs: H, grid: gridData() }, { signal: ctrl.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('reports a wind gap as a result, not an exception', async () => {
    const end = destination(START, 90, 30 * KM_PER_NM);
    const short = gridData();
    short.series = short.series.map(() => hourly(2));
    const r = await runIsochrone({ start: START, end, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, stepMs: H, grid: short }, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('no-wind');
  });
  it('crosses the 180th meridian on the grid asked for that passage, wind and current alike', () => {
    const [start, end] = [{ lat: -17, lon: 179.6 }, { lat: -17.2, lon: -179.5 }];
    const { lats, lons } = gridAround([start, end]);
    const nodes = lats.flatMap(() => lons);
    const r = runIsochroneInline({
      start, end, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, stepMs: H,
      grid: { lats, lons, series: nodes.map(() => ({ ...hourly(49), dir: Array(49).fill(0) })) },
      current: { lats, lons, series: nodes.map(() => ({ timesMs: hourly(49).timesMs, speedKn: Array(49).fill(1), to: Array(49).fill(90) })) }
    });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.maxCurrentKn).toBeCloseTo(1, 6);
    expect(r.distKm).toBeLessThan(110);
  });
});
