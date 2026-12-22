import { describe, expect, it } from 'vitest';
import { laylineBearings, solveLaylines, timeToLayline } from '../../src/race/laylines';
import { fromLocal } from '../../src/race/plane';
import { performance, targetsFor, throughWater } from '../../src/race/targets';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';

const O = { lat: 47.55, lon: -3.0 };
const at = (x: number, y: number) => fromLocal(O, { x, y });
const base = { twd: 0, angle: 45, speedKn: 6, current: null };

describe('laylines', () => {
  it('mark 1000 m dead upwind, tacks at 45: 707 m and 229 s on each tack', () => {
    const s = solveLaylines({ boat: at(0, 0), mark: at(0, 1000), ...base })!;
    expect(s.starboard.timeS).toBeCloseTo(229.1, 0);
    expect(s.starboard.distM).toBeCloseTo(707, 0);
    expect(s.port.timeS).toBeCloseTo(229.1, 0);
    expect(s.starboard.cog).toBeCloseTo(315, 1);
    expect(s.port.cog).toBeCloseTo(45, 1);
    expect(s.favoured).toBeNull();
  });

  it('1 kn of current to the east: starboard 283 s on course 322,6, port 175 s on course 051', () => {
    // Starboard over the ground (-3,243 ; 4,243) kn, port (5,243 ; 4,243) kn; the northing takes 458,2 s in all
    const s = solveLaylines({ boat: at(0, 0), mark: at(0, 1000), ...base, current: { kn: 1, to: 90 } })!;
    expect(s.starboard.cog).toBeCloseTo(322.6, 1);
    expect(s.port.cog).toBeCloseTo(51.0, 1);
    expect(s.starboard.timeS).toBeCloseTo(283.1, 0);
    expect(s.port.timeS).toBeCloseTo(175.1, 0);
    expect(s.favoured).toBe('starboard');
  });

  it('the longer tack is the favoured one', () => {
    expect(solveLaylines({ boat: at(300, 0), mark: at(0, 1000), ...base })!.favoured).toBe('starboard');
    expect(solveLaylines({ boat: at(-300, 0), mark: at(0, 1000), ...base })!.favoured).toBe('port');
  });

  it('no layline when the current is stronger than the boat upwind', () => {
    // Foul current of 5 kn against 4,24 kn made good: the mark is never reached
    expect(solveLaylines({ boat: at(0, 0), mark: at(0, 1000), ...base, current: { kn: 5, to: 180 } })).toBeNull();
  });

  it('draws the laylines back from the mark along the course over the ground', () => {
    const b = laylineBearings({ ...base, current: { kn: 1, to: 90 } });
    expect(b.starboard).toBeCloseTo(142.6, 1);
    expect(b.port).toBeCloseTo(231.0, 1);
  });

  it('runs downwind too: gybing angles of 150', () => {
    const s = solveLaylines({ boat: at(0, 1000), mark: at(0, 0), twd: 0, angle: 150, speedKn: 6, current: null })!;
    // 1000 m down at 6 kn x cos 30 = 5,196 kn: 374,1 s in all, half on each gybe
    expect(s.starboard.timeS).toBeCloseTo(187, 0);
    expect(s.port.timeS).toBeCloseTo(187, 0);
  });
});

describe('time to the layline on the tack sailed', () => {
  it('gives a range from the wind uncertainty', () => {
    const r = timeToLayline({ boat: at(0, 0), mark: at(0, 1000), ...base }, 'starboard', 5)!;
    expect(r.state).toBe('before');
    expect(r.timeS).toBeCloseTo(229, 0);
    expect(r.minS).toBeLessThan(215);
    expect(r.maxS).toBeGreaterThan(240);
    expect(r.distM).toBeCloseTo(707, 0);
  });
  it('fetching: the mark can be reached on this tack', () => {
    // On starboard at 315 from (600,500): port time is negative
    expect(timeToLayline({ boat: at(600, 500), mark: at(0, 1000), ...base }, 'starboard', 3)!.state).toBe('fetching');
  });
  it('past the layline on port: tack now', () => {
    expect(timeToLayline({ boat: at(600, 500), mark: at(0, 1000), ...base }, 'port', 3)!.state).toBe('past');
  });
});

describe('targets', () => {
  const polar = BUILTIN_POLARS[1];
  const sail = { ...DEFAULT_SAIL, efficiency: 1 };

  it('beating at 12 kn: about 43 degrees, VMG 4,39 kn', () => {
    const t = targetsFor(polar, sail, 12, 10);
    expect(t.mode).toBe('beat');
    expect(t.twa).toBeGreaterThan(41);
    expect(t.twa).toBeLessThan(45);
    expect(t.vmgKn).toBeCloseTo(4.387, 1);
  });

  it('applies the efficiency set with the polars', () => {
    expect(targetsFor(polar, { ...sail, efficiency: 0.8 }, 12, 10).vmgKn!).toBeCloseTo(4.387 * 0.8, 1);
  });

  it('reaching: the angle is the leg, the target its polar speed', () => {
    const t = targetsFor(polar, sail, 12, -90);
    expect(t).toMatchObject({ mode: 'reach', twa: 90 });
    expect(t.speedKn).toBeCloseTo(7.3, 2);
  });

  it('running: gybing angle under 180', () => {
    const t = targetsFor(polar, sail, 12, 178);
    expect(t.mode).toBe('run');
    expect(t.twa).toBeGreaterThan(130);
    expect(t.vmgKn!).toBeGreaterThan(5.3);
  });

  it('percentage of target from VMG when beating', () => {
    const t = targetsFor(polar, sail, 12, 10);
    // 5 kn at 45 degrees: VMG 3,536 kn, 80,6 % of 4,387
    const p = performance(polar, sail, 12, t, { kn: 5, dir: 315 }, 0);
    expect(p.vmgKn).toBeCloseTo(3.536, 2);
    expect(p.percent).toBeCloseTo(80.6, 0);
    expect(p.twa).toBeCloseTo(45, 5);
  });

  it('takes the current off the GPS speed', () => {
    // 6 kn north over the ground with 2 kn of fair current: 4 kn through the water
    expect(throughWater(0, 6, { kn: 2, to: 0 })).toMatchObject({ kn: expect.closeTo(4, 6) });
    expect(throughWater(0, 6, null)).toEqual({ kn: 6, dir: 0 });
  });
});
