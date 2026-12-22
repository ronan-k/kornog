import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import type { Polar } from '../../src/tools/polars';
import { DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';
import { KN_PER_MS } from '../../src/data/units';
import type { PassageCrossing } from '../../src/tools/routing/passages';
import type { PassageLight } from '../../src/tools/routing/daylight';
import {
  departureCandidates,
  evaluateDeparture,
  judgeDepartures,
  sweepDepartures,
  takeOlderLimit,
  type DepartureEval,
  type DepartureLimits,
  type DepartureOk,
  type SweepInput
} from '../../src/tools/routing/departures';
import type { WindFn } from '../../src/tools/routing/wind';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 6, 20);
const START = { lat: 47.7, lon: -3.4 };
const END = destination(START, 0, 12 * KM_PER_NM);
/** 6 knots at every angle from 45° on, at every wind speed. */
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const noGust = () => null;
const input = (wind: WindFn): SweepInput => ({ points: [START, END], polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind });
const constant = (twsKn: number, twd: number): WindFn => () => ({ twsKn, twd });

describe('departureCandidates', () => {
  it('lists 120 whole hours from the next whole hour', () => {
    const c = departureCandidates(NOW);
    expect(c).toHaveLength(120);
    expect(c[0]).toBe(Date.UTC(2026, 11, 22, 7, 0));
    expect(c[1] - c[0]).toBe(H);
    expect(c[119]).toBe(Date.UTC(2026, 11, 27, 6, 0));
  });
  it('starts at now when now is a whole hour', () => {
    expect(departureCandidates(Date.UTC(2026, 11, 22, 7, 0))[0]).toBe(Date.UTC(2026, 11, 22, 7, 0));
  });
});

describe('evaluateDeparture', () => {
  it('on a beam reach: no beating, strongest wind read along the track, gusts from the samples', () => {
    const e = evaluateDeparture(input(constant(12, 90)), NOW, (i) => [15, 15.1, 15.22][i], [0, 10, 22]);
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    expect(e.durationH).toBeCloseTo(2, 2);
    expect(e.beatingShare).toBe(0);
    expect(e.maxWindKn).toBeCloseTo(12, 6);
    expect(e.maxGustKn).toBeCloseTo(15.22, 6);
    expect(e.gustGaps).toBe(0);
    expect(e.motorH).toBe(0);
  });
  it('reads the strongest wind when it comes late in the passage, not only at the start', () => {
    const freshening: WindFn = (_p, t) => ({ twsKn: t < NOW + H ? 12 : 30, twd: 90 });
    const e = evaluateDeparture(input(freshening), NOW, () => null, [0]);
    expect(e.ok && e.maxWindKn).toBeCloseTo(30, 6);
  });
  it('asks each sample point for its gust at the time the boat passes it', () => {
    // gusts grow by 10 kn an hour: the last sample, reached near arrival, has the strongest
    const asked: [number, number][] = [];
    const e = evaluateDeparture(input(constant(12, 90)), NOW, (i, t) => (asked.push([i, t]), ((t - NOW) / H) * 10), [0, 11, 22]);
    expect(asked.map(([i]) => i)).toEqual([0, 1, 2]);
    expect(asked[0][1]).toBe(NOW);
    // the last sample is passed near the arrival, about 2 h after the departure
    expect(asked[2][1] - NOW).toBeGreaterThan(1.9 * H);
    expect(e.ok && e.maxGustKn).toBeCloseTo(((asked[2][1] - NOW) / H) * 10, 6);
  });
  it('counts the sample points with no known gust', () => {
    const e = evaluateDeparture(input(constant(12, 90)), NOW, (i) => (i === 1 ? null : 18), [0, 11, 22]);
    expect(e.ok && e.maxGustKn).toBe(18);
    expect(e.ok && e.gustGaps).toBe(1);
  });
  it('head to wind: the whole passage is beating', () => {
    const e = evaluateDeparture(input(constant(12, 0)), NOW, noGust, [0]);
    expect(e.ok && e.beatingShare).toBeCloseTo(1, 6);
  });
  it('a single leg that beats only half-way has a share strictly between 0 and 1', () => {
    // wind from ahead for the first hour, then abeam
    const veer: WindFn = (_p, t) => ({ twsKn: 12, twd: t < NOW + H ? 0 : 90 });
    const e = evaluateDeparture(input(veer), NOW, noGust, [0]);
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    expect(e.beatingShare).toBeGreaterThan(0.2);
    expect(e.beatingShare).toBeLessThan(0.8);
  });
  it('a missing wind value makes the departure not calculable, with the engine’s reason', () => {
    const gap: WindFn = (_p, t) => (t > NOW + H ? null : { twsKn: 12, twd: 90 });
    const e = evaluateDeparture(input(gap), NOW, noGust, [0]);
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.reason).toMatch(/Pas de données de vent/);
  });
  it('unknown gusts stay unknown, never zero', () => {
    const e = evaluateDeparture(input(constant(12, 90)), NOW, noGust, [0, 10]);
    expect(e.ok && e.maxGustKn).toBeNull();
  });
});

