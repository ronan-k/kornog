/** Where the boat was when the gun went: seen, worked out across a silence, in doubt, or unknown. Never silence. */
import { describe, expect, it } from 'vitest';
import { newMark } from '../../src/race/course';
import { fromLocal, MS_PER_KN } from '../../src/race/plane';
import { RaceSession } from '../../src/race/session';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';

const O = { lat: 47.55, lon: -3 };
const T0 = Date.UTC(2026, 6, 14, 12);
const GUN = T0 + 180_000;
const at = (x: number, y: number) => fromLocal(O, { x, y });

interface Sail {
  /** Metres past the line, at a second from the gun. */
  y: (s: number) => number;
  x?: (s: number) => number;
  /** The GPS says nothing at that second. */
  silent?: (s: number) => boolean;
  /** The page does not run at that second. */
  asleep?: (s: number) => boolean;
  from?: number;
  to?: number;
  accuracy?: number;
  each?: (s: number) => void;
}

function rig(map = new Map<string, string>(), start = true) {
  const clock = { now: T0 };
  const open = () => new RaceSession({ storage: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) }, now: () => clock.now, boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });
  const r = { s: open(), clock, reopen: () => void (r.s = open()), sail };
  function sail({ y, x = () => 0, silent, asleep, from = -30, to = 20, accuracy = 4, each }: Sail) {
    for (let k = from; k <= to; k++) {
      clock.now = GUN + k * 1000;
      if (asleep?.(k)) continue;
      if (!silent?.(k)) {
        const [dx, dy] = [x(k + 1) - x(k), y(k + 1) - y(k)];
        const ms = Math.hypot(dx, dy);
        const cog = ms > 0.5 ? ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360 : null;
        r.s.onFix({ ...at(x(k), y(k)), t: clock.now, accuracy, speed: ms, heading: cog }, { cogDeg: cog, sogKt: ms / MS_PER_KN, moving: ms > 0.5, source: 'device' });
      }
      for (let f = 0; f < 4; f++) {
        clock.now = GUN + k * 1000 + f * 250;
        r.s.tick();
      }
      each?.(k);
    }
  }
  if (start) {
    r.s.setSetting('bowM', 0);
    r.s.placeEnd('pin', at(-100, 0));
    r.s.placeEnd('committee', at(100, 0));
    r.s.setWind({ twd: 0, twsKn: 12, sigma: 5, source: 'manual' });
    r.s.setCourse({ name: '', marks: [newMark('windward', at(0, 1500))] });
    r.s.start('3210');
  }
  return r;
}
const startS = (s: RaceSession) => (s.data.startedAt === null ? null : (s.data.startedAt - GUN) / 1000);
const starts = (s: RaceSession) => s.data.events.filter((e) => e.kind === 'start').length;
/** 40 m over at the gun, 5 knots up the course. */
const over = (s: number) => 40 + 2.5 * s;

