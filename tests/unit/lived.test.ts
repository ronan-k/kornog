// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { BUILTIN_POLARS } from '../../src/tools/polars';
import { livedFigures, MIN_SAILS, sailCount, type LivedSample } from '../../src/tools/lived';
import { steadyStretches } from '../../src/tools/lived-track';
import type { TrackPoint } from '../../src/tools/logbook';
import { beat, HOUR, MIN, record, upwindAngle, type Leg, type Sail } from './lived-helpers';

const boat = BUILTIN_POLARS[1];
const T0 = Date.UTC(2026, 6, 4, 9);
const DAY = 24 * HOUR;
const WIND = { kn: 12, from: 270 };

const samples = (points: TrackPoint[], wind: LivedSample['wind'], current: (t: number) => LivedSample['current'] = () => null): LivedSample[] =>
  steadyStretches(points).map((s) => ({ t: s.t, s: s.s, kn: s.kn, cog: s.cog, boat: null, wind, current: current(s.t) }));
const sails = (o: Partial<Sail> & { legs: Leg[] }, n = 3, current?: (t: number) => LivedSample['current'], shares?: number[]) =>
  Array.from({ length: n }, (_, i) => samples(record({ polar: boat, share: 0.8, wind: WIND, ...o, t0: T0 + i * DAY, seed: i + 1, ...(shares ? { share: shares[i] } : {}) }), WIND, current)).flat();
const cell = (list: LivedSample[], point: string, from: number) => livedFigures(list, boat).find((f) => f.point === point && f.band.from === from)!;

describe('steady stretches of a track', () => {
  it('leaves out the tacks, the first and last minutes, and the stops', () => {
    const a = upwindAngle(boat, 12);
    const points = record({ polar: boat, share: 0.8, wind: WIND, t0: T0, legs: [{ twa: 90, min: 30 }, { twa: a, min: 8 }, { twa: -a, min: 8 }, { twa: 'stop', min: 30 }, { twa: 90, min: 30 }] });
    const kept = steadyStretches(points);
    const mins = kept.map((s) => [(s.t - s.s * 500 - T0) / MIN, (s.t + s.s * 500 - T0) / MIN]);
    for (const [from, to] of mins) {
      expect(from).toBeGreaterThanOrEqual(10);
      expect(to).toBeLessThanOrEqual(96);
      // No stretch holds a turn, nor the minute after it
      for (const turn of [30, 38, 46, 76]) expect(from >= turn + 0.9 || to <= turn + 0.2).toBe(true);
      expect(to <= 46.5 || from >= 76).toBe(true);
    }
    expect(kept.length).toBeGreaterThanOrEqual(7);
  });

  it('keeps nothing when the course or the speed wanders', () => {
    const legs = Array.from({ length: 30 }, (_, i): Leg => ({ twa: i % 2 ? 70 : 110, min: 2 }));
    expect(steadyStretches(record({ polar: boat, share: 0.8, wind: WIND, t0: T0, legs }))).toEqual([]);
  });

  it('never bridges a hole in the track', () => {
    const points = record({ polar: boat, share: 0.8, wind: WIND, t0: T0, legs: [{ twa: 90, min: 60 }] }).filter((p) => p.t < T0 + 25 * MIN || p.t > T0 + 35 * MIN);
    for (const s of steadyStretches(points)) expect(s.t + s.s * 500 <= T0 + 25 * MIN || s.t - s.s * 500 >= T0 + 35 * MIN).toBe(true);
  });
});

