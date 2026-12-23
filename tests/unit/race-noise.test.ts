import { describe, expect, it } from 'vitest';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';
import type { TrackPoint } from '../../src/tools/logbook';
import { analyse, legAxis } from '../../src/race/analysis';
import { newMark, type Course } from '../../src/race/course';
import { fromLocal, MS_PER_KN, offset } from '../../src/race/plane';
import { RaceSession } from '../../src/race/session';

const O = { lat: 47.55, lon: -3.0 };
const GUN = Date.UTC(2026, 6, 14, 12, 5, 0);
const HOUR = 3_600_000;
const at = (x: number, y: number) => fromLocal(O, { x, y });

/** Same numbers every run: uniform, then normal. */
function noise(seed: number) {
  let s = seed;
  const uniform = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

/** A phone's error: a few metres that wander over half a minute, and some jitter on top. */
function gpsError(seed: number, sigmaM = 4, jitterM = 0.7) {
  const g = noise(seed);
  const keep = Math.exp(-1 / 30);
  const push = Math.sqrt(1 - keep * keep) * sigmaM;
  let [x, y] = [sigmaM * g(), sigmaM * g()];
  return () => {
    x = x * keep + push * g();
    y = y * keep + push * g();
    return { x: x + jitterM * g(), y: y + jitterM * g() };
  };
}

function rig(course: Course = { name: '', marks: [newMark('windward', at(0, 1000)), newMark('leeward', at(0, 100))] }) {
  const map = new Map<string, string>();
  const clock = { now: GUN - 60_000 };
  /** The page opened again on what it kept. */
  const again = () => new RaceSession({ storage: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) }, now: () => clock.now, boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });
  const s = again();
  s.setWind({ twd: 0, twsKn: 12, sigma: 5, source: 'manual' });
  s.setSetting('bowM', 0);
  s.setCourse(course);
  s.placeEnd('pin', at(-50, 0));
  s.placeEnd('committee', at(50, 0));
  const fix = (x: number, y: number, cog: number | null, kn: number, t = clock.now) => s.onFix({ ...at(x, y), t, accuracy: 5, speed: kn * MS_PER_KN, heading: cog }, { cogDeg: cog, sogKt: kn, moving: kn > 1, source: 'device' });
  const wait = (ms: number) => {
    clock.now += ms;
    s.tick();
  };
  /** One fix a second on a straight course. */
  const sail = (x: number, y: number, cog: number, kn: number, seconds: number) => {
    const v = kn * MS_PER_KN;
    const a = (cog * Math.PI) / 180;
    for (let i = 1; i <= seconds; i++) {
      wait(1000);
      fix(x + v * i * Math.sin(a), y + v * i * Math.cos(a), cog, kn);
    }
    return { x: x + v * seconds * Math.sin(a), y: y + v * seconds * Math.cos(a) };
  };
  return { s, clock, fix, wait, sail, again };
}