describe('the gun in a silence of the GPS', () => {
  it('over by more than the error: said as soon as the fixes are back', () => {
    const r = rig();
    r.sail({ y: over, silent: (s) => s > -7 && s < 2, to: 3 });
    expect(r.s.data.atGun!.distM).toBeCloseTo(-40, 0);
    expect(r.s.snapshot().ocs).toBe(true);
    expect(r.s.snapshot().gun).toBeNull();
    expect(r.s.data.startedAt).toBeNull();
  });

  it('a clean crossing in the same silence is a start, timed', () => {
    const r = rig();
    r.sail({ y: (s) => 2.5 * (s - 1), silent: (s) => s > -7 && s < 2 });
    expect(startS(r.s)).toBeCloseTo(1, 1);
    expect(starts(r.s)).toBe(1);
    expect(r.s.snapshot().ocs).toBe(false);
  });

  it('the error grows with the silence and with the speed', () => {
    const sigma = (silent: number, ms: number) => {
      const r = rig();
      r.sail({ y: (s) => ms * s - 60, silent: (s) => s > -silent && s < silent, to: silent });
      return r.s.data.atGun!.sigmaM;
    };
    expect(sigma(3, 2.5)).toBeGreaterThan(sigma(1, 2.5) + 0.3);
    expect(sigma(4, 2.5)).toBeGreaterThan(sigma(3, 2.5) + 0.8);
    expect(sigma(3, 4)).toBeGreaterThan(sigma(3, 2.5) + 0.8);
  });

  it('the fixes on both sides correct a guess carried forward for seconds', () => {
    const r = rig();
    // Heading for the line at 4 s from the gun, she then stops short of it
    const y = (s: number) => (s < -3 ? -4 + 4 * (s + 3) : -4);
    r.sail({ y, silent: (s) => s > -4 && s < 1, to: 0 });
    expect(r.s.data.atGun!.distM).toBeLessThan(0);
    r.sail({ y, from: 1, to: 2 });
    expect(r.s.data.atGun!.distM).toBeGreaterThan(0);
  });

  it('stopped at the last fix, she may have sheeted in since: part of the error', () => {
    const r = rig();
    r.sail({ y: () => -5, silent: (s) => s > -5, to: 0 });
    expect(r.s.data.atGun!.sigmaM).toBeGreaterThan(5);
    expect(r.s.snapshot().gun).toMatchObject({ kind: 'line' });
  });

  it('an old position handed over late, from before the gun, starts nothing', () => {
    const r = rig();
    r.sail({ y: (s) => 1 + 2.5 * s, silent: (s) => s > -4, to: 0 });
    r.s.onFix({ ...at(0, 12), t: GUN - 1000, accuracy: 4, speed: 2.5, heading: 0 }, { cogDeg: 0, sogKt: 5, moving: true, source: 'device' });
    expect(r.s.data.startedAt).toBeNull();
    r.sail({ y: (s) => 14.5 + 2.5 * s, from: 1, to: 2 });
    expect(r.s.snapshot().ocs).toBe(true);
  });

  for (const [name, ms, gap, known] of [['6 kn, 9 s', 3, 9, true], ['6 kn, 14 s', 3, 14, false], ['15 kn, 9 s', 7.7, 9, false], ['drifting, 13 s', 0.6, 13, true]] as const)
    it(`${name} around the gun: ${known ? 'worked out' : 'unknown'}`, () => {
      const r = rig();
      const half = gap / 2;
      r.sail({ y: (s) => ms * s - 5, silent: (s) => s > -Math.ceil(half) && s < Math.floor(half), to: 6 });
      r.sail({ y: (s) => ms * s - 5, from: 7, to: 8 });
      expect(r.s.data.atGun !== null).toBe(known);
      expect(r.s.data.blindGun === null).toBe(known);
    });
});

describe('position at the gun unknown', () => {
  const asleep = (s: number) => s > -20 && s < 5;

  it('asleep across the gun and found on the course side: told, not as a certainty', () => {
    const r = rig();
    r.sail({ y: over, asleep, to: 8 });
    expect(r.s.data.atGun).toBeNull();
    expect(r.s.snapshot().ocs).toBe(false);
    expect(r.s.snapshot().gun).toEqual({ kind: 'unknown', over: true });
    expect(r.s.data.startedAt).toBeNull();
  });

  it('is told while the GPS stays silent, after a moment left to the next fix', () => {
    const r = rig();
    const seen: (string | undefined)[] = [];
    r.sail({ y: over, silent: (s) => s > -10, to: 6, each: (s) => s >= 0 && seen.push(r.s.snapshot().gun?.kind) });
    expect(seen.slice(0, 2)).toEqual([undefined, undefined]);
    expect(seen.slice(3)).toEqual(['unknown', 'unknown', 'unknown', 'unknown']);
    expect(r.s.snapshot().gun).toEqual({ kind: 'unknown', over: false });
  });

  it('wholly behind the line once awake: nothing to fear, and the next crossing is the start', () => {
    const r = rig();
    r.sail({ y: (s) => 2.5 * (s - 12), asleep, to: 6 });
    expect(r.s.snapshot().gun).toBeNull();
    r.sail({ y: (s) => 2.5 * (s - 12), from: 7 });
    expect(startS(r.s)).toBeCloseTo(12, 1);
    expect(r.s.snapshot().gun).toBeNull();
  });

  it('gone back behind the line: no longer told, the start is the second crossing', () => {
    const r = rig();
    const y = (s: number) => (s < 10 ? over(s) : s < 50 ? 65 - 2.5 * (s - 10) : -35 + 2.5 * (s - 50));
    r.sail({ y, asleep, to: 30 });
    expect(r.s.snapshot().gun).not.toBeNull();
    r.sail({ y, from: 31, to: 80 });
    expect(r.s.snapshot().gun).toBeNull();
    expect(startS(r.s)).toBeCloseTo(64, 1);
  });

  it('the page opened again after the gun does not forget it, nor bring back what was answered', () => {
    const map = new Map<string, string>();
    const r = rig(map);
    r.sail({ y: over, to: -10 });
    r.clock.now = GUN + 6000;
    r.reopen();
    expect(r.s.snapshot().gun).toEqual({ kind: 'unknown', over: false });
    r.sail({ y: over, from: 7, to: 9 });
    expect(r.s.snapshot().gun).toEqual({ kind: 'unknown', over: true });
    r.s.notRecalled();
    expect(r.s.snapshot().gun).toBeNull();
    expect(r.s.data.startedAt).toBeNull();
    r.reopen();
    expect(r.s.snapshot().gun).toBeNull();
    expect(r.s.data.blindGun).not.toBeNull();
  });

  it('says nothing of a line laid after the gun, nor without a line', () => {
    const r = rig();
    r.s.clearLine();
    r.sail({ y: over, to: 5 });
    r.s.placeEnd('pin', at(-100, 0));
    r.s.placeEnd('committee', at(100, 0));
    r.sail({ y: over, from: 6, to: 8 });
    expect(r.s.snapshot().gun).toBeNull();
    r.reopen();
    expect(r.s.snapshot().gun).toBeNull();
  });

  it('a new sequence, after a general recall, starts from nothing', () => {
    const r = rig();
    r.sail({ y: over, asleep, to: 8 });
    r.s.start('3210');
    expect(r.s.data.blindGun).toBeNull();
    expect(r.s.snapshot().gun).toBeNull();
  });
});

