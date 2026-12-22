import { beforeEach, describe, expect, it } from 'vitest';
import { haversine, KM_PER_NM, samplePolyline, type LatLon } from '../../src/tools/geo';
import { BUILTIN_POLARS } from '../../src/tools/polars';
import { clearanceSentences, coastSentences, followedRoute, loadClearance, saveClearance } from '../../src/tools/route-coast';
import { assumptions, type AssumptionInput } from '../../src/tools/routing/plan';
import { DEFAULT_SAIL } from '../../src/tools/polars';
import { isochroneRoute } from '../../src/tools/routing/isochrone';
import { reducedStretches, shoreDistance } from '../../src/tools/routing/clearance';
import { followWater } from '../../src/tools/routing/water-path';
import { BOX, box, headland, strait, syntheticGrid } from './land-helpers';

const W = { lat: 47.2, lon: -3.9 };
const E = { lat: 47.2, lon: -3.5 };
const NM = KM_PER_NM;

/** Smallest distance to land along a path, leaving out what lies within `skipKm` of a place. */
function smallest(grid: ReturnType<typeof syntheticGrid>, path: LatLon[], not: LatLon[] = [], skipKm = 0): number {
  return Math.min(...samplePolyline(path, 0.05).filter((p) => not.every((q) => haversine(p, q) > skipKm)).map((p) => shoreDistance(grid, p, 5)));
}

describe('shoreDistance', () => {
  it('is measured to the edge of the nearest land cell, and capped', () => {
    const grid = syntheticGrid(BOX, headland);
    const p = { lat: 47.2, lon: -3.75 };
    const true_ = haversine(p, { lat: 47.2, lon: -3.72 });
    expect(shoreDistance(grid, p, 5)).toBeGreaterThan(true_ - 0.11);
    expect(shoreDistance(grid, p, 5)).toBeLessThan(true_ + 0.11);
    expect(shoreDistance(grid, p, 1)).toBe(1);
    expect(shoreDistance(grid, { lat: 47.2, lon: -3.7 }, 5)).toBe(0);
  });
});

describe('clearance from the coast', () => {
  for (const nm of [0.1, 0.25, 0.5, 1])
    it(`${nm} NM is kept round a headland, by both routes`, () => {
      const grid = syntheticGrid(BOX, headland);
      const way = followWater(grid, [W, E], { marginKm: nm * NM, maxSnapKm: 3 });
      if (!way.ok) throw new Error(way.reason);
      expect(smallest(grid, way.path)).toBeGreaterThanOrEqual(nm * NM);
      expect(reducedStretches(grid, way.path, nm * NM)).toEqual([]);
      for (const twd of [0, 90, 200]) {
        const r = isochroneRoute({ start: W, end: E, departureMs: 0, polar: BUILTIN_POLARS[1], efficiency: 0.85, wind: () => ({ twsKn: 12, twd }), land: { grid, passable: way.passable } });
        if (!r.ok) throw new Error(r.error.message);
        expect(smallest(grid, r.path)).toBeGreaterThanOrEqual(nm * NM);
      }
    });

  it('is reduced in a narrow pass only, and says where and by how much', () => {
    const grid = syntheticGrid(BOX, strait);
    const way = followWater(grid, [W, E], { marginKm: 0.5 * NM, maxSnapKm: 3 });
    if (!way.ok) throw new Error(way.reason);
    const pass = { lat: 47.3018, lon: -3.7 };
    expect(smallest(grid, way.path, [pass], 2)).toBeGreaterThanOrEqual(0.5 * NM);
    const cuts = reducedStretches(grid, way.path, 0.5 * NM);
    expect(cuts).toHaveLength(1);
    expect(cuts[0].minKm).toBeGreaterThan(0.05);
    expect(cuts[0].minKm).toBeLessThan(0.25);
    const total = samplePolyline(way.path, 0.05).at(-1)!.distKm;
    expect(cuts[0].fromKm).toBeGreaterThan(5);
    expect(cuts[0].toKm).toBeLessThan(total - 5);
  });

  it('gives way near a start laid close to the shore, then opens out', () => {
    const start = { lat: 47.2, lon: -3.723 };
    const grid = syntheticGrid(BOX, headland);
    const way = followWater(grid, [start, E], { marginKm: 0.5 * NM, maxSnapKm: 3 });
    if (!way.ok) throw new Error(way.reason);
    expect(smallest(grid, way.path, [start], 2.2)).toBeGreaterThanOrEqual(0.5 * NM);
    const cuts = reducedStretches(grid, way.path, 0.5 * NM);
    expect(cuts).toHaveLength(1);
    expect(cuts[0].fromKm).toBe(0);
  });

  it('finds the pass behind a harbour mole too', () => {
    const mole = (p: LatLon) => box(47.19, -3.9, 47.21, -3.8)(p) && !box(47.198, -3.95, 47.202, -3.81)(p);
    const grid = syntheticGrid(BOX, mole);
    const way = followWater(grid, [{ lat: 47.2, lon: -3.82 }, E], { marginKm: 0.25 * NM, maxSnapKm: 3 });
    expect(way.ok).toBe(true);
  });
});

