import { describe, expect, it } from 'vitest';
import { fromLocal } from '../../src/race/plane';
import { crossingFraction, lineBias, lineGeometry, startStatus, toLine, type LineEnd } from '../../src/race/line';

const O = { lat: 47.55, lon: -3.0 };
const end = (x: number, y: number, acc = 4): LineEnd => ({ ...fromLocal(O, { x, y }), acc, at: 0, by: 'gps' });
/** Committee boat at `m` metres from the pin on a bearing. */
const lineAt = (brg: number, m = 100) => {
  const r = (brg * Math.PI) / 180;
  return { pin: end(0, 0), committee: end(m * Math.sin(r), m * Math.cos(r)) };
};

describe('start line bias', () => {
  it('measures length and bearing, pin to committee', () => {
    const g = lineGeometry(lineAt(80));
    expect(g.lengthM).toBeCloseTo(100, 0);
    expect(g.bearingDeg).toBeCloseTo(80, 0);
  });

  it('wind north, line on 080: committee favoured by 10 degrees and 17,4 m', () => {
    const b = lineBias(lineAt(80), { twd: 0, sigma: 0 });
    expect(b.favoured).toBe('committee');
    expect(b.deg).toBeCloseTo(10, 0);
    expect(b.gainM).toBeCloseTo(17.4, 0);
  });

  it('wind 350, line on 080 is square', () => {
    const b = lineBias(lineAt(80), { twd: 350, sigma: 3 });
    expect(b.deg).toBeLessThan(0.2);
    expect(b.favoured).toBe('neutral');
  });

  it('works across north: 355 favours the pin, 005 the committee', () => {
    expect(lineBias(lineAt(90), { twd: 355, sigma: 0 })).toMatchObject({ favoured: 'pin' });
    expect(lineBias(lineAt(90), { twd: 5, sigma: 0 })).toMatchObject({ favoured: 'committee' });
  });

  it('gives the uncertainty from both ends and the wind, and calls it neutral inside it', () => {
    // Ends ±4 m each over 100 m: atan(5,66 / 100) = 3,24°; with a wind known to ±5°: 5,96°
    const b = lineBias(lineAt(85), { twd: 0, sigma: 5 });
    expect(b.sigmaDeg).toBeCloseTo(5.96, 1);
    expect(b.deg).toBeCloseTo(5, 0);
    expect(b.favoured).toBe('neutral');
  });

  it('gives the same end when the two ends were pinged the wrong way round', () => {
    const { pin, committee } = lineAt(80);
    const b = lineBias({ pin: committee, committee: pin }, { twd: 0, sigma: 0 });
    expect(b.favoured).toBe('pin');
    expect(b.swapped).toBe(true);
    expect(b.deg).toBeCloseTo(10, 0);
  });
});

describe('distance and time to the line', () => {
  const line = { pin: end(0, 0), committee: end(100, 0) };
  const boat = (x: number, y: number, cog: number | null, sogKt: number | null, acc = 5) => ({ ...fromLocal(O, { x, y }), acc, cog, sogKt });

  it('head to the line at 6 kn, phone 10 m behind the bow', () => {
    const r = toLine(line, boat(50, -60, 0, 6), 10, 0);
    expect(r.distM).toBeCloseTo(50, 0);
    expect(r.timeS).toBeCloseTo(16.2, 0);
    expect(r.within).toBe(true);
    // GPS ±5 m, ends ±4 m seen from the middle ±2,83 m: ±5,74 m, so ±1,86 s at 6 kn
    expect(r.sigmaM).toBeCloseTo(5.74, 1);
    expect(r.sigmaS).toBeCloseTo(1.86, 1);
  });

  it('says past which end the bow is, only beyond the GPS error', () => {
    const beyond = (x: number) => toLine(line, boat(x, 0, 90, 6), 0, 0).beyond;
    expect([beyond(-30), beyond(-4), beyond(50), beyond(104), beyond(130)]).toEqual(['pin', null, null, null, 'committee']);
  });

  it('at 45 degrees the bow moves on the course and crosses outside the committee boat', () => {
    const r = toLine(line, boat(50, -60, 45, 6), 10, 0);
    expect(r.distM).toBeCloseTo(52.9, 0);
    expect(r.timeS).toBeCloseTo(24.2, 0);
    expect(r.within).toBe(false);
  });

  it('has no time when sailing away or stopped, but keeps the distance (bow toward the line when stopped)', () => {
    expect(toLine(line, boat(50, -60, 180, 6), 10, 0)).toMatchObject({ timeS: null });
    const stopped = toLine(line, boat(50, -60, null, 0), 10, 0);
    expect(stopped.timeS).toBeNull();
    expect(stopped.distM).toBeCloseTo(50, 0);
  });

  it('is negative on the course side, wherever the course side is', () => {
    expect(toLine(line, boat(50, 20, 0, 5), 0, 0).distM).toBeCloseTo(-20, 0);
    // Downwind start: the course side is south
    expect(toLine(line, boat(50, 20, 180, 5), 0, 180).distM).toBeCloseTo(20, 0);
  });

  it('is measured to the line extended past its ends', () => {
    expect(toLine(line, boat(300, -40, 0, 5), 0, 0).distM).toBeCloseTo(40, 0);
  });

  it('time to burn and what it means', () => {
    const r = toLine(line, boat(50, -60, 0, 6), 10, 0);
    const s = startStatus(r, 30);
    expect(s.burnS).toBeCloseTo(13.8, 0);
    expect(s.state).toBe('early');
    expect(startStatus(r, 16).state).toBe('on-time');
    expect(startStatus(r, 5).state).toBe('late');
  });

  it('over the line before the gun: sure outside the GPS error, doubtful inside it', () => {
    expect(startStatus(toLine(line, boat(50, 20, 0, 5), 0, 0), 20).state).toBe('over');
    expect(startStatus(toLine(line, boat(50, -3, 0, 0.2), 0, 0), 20).state).toBe('doubt');
    expect(startStatus(toLine(line, boat(50, 3, 0, 5), 0, 0), 20).state).toBe('doubt');
    expect(startStatus(toLine(line, boat(50, 20, 0, 5), 0, 0), -5).state).toBe('started');
  });
});

describe('crossing', () => {
  it('finds where a step crosses the segment, and not outside it', () => {
    const p = fromLocal(O, { x: 0, y: 0 });
    const q = fromLocal(O, { x: 100, y: 0 });
    expect(crossingFraction(fromLocal(O, { x: 50, y: -3 }), fromLocal(O, { x: 50, y: 1 }), p, q)).toBeCloseTo(0.75, 2);
    expect(crossingFraction(fromLocal(O, { x: 150, y: -3 }), fromLocal(O, { x: 150, y: 1 }), p, q)).toBeNull();
    expect(crossingFraction(fromLocal(O, { x: 50, y: -3 }), fromLocal(O, { x: 50, y: -1 }), p, q)).toBeNull();
  });
});