describe('on the line at the gun, within the GPS error', () => {
  for (const past of [4, 1, -1])
    it(`bow measured ${past} m past the line: started, and the doubt stays`, () => {
      const r = rig();
      r.sail({ y: (s) => past + 2.5 * s, accuracy: 6 });
      expect(startS(r.s)).toBeCloseTo(past > 0 ? 0 : -past / 2.5, 1);
      expect(r.s.snapshot().ocs).toBe(false);
      const g = r.s.snapshot().gun;
      expect(g).toMatchObject({ kind: 'line' });
      expect(g!.kind === 'line' && g!.sigmaM).toBeGreaterThan(6);
    });

  it('ten metres before the line or past an end: no doubt to tell', () => {
    for (const [x, y] of [[0, -10], [130, 0]]) {
      const r = rig();
      r.sail({ x: () => x, y: (s) => y + 2.5 * s });
      expect(r.s.snapshot().gun).toBeNull();
    }
  });

  it('is told while flag X may fly, four minutes, and kept for the review', () => {
    const r = rig();
    const y = (s: number) => 2 + 2.5 * s;
    r.sail({ y, to: 239 });
    expect(r.s.snapshot().gun).not.toBeNull();
    r.sail({ y, from: 240, to: 241 });
    expect(r.s.snapshot().gun).toBeNull();
    r.s.finish();
    expect(r.s.gunDoubt).toMatchObject({ kind: 'line' });
    r.reopen();
    expect(r.s.gunDoubt).toMatchObject({ kind: 'line' });
  });

  it('« not recalled » puts it away; the start stays, the review keeps the doubt', () => {
    const r = rig();
    r.sail({ y: (s) => 2 + 2.5 * s });
    r.s.notRecalled();
    expect(r.s.snapshot().gun).toBeNull();
    expect(startS(r.s)).toBe(0);
    expect(starts(r.s)).toBe(1);
    expect(r.s.gunDoubt).toMatchObject({ kind: 'line' });
  });

  it('still since the start of the clock, her heading unknown: the bow may be over, she is not back', () => {
    const r = rig();
    r.s.setSetting('bowM', 6);
    r.sail({ y: () => -5, to: 5 });
    expect(r.s.snapshot().gun).toMatchObject({ kind: 'line' });
    r.sail({ y: () => -12, from: 6, to: 8 });
    expect(r.s.snapshot().gun).toBeNull();
  });

  it('gone back in doubt, she starts at the second crossing', () => {
    const r = rig();
    const y = (s: number) => (s < 10 ? 2 + 2.5 * s : s < 30 ? 27 - 2.5 * (s - 10) : -23 + 2.5 * (s - 30));
    r.sail({ y, to: 29 });
    expect(r.s.snapshot().gun).toBeNull();
    expect(r.s.data.startedAt).toBeNull();
    r.sail({ y, from: 30, to: 50 });
    expect(startS(r.s)).toBeCloseTo(39.2, 1);
    expect(starts(r.s)).toBe(1);
    expect(r.s.gunDoubt).toBeNull();
  });
});