describe('the track of a real phone', () => {
  const jittery = (sigmaM: number, jitterM: number): TrackPoint[] => {
    const e = gpsError(3, sigmaM, jitterM);
    let p = O;
    return Array.from({ length: 1200 }, (_, i) => {
      p = offset(p, i < 600 ? 315 : 45, 5 * MS_PER_KN);
      const d = e();
      return { ...fromLocal(p, d), t: GUN + i * 1000 };
    });
  };
  for (const [name, sigma, jitter] of [['wandering', 4, 0.7], ['jumping', 1, 3]] as const)
    it(`${name}: the error of each fix is not counted as distance sailed`, () => {
      const a = analyse(jittery(sigma, jitter), { windAt: () => ({ twd: 0, twsKn: 12 }), polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL });
      const sailed = 1199 * 5 * MS_PER_KN;
      expect(a.distanceM / sailed).toBeGreaterThan(0.95);
      expect(a.distanceM / sailed).toBeLessThan(1.08);
      expect(a.meanKn).toBeLessThan(5.4);
    });
  it('the best speed is what she held, not the luckiest jump of the GPS', () => {
    for (const [sigma, jitter] of [[4, 0.7], [1, 3]] as const) {
      const a = analyse(jittery(sigma, jitter), { windAt: () => ({ twd: 0, twsKn: 12 }), polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL });
      expect(a.bestKn!).toBeGreaterThan(4.9);
      expect(a.bestKn!).toBeLessThan(6);
    }
  });
  it('a surge held half a minute is kept; a lone fix 40 m away is not one', () => {
    let p = O;
    const track: TrackPoint[] = Array.from({ length: 400 }, (_, i) => ({ ...(p = offset(p, 90, (i >= 200 && i < 235 ? 9 : 5) * MS_PER_KN)), t: GUN + i * 1000 }));
    const best = (t: TrackPoint[]) => analyse(t, { windAt: () => ({ twd: 0, twsKn: 12 }), polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }).bestKn!;
    expect(best(track)).toBeCloseTo(9, 1);
    const calm = track.slice(0, 190);
    expect(best(calm.map((x, i) => (i === 100 ? { ...offset(x, 90, 40), t: x.t } : x)))).toBeLessThan(5.6);
    expect(analyse(track.slice(0, 20), { windAt: () => ({ twd: 0, twsKn: 12 }), polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }).bestKn).toBeNull();
  });
});

describe('the start', () => {
  const finishOnly = (): Course => ({ name: '', marks: [{ ...newMark('finish'), at: at(-50, 0), at2: at(50, 0) }] });

  it('on the line at the gun, within the GPS error, is a start: the finish on the same line is seen', () => {
    const { s, clock, sail } = rig(finishOnly());
    s.start('free', 1);
    clock.now = GUN - 20_000;
    // 4 m over at the gun: she crossed more than a second before it
    const gun = s.data.timer.gunAt!;
    const n = Math.round((gun - clock.now) / 1000);
    const v = 5 * MS_PER_KN;
    const p = sail(0, 4 - n * v, 0, 5, n + 120);
    expect(s.data.atGun!.distM).toBeLessThan(0);
    expect(s.snapshot().ocs).toBe(false);
    expect(s.data.startedAt).toBe(gun);
    sail(p.x, p.y, 180, 5, 130);
    expect(s.phase).toBe('finished');
  });

  it('a late fix from before the gun does not clear a boat that is over', () => {
    const { s, clock, fix, wait, sail } = rig();
    s.start('free', 1);
    clock.now = GUN - 10_000;
    const gun = s.data.timer.gunAt!;
    const n = Math.round((gun - clock.now) / 1000);
    sail(0, 12 - n * 2.5, 0, 2.5 / MS_PER_KN, n);
    wait(500);
    expect(s.snapshot().ocs).toBe(true);
    fix(0, -15, 0, 5, gun - 8000);
    expect(s.snapshot().ocs).toBe(true);
  });

  it('a boat still over is hardly ever told she is back by the GPS error', () => {
    let over = 0;
    let wrong = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const e = gpsError(seed);
      const { s, clock, fix, wait } = rig();
      s.start('free', 1);
      clock.now = GUN - 5000;
      // Luffing 6 m over for a minute, waiting to know
      const n = Math.round((s.data.timer.gunAt! - clock.now) / 1000) + 60;
      for (let i = 0; i < n; i++) {
        wait(1000);
        const d = e();
        fix(d.x, 6 + d.y, null, 0.3);
      }
      if (!s.data.atGun || s.data.atGun.distM >= -s.data.atGun.sigmaM) continue;
      over++;
      if (s.data.atGun.back) wrong++;
    }
    expect(wrong / over).toBeLessThan(0.05);
  });
});

