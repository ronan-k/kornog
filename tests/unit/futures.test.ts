import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import type { Polar } from '../../src/tools/polars';
import type { DepartureLimits, JudgedOk, SweepInput } from '../../src/tools/routing/departures';
import { chooseEnsemble, clearlyBetter, countFutures, ENSEMBLES, futurePlaces, futuresRequest, pickDepartures, sailScenarios, scenariosFrom, type Futures } from '../../src/tools/routing/futures';

const H = 3_600_000;
const T0 = Date.UTC(2026, 5, 22, 6);
const A = { lat: 47.3, lon: -3.4 };
const B = destination(A, 0, 12 * KM_PER_NM);
/** 6 knots at every angle from 45° on, from 5 kn of wind; almost nothing below 1 kn. */
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [1, 5, 20], speeds: [[0.1, 6, 6], [0.1, 6, 6]] };
const LIMITS: DepartureLimits = { windMaxKn: 15, gustMaxKn: 20, waveMaxM: 1, daylightOnly: false };
const KM = [0, 5, 10, 15, 20, 12 * KM_PER_NM];
const input: Omit<SweepInput, 'wind'> = { points: [A, B], polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 } };

type Member = { wind?: number | ((h: number) => number); gust?: number | null | ((h: number) => number | null) };
/** An ensemble answer: the same series at every place; `hours` long from T0 - 6 h. */
function answer(members: Member[], places = 2, hours = 48) {
  const time = Array.from({ length: hours }, (_, i) => (T0 - 6 * H + i * H) / 1000);
  const at = <V,>(v: V | ((h: number) => V), i: number) => (typeof v === 'function' ? (v as (h: number) => V)(i - 6) : v);
  const hourly: Record<string, (number | null)[]> = { time };
  members.forEach((m, k) => {
    const s = k ? `_member${String(k).padStart(2, '0')}` : '';
    hourly[`wind_speed_10m${s}`] = time.map((_, i) => at(m.wind ?? 10, i));
    hourly[`wind_direction_10m${s}`] = time.map(() => 90);
    hourly[`wind_gusts_10m${s}`] = time.map((_, i) => at(m.gust === undefined ? 14 : m.gust, i));
  });
  return Array.from({ length: places }, () => ({ hourly }));
}
const places = [{ ...A, distKm: 0 }, { ...B, distKm: 12 * KM_PER_NM }];
async function count(members: Member[], opts: { limits?: DepartureLimits; hours?: number; wave?: number | null } = {}): Promise<Futures> {
  const runs = await sailScenarios(scenariosFrom(answer(members, 2, opts.hours), places), input, T0, KM, () => (opts.wave === undefined ? 0.5 : opts.wave), { yieldFn: async () => {} });
  return countFutures(T0, runs!, opts.limits ?? LIMITS);
}

describe('the ensemble asked', () => {
  it('is the 9 km one while it surely reaches the last arrival, else the 25 km one', () => {
    expect(chooseEnsemble(T0 + 3 * 24 * H, T0)).toBe(ENSEMBLES.fine);
    expect(chooseEnsemble(T0 + 6 * 24 * H, T0)).toBe(ENSEMBLES.coarse);
  });
  it('is read in few places, about one per cell, both ends included, and never more than six', () => {
    const near = futurePlaces([A, destination(A, 90, 28)], 9);
    expect(near).toHaveLength(4);
    expect(near[0].distKm).toBe(0);
    expect(near[3].distKm).toBeCloseTo(28, 3);
    expect(futurePlaces([A, destination(A, 90, 28)], 25)).toHaveLength(2);
    expect(futurePlaces([A, destination(A, 90, 500)], 9)).toHaveLength(6);
    expect(futurePlaces([A, destination(A, 90, 1)], 9)).toHaveLength(2);
  });
  it('costs members × variables / 10 for each place, as the service counts it', () => {
    const r = futuresRequest(places, ENSEMBLES.fine, T0 + 2 * 24 * H, T0);
    expect(r.cost).toBeCloseTo(2 * 15.3, 6);
    const q = new URL(r.url).searchParams;
    expect(q.get('hourly')).toBe('wind_speed_10m,wind_direction_10m,wind_gusts_10m');
    expect(q.get('cell_selection')).toBe('sea');
    expect(q.get('forecast_days')).toBe('3');
  });
});

