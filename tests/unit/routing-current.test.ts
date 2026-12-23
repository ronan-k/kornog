import { describe, expect, it, vi } from 'vitest';
import { destination, haversine, KM_PER_NM } from '../../src/tools/geo';
import type { Polar } from '../../src/tools/polars';
import { CurrentGrid, currentGridRequest, currentSeriesFromBlock, driftDestination, fetchCurrentGrid, groundAlongKn, type CurrentFn, type CurrentGridData } from '../../src/tools/routing/current';
import { isochroneRoute } from '../../src/tools/routing/isochrone';
import { timeStepRoute } from '../../src/tools/routing/timestep';
import { assumptions } from '../../src/tools/routing/plan';
import { currentSentence, routingCaution } from '../../src/tools/route';
import { DEFAULT_SAIL } from '../../src/tools/polars';
import type { PointClient } from '../../src/data/point-client';
import type { WindFn } from '../../src/tools/routing/wind';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 22, 8, 0);
const START = { lat: 47.7, lon: -3.4 };
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const wind: WindFn = () => ({ twsKn: 12, twd: 0 });
const flow = (kn: number, to: number): CurrentFn => () => ({ kn, to });

describe('groundAlongKn', () => {
  it('adds a following current and subtracts a head current', () => {
    expect(groundAlongKn(6, 90, { kn: 2, to: 90 })).toBeCloseTo(8, 6);
    expect(groundAlongKn(6, 90, { kn: 2, to: 270 })).toBeCloseTo(4, 6);
  });
  it('steers out a cross current at the cost of some speed', () => {
    expect(groundAlongKn(5, 0, { kn: 3, to: 90 })).toBeCloseTo(4, 6);
  });
  it('is zero, not negative, when the current is stronger than the boat', () => {
    expect(groundAlongKn(2, 0, { kn: 3, to: 180 })).toBe(0);
    expect(groundAlongKn(2, 0, { kn: 3, to: 90 })).toBe(0);
  });
  it('is the water speed without current', () => {
    expect(groundAlongKn(6, 12, null)).toBe(6);
  });
});

describe('driftDestination', () => {
  it('moves the point by speed × time towards where the current goes', () => {
    const p = driftDestination(START, { kn: 2, to: 0 }, H);
    expect(haversine(START, p)).toBeCloseTo(2 * KM_PER_NM, 3);
    expect(p.lat).toBeGreaterThan(START.lat);
  });
});

describe('CurrentGrid', () => {
  const series = (kn: number | null, to: number) => ({ timesMs: [DEP, DEP + H], speedKn: [kn, kn], to: [to, to] });
  const data = (corners: (ReturnType<typeof series> | undefined)[]): CurrentGridData => ({ lats: [47, 48], lons: [-4, -3], series: corners });

  it('interpolates the vector inside a cell', () => {
    const g = new CurrentGrid(data([series(2, 90), series(2, 90), series(2, 90), series(2, 90)]));
    const c = g.at({ lat: 47.5, lon: -3.5 }, DEP + H / 2);
    expect(c?.kn).toBeCloseTo(2, 6);
    expect(c?.to).toBeCloseTo(90, 6);
  });
  it('counts a corner on land as slack water, and is null with no data at all', () => {
    const g = new CurrentGrid(data([series(2, 90), undefined, undefined, undefined]));
    expect(g.at({ lat: 47.5, lon: -3.5 }, DEP)?.kn).toBeCloseTo(0.5, 6);
    expect(new CurrentGrid(data([undefined, undefined, undefined, undefined])).at({ lat: 47.5, lon: -3.5 }, DEP)).toBeNull();
  });
  it('finds a point on either side of the 180th meridian', () => {
    const g = new CurrentGrid({ lats: [-18, -17], lons: [179, 181], series: [series(1, 90), series(3, 90), series(1, 90), series(3, 90)] });
    expect(g.at({ lat: -17.5, lon: 179.5 }, DEP)?.kn).toBeCloseTo(1.5, 6);
    expect(g.at({ lat: -17.5, lon: -179.5 }, DEP)?.kn).toBeCloseTo(2.5, 6);
    expect(g.at({ lat: -17.5, lon: -178.9 }, DEP)).toBeNull();
  });
  it('is null outside the grid and after the forecast; reports its end', () => {
    const g = new CurrentGrid(data([series(1, 0), series(1, 0), series(1, 0), series(1, 0)]));
    expect(g.at({ lat: 46, lon: -3.5 }, DEP)).toBeNull();
    expect(g.at({ lat: 47.5, lon: -3.5 }, DEP + 2 * H)).toBeNull();
    expect(g.endMs).toBe(DEP + H);
    expect(g.hasData).toBe(true);
  });
});