it('a mark crossed from below at 50 m is not rounded: the beat goes on', () => {
  const { s, clock, sail } = rig();
  s.start('free', 1);
  clock.now = s.data.timer.gunAt! - 5000;
  let p = sail(-300, 640, 45, 5, 1);
  p = sail(p.x, p.y, 45, 5, 200);
  expect(p.x).toBeGreaterThan(57);
  expect(s.data.leg).toBe(0);
  // Then she tacks above the mark and bears away past it: rounded
  p = sail(p.x, p.y, 315, 5, 40);
  sail(p.x, p.y, 200, 5, 60);
  expect(s.data.leg).toBe(1);
});

it('shifts are read against the wind of the day, not of the last race', () => {
  const { s, clock, sail } = rig();
  s.start('free', 1);
  // Last Sunday: wind from 330, measured four times
  for (let i = 0; i < 4; i++) {
    s.setTackHeadings(285, 15);
    clock.now += 10 * 60_000;
  }
  clock.now += 7 * 24 * HOUR;
  s.start('free', 1);
  // Today 0, measured on both tacks
  s.setTackHeadings(315, 45);
  clock.now = s.data.timer.gunAt! + 1000;
  s.tick();
  // 5 degrees headed on port tack against today's wind
  sail(0, 50, 50, 5, 40);
  const snap = s.snapshot();
  expect(snap.shifts!.mean).toBeCloseTo(0, 0);
  expect(snap.lift!.base).toBe('mean');
  expect(snap.lift!.deg).toBeCloseTo(-5, 0);
});

it('a finish touched by mistake on a course of one mark can be taken back', () => {
  const { s, clock } = rig({ name: '', marks: [{ ...newMark('finish'), at: at(-50, 0), at2: at(50, 0) }] });
  s.start('free', 1);
  clock.now = s.data.timer.gunAt! + 60_000;
  s.finish();
  s.moveLeg(-1);
  expect(s.phase).toBe('racing');
  expect(s.data.events.filter((e) => e.kind === 'finish')).toEqual([]);
});

it('after a silence, the speed and angle are those of now', () => {
  const { s, clock, wait, sail } = rig();
  s.start('free', 1);
  clock.now = s.data.timer.gunAt! + 1000;
  s.tick();
  sail(0, 50, 45, 5, 30);
  wait(60_000);
  sail(100, 200, 315, 5, 1);
  const leg = s.snapshot().leg!;
  expect(leg.tack).toBe('starboard');
  expect(leg.perf!.twa).toBeCloseTo(45, 0);
});

it('ahead at the finish is read on the last leg, not on a direction of nothing', () => {
  // Beating to a finish in a southerly: the wind's axis, not its opposite
  let p = O;
  const track: TrackPoint[] = Array.from({ length: 400 }, (_, i) => ({ ...(p = offset(p, 225, 5 * MS_PER_KN)), t: GUN + i * 1000 }));
  const end = track[track.length - 1].t;
  expect(legAxis(track, end - 300_000, 180)).toBe(180);
  expect(legAxis(track, end, 180)).toBe(180);
});

it('a race the browser refuses to keep is said to be only in memory', () => {
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  const s = new RaceSession({ storage: full, now: () => GUN, boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });
  s.start('free', 1);
  expect(s.saved).toBe(false);
});

it('a finish crossed while the page reloads is seen, between the ends as well', () => {
  const course: Course = { name: '', marks: [newMark('windward', at(0, 1000)), { ...newMark('finish'), at: at(-50, 0), at2: at(50, 0) }] };
  const { s, clock, sail, again } = rig(course);
  s.start('free', 1);
  clock.now = s.data.timer.gunAt! + 600_000;
  s.tick();
  s.moveLeg(1);
  sail(0, 60, 180, 5, 18);
  s.save();
  // 10 s without the page: 14 m before the line, then 12 m after it
  const back = again();
  clock.now += 10_000;
  back.onFix({ ...at(0, -12), t: clock.now, accuracy: 5, speed: 5 * MS_PER_KN, heading: 180 }, { cogDeg: 180, sogKt: 5, moving: true, source: 'device' });
  expect(back.phase).toBe('finished');
  expect((clock.now - back.data.finishedAt!) / 1000).toBeCloseTo(4.7, 0);
});