describe('countFutures', () => {
  it('counts the scenarios inside every limit, and says what breaks first in the others, when and where', async () => {
    const f = await count([{}, {}, { gust: (h) => (h >= 2 ? 26 : 14) }, { wind: (h) => (h >= 2 ? 17 : 10), gust: (h) => (h >= 2 ? 25 : 14) }]);
    expect(f).toMatchObject({ total: 4, kept: 2, beyond: false, gustUnchecked: false, waveUnchecked: false });
    expect(f.first).toMatchObject({ kind: 'gust', count: 2 });
    // Gusts are the strongest of the hour before: the 08:00 figure holds from 07:00
    expect(f.first!.tMs).toBeGreaterThan(T0 + H);
    expect(f.first!.tMs).toBeLessThanOrEqual(T0 + 2 * H);
    expect(f.first!.km).toBeGreaterThan(5);
  });
  it('gives the arrivals and the strongest gusts that cover eight scenarios out of ten', async () => {
    const f = await count(Array.from({ length: 11 }, (_, k) => ({ gust: 10 + k })));
    expect(f.gustKn).toEqual([11, 19]);
    expect(f.arrivals![0]).toBeCloseTo(T0 + 2 * H, -4);
  });
  it('reads the one wave forecast at the hour of each scenario', async () => {
    expect((await count([{}, {}], { wave: 1.4 })).first).toMatchObject({ kind: 'wave', count: 2 });
  });
  it('does not hold an unknown gust or wave against a scenario, but says it was not checked', async () => {
    expect(await count([{ gust: null }, { gust: null }], { wave: null })).toMatchObject({ kept: 2, gustUnchecked: true, waveUnchecked: true, gustKn: null });
  });
  it('does not keep a scenario in which the wind dies', async () => {
    const f = await count([{}, { wind: (h) => (h >= 1 ? 0.2 : 10) }]);
    expect(f).toMatchObject({ total: 2, kept: 1, arrived: 1, beyond: false });
    expect(f.first).toMatchObject({ kind: 'calm', count: 1 });
  });
  it('answers nothing when a scenario runs past the end of the ensemble', async () => {
    expect(await count([{}, {}], { hours: 7 })).toMatchObject({ beyond: true, kept: 0 });
  });
  it('leaves out a member with no data rather than count it as good', async () => {
    const list = answer([{}, {}, {}]);
    list[1].hourly = { ...list[1].hourly, wind_speed_10m_member02: list[1].hourly.time.map(() => null) };
    expect(scenariosFrom(list, places)).toHaveLength(2);
  });
  it('stops when cancelled', async () => {
    expect(await sailScenarios(scenariosFrom(answer([{}, {}]), places), input, T0, KM, () => 0.5, { isCancelled: () => true })).toBeNull();
  });
});

const dep = (h: number, patch: Partial<JudgedOk> = {}) => ({ ok: true, departureMs: T0 + h * H, etaMs: T0 + (h + 3) * H, durationH: 3 + h / 100, breaches: [], excess: 0, ...patch }) as unknown as JudgedOk;

describe('pickDepartures', () => {
  it('adds the two best others, inside the limits first and not the hour next door', () => {
    const out = pickDepartures(T0, [dep(0), dep(1), dep(2), dep(3), dep(4), dep(9), dep(-1, { breaches: ['gust'], excess: 1 })]);
    expect(out.map((d) => (d.departureMs - T0) / H)).toEqual([3, 9]);
  });
});

describe('clearlyBetter', () => {
  const f = (h: number, kept: number, beyond = false) => ({ departureMs: T0 + h * H, total: 51, kept, beyond }) as Futures;
  it('names another departure only when it keeps many more scenarios and the forecast agrees', () => {
    expect(clearlyBetter([f(0, 30), f(3, 45), f(9, 47)], [dep(3), dep(9)])?.departureMs).toBe(T0 + 9 * H);
    expect(clearlyBetter([f(0, 43), f(3, 46)], [dep(3)])).toBeNull();
    expect(clearlyBetter([f(0, 30), f(3, 45)], [dep(3, { breaches: ['gust'] })])).toBeNull();
    expect(clearlyBetter([f(0, 0, true), f(3, 45)], [dep(3)])).toBeNull();
    expect(clearlyBetter([f(0, 30), f(3, 45, true)], [dep(3)])).toBeNull();
  });
});
