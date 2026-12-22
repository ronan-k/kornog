import { describe, expect, it } from 'vitest';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';
import type { Fix } from '../../src/tools/position';
import { MS_PER_KN, fromLocal, toLocal, type Vec } from '../../src/race/plane';
import { newMark } from '../../src/race/course';
import { analyse } from '../../src/race/analysis';
import { TackWatch } from '../../src/race/tack-watch';
import { RaceSession } from '../../src/race/session';
import { loadRace, RACE_KEY } from '../../src/race/store';

class MemStore {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

const O = { lat: 47.55, lon: -3.0 };
const GUN = Date.UTC(2026, 6, 14, 12, 5, 0);
const at = (x: number, y: number) => fromLocal(O, { x, y });

/** A clock, a boat and a session: `sailTo` moves the boat at 1 fix a second and ticks 5 times a second. */
function rig(storage = new MemStore()) {
  const clock = { now: GUN - 300_000 };
  const session = new RaceSession({ storage, now: () => clock.now, boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });
  const boat = { x: 0, y: -80 };
  const heard: number[] = [];
  let n = 0;
  const fix = (cog: number | null, kn: number): Fix => {
    // ±1,5 m of scripted GPS noise
    const noise = [0, 1.5, -1, 0.5, -1.5][n++ % 5];
    return { ...at(boat.x + noise, boat.y - noise), t: clock.now, accuracy: 4, speed: kn * MS_PER_KN, heading: cog };
  };
  const step = (cog: number | null, kn: number) => {
    for (let i = 0; i < 5; i++) {
      clock.now += 200;
      heard.push(...session.tick().map((s) => s.atS));
    }
    session.onFix(fix(cog, kn), { cogDeg: cog, sogKt: kn, moving: kn > 1, source: 'device' });
  };
  const sailTo = (to: Vec, kn: number) => {
    const dx = to.x - boat.x;
    const dy = to.y - boat.y;
    const cog = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
    const steps = Math.max(1, Math.round(Math.hypot(dx, dy) / (kn * MS_PER_KN)));
    const from = { ...boat };
    for (let i = 1; i <= steps; i++) {
      boat.x = from.x + (dx * i) / steps;
      boat.y = from.y + (dy * i) / steps;
      step(cog, kn);
    }
  };
  const wait = (s: number) => {
    for (let i = 0; i < s; i++) step(null, 0);
  };
  return { clock, session, boat, sailTo, wait, heard, storage, step };
}

describe('a whole race, from the warning signal to the finish', () => {
  const r = rig();
  const { session: s } = r;

  it('pre-start: both ends pinged, wind entered, line judged', () => {
    s.setWind({ twd: 0, twsKn: 12, sigma: 5, source: 'manual' });
    s.setSetting('bowM', 0);
    s.start('5410');
    r.sailTo({ x: -50, y: -1 }, 5);
    s.ping('pin');
    r.sailTo({ x: 50, y: 0 }, 5);
    s.ping('committee');
    const snap = s.snapshot();
    expect(snap.geometry!.lengthM).toBeGreaterThan(95);
    expect(snap.geometry!.lengthM).toBeLessThan(106);
    expect(snap.bias!.favoured).toBe('neutral');
    s.setCourse({ name: 'Test', marks: [newMark('windward', at(8, 1171)), { ...newMark('finish'), at: at(-50, 0), at2: at(50, 0) }] });
  });

  it('final approach: the time to burn shrinks to the right moment', () => {
    r.sailTo({ x: 100, y: -140 }, 5);
    // Wait until the run to the line takes exactly the time left: 60 + 141 m of approach
    const approachS = Math.hypot(100 - 40, 140) / (5.4 * MS_PER_KN);
    r.wait(Math.max(0, Math.floor((GUN - r.clock.now) / 1000 - approachS - 3)));
    r.sailTo({ x: 70, y: -70 }, 5.4);
    const snap = s.snapshot();
    expect(snap.toLine!.distM).toBeGreaterThan(60);
    expect(snap.toLine!.timeS!).toBeGreaterThan(20);
    expect(snap.status!.state).toBe('early');
    expect(snap.status!.burnS!).toBeGreaterThan(0);
    expect(snap.status!.burnS!).toBeLessThan(9);
  });

  it('the gun: signals heard once each, start behind the line, crossing timed', () => {
    // Early: she slows down to lose the seconds shown, then sheets in
    r.sailTo({ x: 40, y: 0 }, 4.2);
    r.sailTo({ x: 26, y: 14 }, 5.4);
    expect(r.heard.filter((x) => [240, 60, 0].includes(x))).toEqual([240, 60, 0]);
    const d = s.data;
    expect(d.atGun!.distM).toBeGreaterThan(0);
    expect(d.startedAt! - GUN).toBeGreaterThan(0);
    expect(d.startedAt! - GUN).toBeLessThan(8000);
    expect(s.snapshot().phase).toBe('racing');
  });

  it('beating: near the target, before the layline, and two tacks give the wind', () => {
    r.sailTo({ x: -313.6, y: 353.6 }, 5.2);
    const snap = s.snapshot();
    expect(snap.leg!.targets!.mode).toBe('beat');
    expect(snap.leg!.tack).toBe('starboard');
    expect(snap.leg!.perf!.percent!).toBeGreaterThan(85);
    expect(snap.leg!.perf!.percent!).toBeLessThan(115);
    expect(snap.leg!.layline!.state).toBe('before');
    r.sailTo({ x: 252, y: 919 }, 5.2);
    const tacks = s.data.log.filter((e) => e.source === 'tacks');
    expect(tacks).toHaveLength(1);
    expect(Math.min(tacks[0].twd, 360 - tacks[0].twd)).toBeLessThan(3);
    expect(s.data.wind!.source).toBe('tacks');
    expect(s.data.wind!.twsKn).toBe(12);
  });

  it('on the last tack the mark is laid, then rounded without a touch', () => {
    r.sailTo({ x: 60, y: 1111 }, 5.2);
    expect(s.data.leg).toBe(0);
    r.sailTo({ x: 0, y: 1171 }, 5.2);
    r.sailTo({ x: -60, y: 1171 }, 5.2);
    expect(s.data.leg).toBe(1);
    expect(s.data.events.at(-1)).toMatchObject({ kind: 'mark' });
  });

  it('running: gybe target, then the finish stops the clock', () => {
    r.sailTo({ x: -230, y: 876 }, 5.6);
    expect(s.snapshot().leg!.targets!.mode).toBe('run');
    // On the gybe layline the finish lies straight ahead: no more angle to play
    r.sailTo({ x: -400, y: 580 }, 5.6);
    expect(s.snapshot().leg!.targets!.mode).toBe('reach');
    r.sailTo({ x: 10, y: 5 }, 5.6);
    expect(s.data.finishedAt).toBeNull();
    r.sailTo({ x: 25, y: -20 }, 5.6);
    expect(s.data.finishedAt).not.toBeNull();
    expect(s.snapshot().phase).toBe('finished');
    // About 1,7 km up and 1,45 km down at 5,2 and 5,6 kn
    const min = (s.data.finishedAt! - GUN) / 60_000;
    expect(min).toBeGreaterThan(17);
    expect(min).toBeLessThan(21);
  });

  it('analysis of the recorded track: two tacks and one gybe after the gun', () => {
    const race = s.track.points.filter((p) => p.t >= s.data.startedAt! && p.t <= s.data.finishedAt!);
    expect(race.length).toBeGreaterThan(900);
    const a = analyse(race, { windAt: (t) => s.windAt(t), polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL });
    expect(a.maneuvers.map((m) => m.kind)).toEqual(['tack', 'tack', 'gybe']);
  });

  it('nothing is lost when the page is closed: same race on reopening', () => {
    s.save();
    const again = new RaceSession({ storage: r.storage, now: () => r.clock.now, boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });
    expect(again.data).toEqual(s.data);
    expect(again.track.points.length).toBe(s.track.points.length);
  });
});

describe('start edge cases', () => {
  it('over at the gun: says so, and clears once back behind the line', () => {
    const r = rig();
    const s = r.session;
    s.setWind({ twd: 0, twsKn: 12, sigma: 5, source: 'manual' });
    s.placeEnd('pin', at(-50, 0));
    s.placeEnd('committee', at(50, 0));
    s.start('5410');
    r.wait(285);
    r.boat.y = 25;
    r.wait(17);
    expect(s.data.atGun!.distM).toBeLessThan(-s.data.atGun!.sigmaM);
    expect(s.snapshot().ocs).toBe(true);
    r.sailTo({ x: 0, y: -20 }, 4);
    expect(s.snapshot().ocs).toBe(false);
  });

  it('a silent GPS gives no numbers instead of old ones', () => {
    const r = rig();
    r.session.placeEnd('pin', at(-50, 0));
    r.session.placeEnd('committee', at(50, 0));
    r.session.start('5410');
    r.wait(5);
    expect(r.session.snapshot().toLine).not.toBeNull();
    r.clock.now += 12_000;
    expect(r.session.snapshot().stale).toBe(true);
    expect(r.session.snapshot().toLine).toBeNull();
  });

  it('will not ping an end without a recent fix', () => {
    const r = rig();
    expect(r.session.ping('pin')).toBe(false);
    r.wait(1);
    expect(r.session.ping('pin')).toBe(true);
  });

  it('a new sequence forgets the previous start, not the line nor the course', () => {
    const r = rig();
    r.session.placeEnd('pin', at(-50, 0));
    r.session.start('3210');
    r.wait(200);
    r.session.start('3210');
    expect(r.session.data.atGun).toBeNull();
    expect(r.session.data.line.pin).not.toBeNull();
    expect(r.session.snapshot().phase).toBe('countdown');
  });
});

describe('stored race', () => {
  it('starts clean on rubbish and drops only what is broken', () => {
    const st = new MemStore();
    st.setItem(RACE_KEY, '{"timer":3,"wind":{"twd":"x"},"settings":{"bowM":999,"night":true},"log":[{"t":1,"twd":20,"source":"manual","twsKn":null},{"t":"no"}]}');
    const d = loadRace(st);
    expect(d.timer.gunAt).toBeNull();
    expect(d.wind).toBeNull();
    expect(d.settings.night).toBe(true);
    expect(d.settings.bowM).toBeLessThanOrEqual(30);
    expect(d.log).toHaveLength(1);
    expect(loadRace(undefined).course.marks).toEqual([]);
  });
});

it('the wind entered by hand is not replaced by the forecast', () => {
  const r = rig();
  r.session.setForecast({ twd: 20, twsKn: 10, sigma: 12 });
  expect(r.session.data.wind).toMatchObject({ twd: 20, source: 'forecast' });
  r.session.setWind({ twd: 35, twsKn: 14, sigma: 5, source: 'manual' });
  r.session.setForecast({ twd: 22, twsKn: 11, sigma: 12 });
  expect(r.session.data.wind).toMatchObject({ twd: 35, twsKn: 14, source: 'manual' });
  expect(toLocal(O, O)).toEqual({ x: 0, y: 0 });
});

describe('a race left open', () => {
  it('is closed at its last recorded position when the app comes back a day later', () => {
    const r = rig();
    r.session.start('3210');
    r.wait(200);
    const last = r.session.track.points[r.session.track.points.length - 1].t;
    r.session.save();
    const later = new RaceSession({ storage: r.storage, now: () => last + 24 * 3_600_000, boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });
    later.closeAbandoned();
    expect(later.phase).toBe('finished');
    expect(later.data.finishedAt).toBe(last);
  });

  it('goes on when the page only reloaded', () => {
    const r = rig();
    r.session.start('3210');
    r.wait(200);
    r.session.save();
    const again = new RaceSession({ storage: r.storage, now: () => r.clock.now + 60_000, boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });
    again.closeAbandoned();
    expect(again.phase).toBe('racing');
  });
});

it('manoeuvring before the gun is not read as two tacks', () => {
  const r = rig();
  r.session.setWind({ twd: 0, twsKn: 12, sigma: 5, source: 'manual' });
  r.session.start('5410');
  // Slow and pinching, 336 then 044: a bisector of 010 that is not the wind
  for (let i = 0; i < 40; i++) r.step(336, 3);
  for (let i = 0; i < 40; i++) r.step(44, 3);
  expect(r.session.data.wind).toMatchObject({ twd: 0, source: 'manual' });
});

it('two courses at very different speeds are not two tacks', () => {
  const w = new TackWatch();
  let out = null;
  for (let i = 0; i < 40; i++) out = w.add(i * 1000, 315, 3, 0) ?? out;
  for (let i = 40; i < 80; i++) out = w.add(i * 1000, 45, 6, 0) ?? out;
  expect(out).toBeNull();
});