describe('currentSeriesFromBlock and the request', () => {
  it('reads a marine block, and drops an all-null (land) block', () => {
    const s = currentSeriesFromBlock({ time: [DEP / 1000], ocean_current_velocity: [1.5], ocean_current_direction: [45] });
    expect(s).toEqual({ timesMs: [DEP], speedKn: [1.5], to: [45] });
    expect(currentSeriesFromBlock({ time: [DEP / 1000], ocean_current_velocity: [null], ocean_current_direction: [null] })).toBeUndefined();
  });
  it('ends the series at the last hour with a value: the ocean model stops before the timeline', () => {
    const s = currentSeriesFromBlock({ time: [DEP / 1000, DEP / 1000 + 3600, DEP / 1000 + 7200], ocean_current_velocity: [1, 1.2, null], ocean_current_direction: [10, 20, null] });
    expect(s?.timesMs).toEqual([DEP, DEP + H]);
    const g = new CurrentGrid({ lats: [47, 48], lons: [-4, -3], series: [s, s, s, s] });
    expect(g.endMs).toBe(DEP + H);
    expect(g.at({ lat: 47.5, lon: -3.5 }, DEP + 2 * H)).toBeNull();
  });
  it('asks the marine API for current in knots on every grid node', () => {
    const { url, cost } = currentGridRequest({ lats: [47, 48], lons: [-4, -3] }, DEP, DEP + 2 * 86_400_000, DEP);
    expect(url).toContain('marine-api.open-meteo.com');
    expect(url).toContain('ocean_current_velocity');
    expect(url).toContain('wind_speed_unit=kn');
    expect(cost).toBeGreaterThan(0);
  });
  it('returns null instead of throwing when the request fails, but lets an abort through', async () => {
    const failing = { get: vi.fn().mockRejectedValue(new Error('500')) } as unknown as PointClient;
    await expect(fetchCurrentGrid(failing, { lats: [47, 48], lons: [-4, -3] }, DEP, DEP + H, DEP)).resolves.toBeNull();
    const ctrl = new AbortController();
    ctrl.abort();
    const aborting = { get: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'AbortError' })) } as unknown as PointClient;
    await expect(fetchCurrentGrid(aborting, { lats: [47, 48], lons: [-4, -3] }, DEP, DEP + H, DEP, ctrl.signal)).rejects.toThrow();
  });
  it('builds the grid from a multi-location answer', async () => {
    const block = { hourly: { time: [DEP / 1000], ocean_current_velocity: [1], ocean_current_direction: [0] } };
    const land = { hourly: { time: [DEP / 1000], ocean_current_velocity: [null], ocean_current_direction: [null] } };
    const client = { get: vi.fn().mockResolvedValue({ data: [block, land, block, block], stale: false, fetchedAt: DEP }) } as unknown as PointClient;
    const g = await fetchCurrentGrid(client, { lats: [47, 48], lons: [-4, -3] }, DEP, DEP + H, DEP);
    expect(g?.series.filter(Boolean)).toHaveLength(3);
    expect(g?.series[1]).toBeUndefined();
  });
});

describe('isochrone routing with current', () => {
  const end = destination(START, 90, 20 * KM_PER_NM); // beam reach in a north wind
  const run = (current?: CurrentFn) => isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind, current });

  it('arrives sooner with a following current and later with a head current', () => {
    const still = run();
    const fair = run(flow(2, 90));
    const foul = run(flow(2, 270));
    expect(still.ok && fair.ok && foul.ok).toBe(true);
    if (!still.ok || !fair.ok || !foul.ok) return;
    expect((still.etaMs - DEP) / H).toBeCloseTo(20 / 6, 1);
    expect((fair.etaMs - DEP) / H).toBeCloseTo(20 / 8, 1);
    expect((foul.etaMs - DEP) / H).toBeCloseTo(20 / 4, 1);
    expect(fair.maxCurrentKn).toBeCloseTo(2, 6);
    expect(still.maxCurrentKn).toBe(0);
  });

  it('records speed over the ground and the current on the route points', () => {
    const r = run(flow(2, 90));
    if (!r.ok) throw new Error('route failed');
    const leg = r.path[1];
    expect(leg.currentKn).toBeCloseTo(2, 6);
    expect(leg.currentTo).toBeCloseTo(90, 6);
    expect(leg.sogKn).toBeGreaterThan(leg.boatKn ?? 0);
  });

  it('still reaches the mark in a cross current, slower than without it', () => {
    const still = run();
    const cross = run(flow(2, 0));
    expect(cross.ok).toBe(true);
    if (!still.ok || !cross.ok) return;
    expect(cross.etaMs).toBeGreaterThan(still.etaMs);
    expect(haversine(cross.path[cross.path.length - 1], end)).toBeLessThan(0.01);
  });
});

