import { describe, expect, it } from 'vitest';
import { courseRefusal, guessMarks, MAX_MARKS, outings, placeAt, steps, trackRefusal, turns } from '../../src/tools/ideal/track';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { HOUR, MIN } from './lived-helpers';
import { RACE, sail, steady, T0 } from './ideal-helpers';

const HOME = { lat: 47.3, lon: -3.4 };
const line = (min: number, kn: number, t0 = T0, from = HOME) => Array.from({ length: min + 1 }, (_, i) => ({ ...destination(from, 90, (kn * KM_PER_NM * i) / 60), t: t0 + i * MIN }));

describe('outings of the logbook', () => {
  it('tells two days apart and leaves out the still time at both ends', () => {
    const still = (t0: number, p = HOME) => Array.from({ length: 30 }, (_, i) => ({ ...p, t: t0 + i * MIN }));
    const first = line(90, 5, T0 + 30 * MIN);
    const days = [...still(T0), ...first, ...still(T0 + 121 * MIN, first[90]), ...line(120, 5, T0 + 24 * HOUR)];
    const o = outings(days);
    expect(o).toHaveLength(2);
    expect([o[0][0].t, o[0][o[0].length - 1].t]).toEqual([T0 + 30 * MIN, T0 + 120 * MIN]);
  });
  it('keeps a stop at sea inside the sail', () => {
    const a = line(60, 5);
    const b = line(60, 5, T0 + 90 * MIN, a[60]);
    expect(outings([...a, ...b])).toHaveLength(1);
  });
  it('is empty without a track', () => expect(outings([])).toEqual([]));
});

describe('tracks that cannot be compared', () => {
  it.each([
    ['short', line(45, 6)],
    ['long', line(37 * 60, 3)],
    ['small', Array.from({ length: 91 }, (_, i) => ({ ...destination(HOME, i * 20, 1), t: T0 + i * MIN }))],
    ['holes', [...line(60, 6), ...line(40, 6, T0 + 90 * MIN, destination(HOME, 90, 15))]]
  ] as const)('%s', (why, points) => expect(trackRefusal([...points])).toBe(why));
  it('takes a coastal race', () => expect(trackRefusal(sail(RACE))).toBeNull());
  it('refuses laps shorter than a mile, a loop without a mark and a course with too many', () => {
    const at = (nm: number) => destination(HOME, 0, nm * KM_PER_NM);
    expect(courseRefusal([at(0), at(0.6), at(0), at(0.6), at(0)])).toBe('laps');
    expect(courseRefusal([at(0), at(0.2)])).toBe('loop');
    expect(courseRefusal([at(0), at(4), at(0)])).toBeNull();
    expect(courseRefusal(Array.from({ length: MAX_MARKS + 3 }, (_, i) => at(i * 2)))).toBe('laps');
  });
});

describe('marks read from the track', () => {
  const points = sail(RACE);
  it.each([270, 255, 285])('are where she left the wind, not where she tacked or gybed (wind given from %i)', (from) => {
    const min = guessMarks(points, steady(12, from)).map((t) => (t - T0) / MIN);
    expect(min).toHaveLength(2);
    expect(Math.abs(min[0] - 100)).toBeLessThan(4);
    expect(Math.abs(min[1] - 140)).toBeLessThan(4);
  });
  it('and the manoeuvres are counted apart', () => expect(turns(steps(points), steady())).toHaveLength(4));
  it('are none on one straight reach', () => expect(guessMarks(sail([{ twa: 90, min: 120 }]), steady())).toEqual([]));
});

it('goes straight across a hole', () => {
  const p = placeAt([{ ...HOME, t: 0 }, { lat: 47.5, lon: -3.2, t: 10 }], 5);
  expect(p.lat).toBeCloseTo(47.4);
});