describe('sea and daylight of a departure', () => {
  it('keeps the highest waves met, and counts the places where they are unknown', () => {
    const e = evaluateDeparture(input(constant(12, 90)), NOW, () => 15, [0, 11, 22], (i) => [0.4, null, 0.9][i]);
    expect(e.ok && [e.maxWaveM, e.waveGaps]).toEqual([0.9, 1]);
  });
  it('waves never asked for are unknown', () => {
    const e = evaluateDeparture(input(constant(12, 90)), NOW, () => 15, [0, 11]);
    expect(e.ok && [e.maxWaveM, e.waveGaps]).toEqual([null, 2]);
  });
  it('knows a departure in the dark', () => {
    // 06:20 UTC in December: the sun rises about 08:00
    const e = evaluateDeparture(input(constant(12, 90)), NOW, () => 15, [0]);
    expect(e.ok && [e.light.departureDark, e.light.arrivalDark]).toEqual([true, false]);
  });
});

describe('passages of a departure', () => {
  it('are found on the way, with the stream at the time the boat is there', () => {
    // Southbound through the Raz de Sein, spring tide of 25 December: the stream sets north at 01:30
    const points = [{ lat: 48.12, lon: -4.76 }, { lat: 47.97, lon: -4.76 }];
    const at = (iso: string) => evaluateDeparture({ ...input(constant(12, 90)), points }, Date.parse(iso), () => 15, [0]);
    const night = at('2026-12-25T00:45:00+01:00');
    expect(night.ok && night.passages.map((p) => [p.name, p.against])).toEqual([['Raz de Sein', true]]);
    const morning = at('2026-12-25T07:00:00+01:00');
    expect(morning.ok && morning.passages.map((p) => [p.name, p.against])).toEqual([['Raz de Sein', false]]);
  });
});

describe('judgeDepartures', () => {
  const LIMITS: DepartureLimits = { windMaxKn: 12, gustMaxKn: 17, waveMaxM: 0.8, daylightOnly: true };
  const DAY: PassageLight = { departureDark: false, arrivalDark: false, darkMs: 0, durationMs: 3 * H, sunset: null, sunrise: null };
  const NIGHT: PassageLight = { ...DAY, departureDark: true, arrivalDark: true, darkMs: 3 * H };
  const dep = (i: number, patch: Partial<DepartureOk> = {}): DepartureEval => ({ ok: true, departureMs: i * H, etaMs: (i + 3) * H, durationH: 3, maxWindKn: 10, maxGustKn: 14, gustGaps: 0, maxWaveM: 0.5, waveGaps: 0, light: DAY, passages: [], beatingShare: 0, motorH: 0, ...patch });
  const breaches = (patch: Partial<DepartureOk>, limits = LIMITS) => {
    const r = judgeDepartures([dep(0, patch)], limits).results[0];
    return r.ok ? r.breaches : null;
  };

  it('names each limit crossed', () => {
    expect(breaches({})).toEqual([]);
    expect(breaches({ maxWindKn: 13 })).toEqual(['wind']);
    expect(breaches({ maxGustKn: 31 })).toEqual(['gust']);
    expect(breaches({ maxWaveM: 0.9 })).toEqual(['wave']);
    expect(breaches({ light: { ...DAY, arrivalDark: true, darkMs: 60_000 } })).toEqual(['night']);
  });
  it('a value on the limit respects it, whatever the unit it was stored in', () => {
    expect(breaches({ maxWindKn: 12, maxGustKn: 17, maxWaveM: 0.8 }, { ...LIMITS, windMaxKn: 12 - 1e-9 })).toEqual([]);
  });
  it('the night is allowed when the sailor allows it', () => {
    expect(breaches({ light: NIGHT }, { ...LIMITS, daylightOnly: false })).toEqual([]);
  });
  it('missing gusts or waves never count as good', () => {
    expect(breaches({ maxGustKn: null, gustGaps: 3 })).toEqual(['gustUnknown']);
    expect(breaches({ gustGaps: 1 })).toEqual(['gustUnknown']);
    expect(breaches({ maxWaveM: null, waveGaps: 3 })).toEqual(['waveUnknown']);
    expect(breaches({ maxGustKn: 31, gustGaps: 1 })).toEqual(['gust', 'gustUnknown']);
  });
  const raz: PassageCrossing = { name: 'Raz de Sein', fromMs: 0, toMs: H, stream: { kn: 6, way: 'against', turnMs: null }, against: true, windAgainst: false, across: false };
  it('a passage against a strong stream, or with the wind against it, is not recommended', () => {
    expect(breaches({ passages: [raz] })).toEqual(['stream']);
    expect(breaches({ passages: [{ ...raz, against: false, windAgainst: true }] })).toEqual(['windAgainstStream']);
    expect(breaches({ passages: [{ ...raz, against: false, across: true }] })).toEqual(['crossStream']);
    expect(judgeDepartures([dep(0, { durationH: 2, passages: [raz] }), dep(1)], LIMITS).recommended?.departureMs).toBe(H);
  });
  it('a passage whose stream is unknown does not stop the recommendation, which will say it', () => {
    expect(breaches({ passages: [{ ...raz, stream: null, against: false }] })).toEqual([]);
  });
  it('the fast night departure with 31 kn gusts loses to a slower one within the limits', () => {
    const j = judgeDepartures([dep(0, { durationH: 2.9, maxGustKn: 31, light: NIGHT }), dep(1, { durationH: 6 })], LIMITS);
    expect(j.recommended?.departureMs).toBe(H);
    expect(j.leastBad).toBeNull();
  });
  it('ranks those within the limits by time, the earliest when equal to the minute', () => {
    expect(judgeDepartures([dep(0, { durationH: 5 }), dep(1, { durationH: 4.001 }), dep(2, { durationH: 4 })], LIMITS).recommended?.departureMs).toBe(H);
  });
  it('recommends nothing when none fits, and names the least bad', () => {
    const j = judgeDepartures([dep(0, { maxGustKn: 31 }), dep(1, { maxGustKn: 19 }), dep(2, { maxWaveM: null, waveGaps: 2 })], LIMITS);
    expect(j.recommended).toBeNull();
    expect(j.leastBad?.departureMs).toBe(H);
  });
  it('leaves the non-calculable ones aside', () => {
    const j = judgeDepartures([{ ok: false, departureMs: 0, reason: 'x' }], LIMITS);
    expect([j.recommended, j.leastBad]).toEqual([null, null]);
  });
});