describe('final approach with a cross current', () => {
  it('reaching across: steers up into the set and the last heading differs from the ground track', () => {
    const end = destination(START, 90, 3 * KM_PER_NM); // within one step
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind, current: flow(2, 0) });
    if (!r.ok) throw new Error('route failed');
    const last = r.path[r.path.length - 1];
    // Current sets north: the boat heads south of east to stay on the line
    expect(last.heading).toBeGreaterThan(90);
    expect((r.etaMs - DEP) / H).toBeCloseTo(3 / Math.sqrt(36 - 4), 1);
  });
  it('beating: the two boards drawn end where the drift takes them, at the mark', () => {
    const end = destination(START, 0, 2 * KM_PER_NM); // dead upwind, within one step
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind, current: flow(1.5, 90) });
    if (!r.ok) throw new Error('route failed');
    const via = r.path[r.path.length - 2];
    const last = r.path[r.path.length - 1];
    // Re-sail the second board through the water from the via point, then let the current carry it
    // The tack at the via point comes first, and costs its time
    const dur = last.tMs - via.tMs - r.lostS * 1000;
    const p = driftDestination(destination(via, last.heading!, (last.boatKn! * KM_PER_NM * dur) / H), { kn: 1.5, to: 90 }, dur);
    expect(haversine(p, end)).toBeLessThan(0.15);
  });
});

describe('time-step routing with current', () => {
  const end = destination(START, 90, 12 * KM_PER_NM);
  it('uses the speed over the ground along the leg', () => {
    const r = timeStepRoute({ points: [START, end], departureMs: DEP, polar: FLAT, efficiency: 1, wind, current: flow(2, 270) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((r.etaMs - DEP) / H).toBeCloseTo(3, 1);
    expect(r.legs[0].sogKn).toBeCloseTo(4, 1);
    expect(r.legs[0].alongKn).toBeCloseTo(6, 1);
  });
  it('stops with a clear message when the current is stronger than the boat', () => {
    const r = timeStepRoute({ points: [START, end], departureMs: DEP, polar: FLAT, efficiency: 1, wind, current: flow(7, 270) });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).toMatch(/courant empêche/);
  });
});

describe('what the result says', () => {
  const base = { calc: 'isochrone' as const, profileLabel: 'x', imported: false, edited: false, settings: DEFAULT_SAIL, marginPct: 0, stepMin: 60, fetchedAt: DEP, stale: false };
  const get = (rows: { label: string; value: string }[], label: string) => rows.find((r) => r.label === label)?.value ?? '';
  it('lists the current among the assumptions when it was used, and no longer as not modelled', () => {
    const rows = assumptions({ ...base, current: { maxKn: 1.4, endMs: DEP + 48 * H } });
    expect(get(rows, 'Courant')).toMatch(/1,4 nd/);
    expect(get(rows, 'Non modélisé')).not.toMatch(/^courant/);
  });
  it('says when the current could not be loaded', () => {
    const rows = assumptions({ ...base, current: null });
    expect(get(rows, 'Courant')).toMatch(/indisponible/);
    expect(get(rows, 'Non modélisé')).toMatch(/courant/);
  });
  it('the caution and the sentence follow the current', () => {
    expect(routingCaution(false)).toMatch(/pas de courant/);
    expect(routingCaution(false, true)).toMatch(/courant modèle/);
    expect(currentSentence(null, DEP)).toMatch(/non pris en compte/);
    expect(currentSentence({ maxKn: 1.5, endMs: DEP }, DEP + H)).toMatch(/courant nul ensuite/);
    expect(currentSentence({ maxKn: 1.5, endMs: null }, DEP)).toMatch(/1,5 nd/);
  });
});