describe('percent of the certificate', () => {
  it.each([{ point: 'upwind', legs: beat(upwindAngle(boat, 12)) }, { point: 'reach', legs: [{ twa: 95, min: 60 }] }, { point: 'downwind', legs: [{ twa: 140, min: 60 }] }] as { point: string; legs: Leg[] }[])('finds the 80 % of the boat, $point, in still water', ({ point, legs }) => {
    const f = cell(sails({ legs }), point, 8);
    expect(f.percent).toBeGreaterThan(78);
    expect(f.percent).toBeLessThan(82);
    expect(f.sails).toBe(3);
  });

  it('finds 80 % in 1.5 kn of stream when the stream is known, on every point of sail', () => {
    // Turns with the tide: one knot and a half at the strongest
    const stream = (t: number) => ({ kn: 1.5 * Math.abs(Math.cos(((t - T0) / (6.2 * HOUR)) * Math.PI)), to: Math.cos(((t - T0) / (6.2 * HOUR)) * Math.PI) > 0 ? 200 : 20 });
    const a = upwindAngle(boat, 12);
    const list = sails({ legs: [...beat(a), { twa: 95, min: 50 }, { twa: 140, min: 50 }], stream }, 3, stream);
    for (const point of ['upwind', 'reach', 'downwind']) {
      const f = cell(list, point, 8);
      expect(f.percent, point).toBeGreaterThan(78);
      expect(f.percent, point).toBeLessThan(82);
    }
  });

  it('says that the stream was unknown when it was, for the figure can then be far off', () => {
    const west = () => ({ kn: 1.5, to: 270 });
    const legs = beat(upwindAngle(boat, 12));
    const blind = cell(sails({ legs, stream: west }), 'upwind', 8);
    expect(blind.percent).toBeGreaterThan(95);
    expect(blind.streamUnknown).toBe(true);
    expect(cell(sails({ legs, stream: west }, 3, west), 'upwind', 8).streamUnknown).toBe(false);
  });

  it('leaves out the very light and the very strong wind, and an unknown wind', () => {
    const list = sails({ legs: [{ twa: 95, min: 60 }] });
    for (const wind of [{ kn: 6, from: 270 }, { kn: 34, from: 270 }, null, undefined]) expect(livedFigures(list.map((s) => ({ ...s, wind })), boat)).toEqual([]);
  });

  it('leaves out the engine straight into the wind', () => {
    expect(livedFigures(sails({ legs: [{ twa: 'motor', min: 90 }] }), boat)).toEqual([]);
  });

  it('leaves out a stream stronger than two knots, whose error would weigh too much', () => {
    expect(livedFigures(sails({ legs: [{ twa: 95, min: 60 }] }, 3, () => ({ kn: 2.4, to: 0 })), boat)).toEqual([]);
  });

  it('gives no figure under three separate sails, and says what is missing', () => {
    const two = cell(sails({ legs: [{ twa: 95, min: 90 }] }, 2), 'reach', 8);
    expect(two.percent).toBeNull();
    expect(two.sails).toBe(2);
    expect(two.missingSails).toBe(MIN_SAILS - 2);
    const short = cell(sails({ legs: [{ twa: 95, min: 34 }] }), 'reach', 8);
    expect(short.percent).toBeNull();
    expect(short.missingSails).toBe(0);
    expect(short.missingS).toBeGreaterThan(0);
  });

  it('takes a day with a stop for lunch as one sail', () => {
    const list = sails({ legs: [{ twa: 95, min: 50 }, { twa: 'stop', min: 180 }, { twa: 95, min: 50 }] }, 1);
    expect(sailCount(list)).toBe(1);
  });

  it('hardly moves for one sail out of four that went wrong', () => {
    const legs: Leg[] = [{ twa: 95, min: 60 }];
    const clean = cell(sails({ legs }, 4), 'reach', 8).percent!;
    const spoilt = cell(sails({ legs }, 4, undefined, [0.8, 0.8, 0.8, 1.3]), 'reach', 8).percent!;
    expect(Math.abs(spoilt - clean)).toBeLessThan(2);
  });

  it('shows a boat faster than her certificate as she is', () => {
    expect(cell(sails({ legs: [{ twa: 95, min: 60 }], share: 1.07 }), 'reach', 8).percent).toBeGreaterThan(104);
  });
});