describe('sweepDepartures', () => {
  const now = async () => undefined;
  it('recommends a departure after a calm morning', async () => {
    // calm (2 kn) for 24 h, then a fair 12 kn beam wind
    const wind: WindFn = (_p, t) => ({ twsKn: t < NOW + 24 * H ? 2 : 12, twd: 90 });
    const cands = departureCandidates(NOW);
    const evals = await sweepDepartures({ ...input(wind), maxMs: 6 * 24 * H }, cands, () => 15, [0], { yieldFn: now, waveAt: () => 0.5 });
    expect(evals).toHaveLength(120);
    const { recommended } = judgeDepartures(evals!, { windMaxKn: 20, gustMaxKn: 25, waveMaxM: 2, daylightOnly: true });
    expect(recommended!.departureMs).toBeGreaterThanOrEqual(NOW + 24 * H);
  });
  it('reports progress and stops when cancelled', async () => {
    const seen: number[] = [];
    let cancel = false;
    const res = await sweepDepartures(input(constant(12, 90)), departureCandidates(NOW), noGust, [0], {
      batch: 10,
      yieldFn: now,
      onProgress: (d) => {
        seen.push(d);
        cancel = true;
      },
      isCancelled: () => cancel
    });
    expect(res).toBeNull();
    expect(seen).toEqual([10]);
  });
});

describe('accepted wind of an older version', () => {
  const st = (v: string | null) => {
    let held = v;
    return { getItem: () => held, removeItem: () => void (held = null) };
  };
  it('is handed over once when stricter than the default limit, with gusts to match', () => {
    const s = st('{"maxWindKn":14}');
    const l = takeOlderLimit(DEFAULT_WINDOW_LIMITS, s)!;
    expect(l.windMax * KN_PER_MS).toBeCloseTo(14, 6);
    expect(l.gustMax * KN_PER_MS).toBeCloseTo(18.9, 6);
    expect(l.waveMax).toBe(DEFAULT_WINDOW_LIMITS.waveMax);
    expect(takeOlderLimit(DEFAULT_WINDOW_LIMITS, s)).toBeNull();
  });
  it('is dropped when looser, absent or unreadable', () => {
    for (const v of ['{"maxWindKn":25}', null, '{not json']) expect(takeOlderLimit(DEFAULT_WINDOW_LIMITS, st(v))).toBeNull();
  });
});
