import { describe, expect, it } from 'vitest';
import { compare, meanWind, type Comparison } from '../../src/tools/ideal/compare';
import { guessMarks, steps } from '../../src/tools/ideal/track';
import type { TrackPoint } from '../../src/tools/logbook';
import { MIN, type Leg } from './lived-helpers';
import { conditions, POLAR, RACE, SAIL, sail, steady } from './ideal-helpers';

async function judged(points: TrackPoint[], marks = guessMarks(points, steady())): Promise<Comparison> {
  const times = [points[0].t, ...marks, points[points.length - 1].t];
  const [forecast, weaker, stronger] = await Promise.all([12, 10.5, 13.5].map((kn) => conditions(points, times, kn)));
  return compare({ points, times, boat: { polar: POLAR, sail: SAIL }, current: () => null, forecast, weaker, stronger });
}
const min = (ms: number) => ms / MIN;
const total = (c: Comparison) => c.parts.route + c.parts.speed + c.parts.turns;

describe('the gap with the ideal route', () => {
  it('at the full polar on a straight reach there is none to speak of', async () => {
    const c = await judged(sail([{ twa: 90, min: 120 }]));
    expect(Math.abs(min(c.gapMs))).toBeLessThan(3);
    expect(c.verdict).toBe('level');
    expect(c.findings).toEqual([]);
  });

  it('a slow boat on the right road lost it on speed, and the parts add up', async () => {
    const c = await judged(sail(RACE, 0.8));
    expect(c.verdict).toBe('lost');
    expect(min(c.gapMs)).toBeGreaterThan(25);
    expect(c.parts.speed).toBeGreaterThan(0.6 * c.gapMs);
    expect(total(c)).toBeCloseTo(c.gapMs, -2);
    for (const l of c.legs) expect(l.parts.route + l.parts.speed + l.parts.turns).toBeCloseTo(l.actualMs - l.idealMs, -2);
    expect(c.range[0]!).toBeLessThan(c.gapMs);
    expect(c.range[1]!).toBeGreaterThan(c.gapMs);
    expect(c.findings.length).toBeGreaterThan(0);
    expect(c.findings.length).toBeLessThanOrEqual(3);
    expect(c.findings[0]).toMatchObject({ cause: 'speed', sure: true });
  });

  it('a detour at full speed lost it on the route, on the side she went', async () => {
    const legs: Leg[] = [{ twa: 60, min: 50 }, { twa: 120, min: 50 }];
    const points = sail(legs);
    const c = await judged(points, []);
    expect(c.legs[0].parts.route).toBeGreaterThan(5 * MIN);
    expect(c.findings[0].cause).toBe('route');
    // Wind from the west: north-north-west first, then north-north-east, for a place due north
    expect(c.legs[0].apart?.side).toBe('left');
  });

  it('a stop in a long leg is told as a moment', async () => {
    const c = await judged(sail([{ twa: 90, min: 50 }, { twa: 'stop', min: 15 }, { twa: 90, min: 50 }]), []);
    const f = c.findings[0];
    expect(f.cause).toBe('speed');
    expect(min(f.to - f.from)).toBeLessThan(30);
    expect(f.from).toBeLessThan(sail(RACE)[0].t + 52 * MIN);
    expect(f.to).toBeGreaterThan(sail(RACE)[0].t + 60 * MIN);
    expect(min(f.ms)).toBeGreaterThan(10);
  });

  it('faster than the polar is said, without looking for faults', async () => {
    const c = await judged(sail(RACE, 1.25));
    expect(c.verdict).toBe('faster');
    expect(c.findings).toEqual([]);
  });

  it('proves nothing when a weaker wind would not have brought the boat round', async () => {
    const points = sail(RACE, 0.8);
    const times = [points[0].t, points[points.length - 1].t];
    const forecast = await conditions(points, times);
    expect(compare({ points, times, boat: { polar: POLAR, sail: SAIL }, current: () => null, forecast, weaker: null, stronger: null }).verdict).toBe('level');
  });

  it('counts more turns than needed', async () => {
    const legs = RACE.flatMap((l): Leg[] => (l.min === 25 && typeof l.twa === 'number' && Math.abs(l.twa) < 90 ? Array.from({ length: 4 }, (_, k) => ({ twa: (k % 2 ? -1 : 1) * (l.twa as number), min: 6 })) : [l]));
    const c = await judged(sail(legs));
    expect(c.turns).toBeGreaterThan(c.idealTurns);
    expect(c.parts.turns).toBeGreaterThan(0);
  });
});

it('the mean wind is unknown as soon as an hour of it is', () => {
  const s = steps(sail([{ twa: 90, min: 90 }]));
  expect(meanWind(s, steady(9))).toBeCloseTo(9);
  expect(meanWind(s, (_p, t) => (t > s[40].t ? null : { twsKn: 9, twd: 0 }))).toBeNull();
});