describe('what the panel says', () => {
  it('names each reduced stretch by its place on the route', () => {
    const t = clearanceSentences([{ fromKm: 0, toKm: 1.852, minKm: 0.12 }, { fromKm: 18.52, toKm: 20.372, minKm: 0.2 }, { fromKm: 35, toKm: 37.04, minKm: 0.05 }], 0.25, 37.04);
    expect(t).toHaveLength(1);
    expect(t[0]).toContain('0,25 NM');
    expect(t[0]).toContain('près du départ (120 m au plus près)');
    expect(t[0]).toContain('de 10,0 à 11,0 NM du départ (200 m au plus près)');
    expect(t[0]).toContain('près de l’arrivée (50 m au plus près)');
    expect(t[0]).toMatch(/roches/);
  });
  it('gives the length of a long stretch that starts or ends the route', () => {
    const t = clearanceSentences([{ fromKm: 0, toKm: 11.7, minKm: 0.12 }, { fromKm: 30, toKm: 37.04, minKm: 0.2 }], 1, 37.04)[0];
    expect(t).toContain('du départ jusqu’à 6,3 NM (');
    expect(t).toContain('de 16,2 NM du départ jusqu’à l’arrivée (');
  });
  const cut = { fromKm: 0, toKm: 1, minKm: 0.004 };
  const answer = { ok: true as const, path: [{ ...W, user: 0 }, { lat: 47.09, lon: -3.7 }, { ...E, user: 1 }], snaps: [], unknown: false, crossed: [], straightUnknown: false, zoneLegs: [], marginKm: 0.25 * NM, reduced: [cut], direct: [{ ...cut, fromKm: 10, toKm: 11 }], cellKm: 0.05, fineZoom: 14 };
  it('tells the followed path when going round, the straight legs otherwise', () => {
    const round = coastSentences(followedRoute([W, E], answer, true)).join(' ');
    expect(round).toContain('Tracé dévié pour contourner la côte ou s’en écarter de 0,25 NM');
    expect(round).toContain('près du départ (moins de 20 m au plus près)');
    const straight = coastSentences(followedRoute([W, E], answer, false)).join(' ');
    expect(straight).toContain('Contournement désactivé');
    expect(straight).toContain('de 5,4 à 5,9 NM du départ');
  });
  it('puts the distance asked in the assumptions, and that it is not a clearance from rocks', () => {
    const input = { calc: 'polar', profileLabel: 'x', settings: DEFAULT_SAIL, marginPct: 0, stepMin: 60, fetchedAt: 0, coast: { status: 'avoided', cellKm: 0.05, clearanceNm: 0.5 } } as unknown as AssumptionInput;
    const row = assumptions(input).find((r) => r.label === 'Côte')!.value;
    expect(row).toContain('0,5 NM');
    expect(row).toContain('roches');
    expect(row).not.toContain('200 m');
  });
  it('says nothing when the clearance is kept', () => expect(clearanceSentences([], 0.25, 30)).toEqual([]));
  beforeEach(() => localStorage.clear());
  it('keeps the choice, 0.25 NM at first', () => {
    expect(loadClearance()).toBe(0.25);
    saveClearance(1);
    expect(loadClearance()).toBe(1);
    localStorage.setItem('kornog.route.clearance', '7');
    expect(loadClearance()).toBe(0.25);
  });
});
