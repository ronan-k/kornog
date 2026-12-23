import { describe, expect, it } from 'vitest';
import { newMark, type Course } from '../../src/race/course';
import { boatStyle, gapAt, MAX_RIVALS, passages, standings } from '../../src/race/fleet';
import type { TrackPoint } from '../../src/tools/logbook';

const O = { lat: 47.53, lon: -3.02 };
const M = 111_195;
const at = (x: number, y: number) => ({ lat: O.lat + y / M, lon: O.lon + x / (M * Math.cos((O.lat * Math.PI) / 180)) });
const T0 = Date.UTC(2026, 11, 26, 13, 0);
/** Sails through these places at 3 m/s, a fix every other second. */
function sail(places: [number, number][], t = T0, ms = 3): TrackPoint[] {
  const out: TrackPoint[] = [{ ...at(...places[0]), t }];
  for (let i = 1; i < places.length; i++) {
    const [[x0, y0], [x1, y1]] = [places[i - 1], places[i]];
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / ms / 2));
    for (let k = 1; k <= n; k++) out.push({ ...at(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n), t: (t += 2000) });
  }
  return out;
}
const line = { pin: at(-60, 0), committee: at(60, 0) };
/** Twice round: windward 1000 m up, gate close above the line, finish on the line. */
const course: Course = {
  name: '',
  marks: [newMark('windward', at(0, 1000)), newMark('gate', at(-30, 120), at(30, 120)), newMark('windward', at(0, 1000)), newMark('finish', line.pin, line.committee)]
};
const lap: [number, number][] = [[10, 1010], [-10, 1010], [0, 60], [20, 60]];
const race: [number, number][] = [[0, -30], [0, 200], ...lap, [10, 1010], [-10, 1010], [0, -40]];
const at1 = (p: (number | null)[], i: number) => (p[i]! - T0) / 1000;

describe('when a boat passed each mark', () => {
  it('start, both laps and finish, from the track alone', () => {
    const p = passages(sail(race), course, line, T0);
    expect(p).toHaveLength(5);
    expect(at1(p, 0)).toBeCloseTo(10, 0);
    expect(at1(p, 1)).toBeGreaterThan(340);
    expect(at1(p, 1)).toBeLessThan(355);
    for (let i = 1; i < 5; i++) expect(p[i]!).toBeGreaterThan(p[i - 1]!);
    // Near the line at the start she already went through the gate: that one does not count
    expect(at1(p, 2)).toBeGreaterThan(600);
    expect(at1(p, 4)).toBeCloseTo((T0 + 0 - T0) / 1000 + (sail(race).at(-1)!.t - T0) / 1000 - 40 / 3, 0);
  });
  it('a mark passed far off is unknown, and does not shift the others', () => {
    const wide = race.map(([x, y], i): [number, number] => (i === 2 || i === 3 ? [x + 300, y] : [x, y]));
    const p = passages(sail(wide), course, line, T0);
    expect(p[1]).toBeNull();
    expect(p[2]).not.toBeNull();
    expect(p[3]!).toBeGreaterThan(p[2]!);
    expect(p[4]).not.toBeNull();
  });
  it('retired after the first lap: nothing afterwards; without a gun or a line, no start time', () => {
    const p = passages(sail(race.slice(0, 6)), course, line, T0);
    expect(p.slice(3)).toEqual([null, null]);
    expect(passages(sail(race), course, line, null)[0]).toBeNull();
    expect(passages(sail(race), course, null, T0)[0]).toBeNull();
    expect(passages([], course, line, T0)).toEqual([null, null, null, null, null]);
    expect(passages(sail(race), { name: '', marks: [newMark('windward')] }, line, T0)[1]).toBeNull();
  });
  it('over before the gun, the start is her return, not the early crossing', () => {
    const early = sail([[0, -30], [0, 30], [0, -30], [0, 300]], T0 - 15_000);
    expect(at1(passages(early, course, line, T0), 0)).toBeCloseTo(-15 + 150 / 3, 0);
  });
});

describe('order and gaps', () => {
  it('at each mark: rank, and seconds behind the first there', () => {
    const s = standings([[T0, T0 + 100_000, null], [T0 + 4000, T0 + 90_000, T0 + 200_000], [null, T0 + 100_000, null]]);
    expect(s[0]).toEqual([{ rank: 1, gapS: 0 }, { rank: 2, gapS: 10 }, null]);
    expect(s[1]).toEqual([{ rank: 2, gapS: 4 }, { rank: 1, gapS: 0 }, { rank: 1, gapS: 0 }]);
    // Same time, same rank
    expect(s[2]).toEqual([null, { rank: 2, gapS: 10 }, null]);
  });
  it('at a moment: metres along the leg, or marks when she is on another leg', () => {
    const a = sail(race);
    const b = sail(race, T0 + 20_000);
    const [pa, pb] = [passages(a, course, line, T0), passages(b, course, line, T0)];
    const same = gapAt({ points: b, passed: pb }, { points: a, passed: pa }, T0 + 200_000, 0)!;
    expect(same).toMatchObject({ marks: 0 });
    expect(same.aheadM).toBeCloseTo(-60, -1);
    expect(gapAt({ points: b, passed: pb }, { points: a, passed: pa }, pa[1]! + 5000, 0)).toMatchObject({ marks: -1 });
    expect(gapAt({ points: b, passed: pb }, { points: a, passed: pa }, T0 + 1000, 0)).toBeNull();
  });
});

it('ten boats: no two share both colour and line', () => {
  const all = Array.from({ length: MAX_RIVALS }, (_, i) => boatStyle(i));
  expect(MAX_RIVALS).toBe(9);
  expect(new Set(all.map((s) => `${s.token}${s.line}`)).size).toBe(MAX_RIVALS);
  // Three colours only: more of them, and some eyes mix two up
  expect(new Set(all.map((s) => s.token)).size).toBe(3);
});
