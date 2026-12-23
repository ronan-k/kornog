import { describe, expect, it } from 'vitest';
import { BUILTIN_POLARS, DEFAULT_SAIL, bestVmg } from '../../src/tools/polars';
import type { AppContext } from '../../src/app';
import { newMark } from '../../src/race/course';
import { add, bearingOf, fromLocal, MS_PER_KN, polar as vec } from '../../src/race/plane';
import { RaceSession } from '../../src/race/session';
import { RaceTrack } from '../../src/race/store';
import { createWindView, type WindDeps } from '../../src/race/ui-wind';
import type { RaceUi } from '../../src/race/ui-types';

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
const HOUR = 3_600_000;
const POLAR = BUILTIN_POLARS[1];
const at = (x: number, y: number) => fromLocal(O, { x, y });

function rig(storage = new MemStore(), now = GUN - 300_000) {
  const clock = { now };
  const session = new RaceSession({ storage, now: () => clock.now, boat: () => ({ polar: POLAR, sail: DEFAULT_SAIL }) });
  const fix = (x: number, y: number, cog: number | null, kn: number, o: { t?: number; accuracy?: number } = {}) =>
    session.onFix({ ...at(x, y), t: o.t ?? clock.now, accuracy: o.accuracy ?? 3, speed: kn * MS_PER_KN, heading: cog }, { cogDeg: cog, sogKt: kn, moving: kn > 1, source: 'device' });
  const line = () => {
    session.placeEnd('pin', at(-60, 0));
    session.placeEnd('committee', at(60, 0));
  };
  const wind = (twd = 0, twsKn = 12) => session.setWind({ twd, twsKn, sigma: 5, source: 'manual' });
  /** One fix a second at half seconds, five ticks a second: `y` gives the phone's place at a time after the gun, s. */
  const run = (fromS: number, toS: number, y: (s: number) => number, cog: number, kn: number, each?: (s: number) => void) => {
    for (let ms = fromS * 1000; ms <= toS * 1000; ms += 100) {
      clock.now = GUN + ms;
      if (ms % 200 === 0) session.tick();
      if ((((ms % 1000) + 1000) % 1000) === 500) fix(0, y(ms / 1000), cog, kn);
      each?.(ms / 1000);
    }
  };
  return { clock, session, storage, fix, line, wind, run };
}

describe('over at the gun', () => {
  const V = 6 * MS_PER_KN;

  for (const bowM of [5, 8, 10])
    it(`stays over when the phone crosses just after the gun, bow ${bowM} m ahead`, () => {
      const r = rig();
      r.line();
      r.wind();
      r.session.setSetting('bowM', bowM);
      r.session.start('5410');
      const seen: boolean[] = [];
      r.run(-10, 6, (s) => (s - 0.3) * V, 0, 6, (s) => s >= 0.2 && seen.push(r.session.snapshot().ocs));
      expect(new Set(seen)).toEqual(new Set([true]));
      expect(r.session.data.startedAt).toBeNull();
    });

  it('clears once the whole boat is back, and only the next crossing is the start', () => {
    const r = rig();
    r.line();
    r.wind();
    r.session.start('5410');
    r.run(-10, 6, (s) => (s - 0.3) * V, 0, 6);
    // Turned back from 17,6 m over: at 10 s the bow is behind the line, the phone is not yet
    const down = (s: number) => 5.7 * V - (s - 6) * 4;
    r.run(6.1, 10, down, 180, 7.8);
    expect(r.session.snapshot().ocs).toBe(true);
    r.run(10.1, 16, down, 180, 7.8);
    expect(r.session.snapshot().ocs).toBe(false);
    expect(r.session.data.startedAt).toBeNull();
    const low = down(15.5);
    r.run(16.1, 30, (s) => low + (s - 16) * V, 0, 6);
    // The bow, 5 m ahead of the phone, reaches the line
    expect((r.session.data.startedAt! - GUN) / 1000).toBeCloseTo(16 + (-low - 5) / V, 1);
    expect(r.session.snapshot().ocs).toBe(false);
    // Remembered after a reload
    r.session.save();
    expect(rig(r.storage, r.clock.now).session.snapshot().ocs).toBe(false);
  });

  it('is dropped when the committee did not recall her: she started at the gun', () => {
    const r = rig();
    r.line();
    r.wind();
    r.session.start('5410');
    r.run(-10, 6, (s) => (s - 0.3) * V, 0, 6);
    expect(r.session.snapshot().ocs).toBe(true);
    r.session.notRecalled();
    expect(r.session.snapshot().ocs).toBe(false);
    expect(r.session.data.startedAt).toBe(GUN);
    expect(r.session.data.events.filter((e) => e.kind === 'start')).toHaveLength(1);
    r.run(6.1, 20, (s) => s * V, 0, 6);
    expect(r.session.snapshot().ocs).toBe(false);
    expect(r.session.data.events.filter((e) => e.kind === 'start')).toHaveLength(1);
  });

  it('a boat that never goes back still has her marks followed', () => {
    const r = rig();
    r.line();
    r.wind();
    r.session.setCourse({ name: '', marks: [newMark('windward', at(0, 100)), newMark('finish')] });
    r.session.start('5410');
    r.run(-10, 60, (s) => (s - 0.3) * V, 0, 6);
    expect(r.session.data.leg).toBe(1);
    expect(r.session.snapshot().ocs).toBe(true);
  });

  it('a fix that comes between the gun and the next tick does not hide it', () => {
    const r = rig();
    r.line();
    r.wind();
    r.session.start('5410');
    r.clock.now = GUN - 900;
    r.fix(0, -1.2 * V, 0, 6);
    r.clock.now = GUN - 50;
    r.session.tick();
    r.clock.now = GUN + 100;
    r.fix(0, 0.1, 0, 6);
    r.session.tick();
    expect(r.session.snapshot().ocs).toBe(true);
    expect(r.session.data.startedAt).toBeNull();
  });

  it('times a good start at the bow, not at the phone', () => {
    const r = rig();
    r.line();
    r.wind();
    r.session.setSetting('bowM', 8);
    r.session.start('5410');
    r.run(-10, 8, (s) => (s - 4) * V, 0, 6);
    expect((r.session.data.startedAt! - GUN) / 1000).toBeCloseTo(4 - 8 / V, 1);
  });

  it('times no start across a long silence', () => {
    const r = rig();
    r.line();
    r.session.start('5410');
    r.clock.now = GUN - 1000;
    r.session.tick();
    r.fix(0, -10, 0, 1.2);
    r.clock.now = GUN + 600_000;
    r.session.tick();
    r.fix(0, 1000, 0, 5);
    expect(r.session.data.startedAt).toBeNull();
  });
});

describe('beat, reach or run: what the boat can lay over the ground', () => {
  const best = bestVmg(POLAR, 12);
  const markAt = (r: ReturnType<typeof rig>, bearing: number, distM = 1500) => {
    const m = vec(bearing, distM);
    r.session.setCourse({ name: '', marks: [newMark('windward', at(m.x, m.y)), newMark('finish')] });
  };
  const legAt = (bearing: number, prepare: (r: ReturnType<typeof rig>) => void = () => undefined) => {
    const r = rig();
    r.wind();
    prepare(r);
    markAt(r, bearing);
    r.fix(0, 0, best.upwind.twa, 5);
    return r.session.snapshot().leg!;
  };

  for (const over of [1, 4, 8])
    it(`1,5 kn of foul current: a mark ${over} degrees outside the polar's angle is still a beat`, () => {
      const leg = legAt(best.upwind.twa + over, (r) => r.session.setCurrent({ kn: 1.5, to: 180, source: 'manual' }));
      expect(leg.targets!.mode).toBe('beat');
      expect(leg.solution!.starboard.timeS).toBeGreaterThan(0);
      expect(leg.solution!.port.timeS).toBeGreaterThan(0);
      expect(leg.layline!.state).toBe('before');
    });

  it('the same mark without current, or a wider one with it, is laid', () => {
    expect(legAt(best.upwind.twa + 4).targets!.mode).toBe('reach');
    const leg = legAt(62, (r) => r.session.setCurrent({ kn: 1.5, to: 180, source: 'manual' }));
    expect(leg.targets!.mode).toBe('reach');
    // The angle to steer is what brings the boat to the mark once the current is added
    const ground = add(vec(leg.targets!.twa, leg.targets!.speedKn), vec(180, 1.5));
    expect(bearingOf(ground)).toBeCloseTo(62, 0);
  });

  it('uses the tacking angle measured on the water', () => {
    const measured = (r: ReturnType<typeof rig>) => r.session.setTackHeadings(308, 52);
    expect(legAt(46, measured).targets!.mode).toBe('beat');
    expect(legAt(56, measured).targets!.mode).toBe('reach');
  });

  it('a current from astern narrows the angles, a current from leeward makes a run of a wide reach', () => {
    expect(legAt(best.upwind.twa - 3, (r) => r.session.setCurrent({ kn: 1.5, to: 0, source: 'manual' })).targets!.mode).toBe('reach');
    expect(legAt(best.downwind.twa - 3, (r) => r.session.setCurrent({ kn: 1.5, to: 0, source: 'manual' })).targets!.mode).toBe('run');
  });

  it('never says a mark is laid when the current is stronger than the boat', () => {
    for (const bearing of [0, 30, 60]) {
      const leg = legAt(bearing, (r) => r.session.setCurrent({ kn: 9, to: 180, source: 'manual' }));
      expect(leg.targets!.mode).toBe('beat');
      expect(leg.targets!.blocked).toBe(true);
      expect(leg.layline).toBeNull();
    }
  });

  it('does not flicker on the layline', () => {
    const r = rig();
    r.wind();
    markAt(r, best.upwind.twa);
    const modes: string[] = [];
    for (let i = 0; i < 40; i++) {
      r.clock.now += 1000;
      // ±25 m sideways at 1500 m: about one degree either side of the layline
      r.fix(i % 2 ? 25 : -25, 0, best.upwind.twa, 5);
      modes.push(r.session.snapshot().leg!.targets!.mode);
    }
    expect(modes.filter((m, i) => i > 0 && m !== modes[i - 1]).length).toBeLessThanOrEqual(1);
  });
});

describe('a wind from another day', () => {
  const old = () => {
    const a = rig();
    a.wind(20);
    a.session.setTackHeadings(335, 65);
    return rig(a.storage, GUN + 7 * 24 * HOUR);
  };

  it('does not survive a new race', () => {
    const { session: s } = old();
    s.newRace();
    expect(s.data.wind).toBeNull();
    expect(s.data.tackAngle).toBeNull();
    s.setForecast({ twd: 200, twsKn: 20, sigma: 10 });
    expect(s.data.wind).toMatchObject({ twd: 200, twsKn: 20, source: 'forecast' });
  });

  it('takes a current typed by hand away with it', () => {
    const { session: s } = rig();
    s.setCurrent({ kn: 2, to: 90, source: 'manual' });
    s.newRace();
    expect(s.data.current).toBeNull();
    s.setCurrent({ kn: 1, to: 180, source: 'forecast' });
    s.newRace();
    expect(s.data.current).toMatchObject({ kn: 1, to: 180 });
  });

  it('gives way to the forecast after a few hours, its tacking angle with it', () => {
    const { session: s } = old();
    s.setForecast({ twd: 200, twsKn: 20, sigma: 10 });
    expect(s.data.wind).toMatchObject({ twd: 200, source: 'forecast' });
    expect(s.data.tackAngle).toBeNull();
    const r = rig();
    r.wind(35);
    r.clock.now += HOUR;
    r.session.setForecast({ twd: 200, twsKn: 20, sigma: 10 });
    expect(r.session.data.wind).toMatchObject({ twd: 35, source: 'manual' });
  });

  it('is not made young again by a change of strength', () => {
    const { session: s } = old();
    s.setStrength(15);
    expect(s.data.wind!.twsKn).toBe(15);
    s.setForecast({ twd: 200, twsKn: 20, sigma: 10 });
    expect(s.data.wind!.twd).toBe(200);
  });

  it('stepping the strength adds one reading, not one per press', () => {
    const r = rig();
    r.wind(0, 8);
    r.session.setTackHeadings(325, 55);
    r.clock.now += 60_000;
    for (let kn = 9; kn <= 18; kn++) r.session.setStrength(kn);
    expect(r.session.data.log.map((e) => e.twsKn)).toEqual([8, 8, 18]);
  });
});

describe('wind screen', () => {
  const view = (r: ReturnType<typeof rig>) => {
    const said: string[] = [];
    const ui = { ctx: {} as AppContext, session: r.session, say: (t: string) => said.push(t) } as unknown as RaceUi;
    const deps: WindDeps = { window: () => ({ from: r.clock.now, to: r.clock.now + 2 * HOUR }), setStart: () => undefined, hours: () => 2, setHours: () => undefined, state: () => ({ status: 'error' }), reload: () => undefined, forecastCurrent: () => undefined, firstBeat: () => null };
    const v = createWindView(ui, deps);
    document.body.replaceChildren(v.el);
    const show = () => (v.rebuild(), v.update(r.session.snapshot()));
    show();
    const press = (label: string) => {
      [...v.el.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)!.click();
      show();
    };
    return { v, said, press, text: () => v.el.textContent!, show };
  };

  it('a strength alone does not invent a direction', () => {
    const r = rig();
    const { press, said } = view(r);
    press('Force : plus 1');
    expect(r.session.data.wind).toBeNull();
    expect(r.session.data.log).toEqual([]);
    expect(said.join()).toContain('direction');
    r.session.setForecast({ twd: 220, twsKn: 15, sigma: 10 });
    expect(r.session.data.wind).toMatchObject({ twd: 220, source: 'forecast' });
  });

  it('says how old the wind is, with the date when it is not from today', () => {
    const r = rig();
    r.wind(20);
    r.clock.now += 25 * 60_000;
    const { text, show } = view(r);
    expect(text()).toContain('il y a 25 min');
    r.clock.now += 7 * 24 * HOUR;
    show();
    expect(text()).toMatch(/14 juil.*il y a 7 jours/);
  });

  it('lets the measured tacking angle be forgotten', () => {
    const r = rig();
    r.wind(20);
    r.session.setTackHeadings(330, 74);
    const { press, text } = view(r);
    expect(text()).toContain('104°');
    press('Oublier l’angle mesuré');
    expect(r.session.data.tackAngle).toBeNull();
    expect(text()).not.toContain('104°');
  });
});

describe('tacks measured in a current', () => {
  it('the known current is taken off before the wind is read, not added twice', () => {
    const r = rig();
    r.wind(0, 10);
    r.session.setCurrent({ kn: 1, to: 90, source: 'forecast' });
    r.session.start('5410');
    r.clock.now = GUN + 1000;
    let p = { x: 0, y: 0 };
    for (const heading of [315, 45])
      for (let i = 0; i < 40; i++) {
        const v = add(vec(heading, 5), vec(90, 1));
        p = add(p, { x: v.x * MS_PER_KN, y: v.y * MS_PER_KN });
        r.clock.now += 1000;
        r.fix(p.x, p.y, bearingOf(v), Math.hypot(v.x, v.y));
      }
    const w = r.session.data.wind!;
    expect(w.source).toBe('tacks');
    expect(Math.min(w.twd, 360 - w.twd)).toBeLessThan(1);
    expect(r.session.data.tackAngle).toBeCloseTo(90, 0);
  });
});

describe('age of a position', () => {
  it('an old position handed over now is old', () => {
    const r = rig();
    r.line();
    r.fix(0, -50, 0, 6, { t: r.clock.now - 60_000 });
    const s = r.session.snapshot();
    expect(s.stale).toBe(true);
    expect(s.toLine).toBeNull();
    expect(s.fixAgeMs).toBe(60_000);
    expect(r.session.ping('pin')).toBe(false);
  });

  it('a burst of old positions on waking is old too', () => {
    const r = rig();
    for (let i = 60; i > 50; i--) r.fix(0, -50, 0, 6, { t: r.clock.now - i * 1000 });
    expect(r.session.snapshot().stale).toBe(true);
  });

  it('a GPS clock that differs from the phone clock is not taken for old positions', () => {
    for (const skew of [-40_000, 40_000]) {
      const r = rig();
      for (let i = 0; i < 8; i++) {
        r.clock.now += 1000;
        r.fix(0, -50, 0, 6, { t: r.clock.now + skew });
      }
      expect(r.session.snapshot().stale).toBe(false);
      expect(r.session.snapshot().fixAgeMs).toBeLessThan(1000);
      r.clock.now += 6000;
      expect(r.session.snapshot().stale).toBe(true);
    }
  });

  it('the error grows while a position is carried forward', () => {
    const r = rig();
    r.line();
    r.session.setSetting('bowM', 0);
    r.session.start();
    r.fix(0, -12, 0, 6);
    const fresh = r.session.snapshot().toLine!.sigmaM;
    expect(fresh).toBeLessThan(4);
    r.clock.now += 4800;
    const s = r.session.snapshot();
    // 14,8 m sailed blind: 2,8 m over is no more than a doubt
    expect(s.toLine!.distM).toBeLessThan(0);
    expect(s.toLine!.sigmaM).toBeGreaterThan(10);
    expect(s.status!.state).toBe('doubt');
  });
});

describe('downwind start', () => {
  const start = (mark: [number, number]) => {
    const r = rig();
    r.wind(0);
    // Pin on the left looking down the course: to the east; the committee end is 20 m nearer the mark
    r.session.placeEnd('pin', at(60, 10));
    r.session.placeEnd('committee', at(-60, -10));
    r.session.setCourse({ name: '', marks: [newMark('leeward', at(...mark))] });
    return r.session.snapshot().bias!;
  };

  it('favours the end nearer the leeward mark, and its ends are not swapped', () => {
    expect(start([0, -1500])).toMatchObject({ favoured: 'committee', swapped: false, start: 'run' });
  });
  it('names no better end when the first leg is a reach', () => {
    const r = rig();
    r.wind(0);
    // Course to the east: the pin, on its left, is the northern end
    r.session.placeEnd('pin', at(10, 60));
    r.session.placeEnd('committee', at(-10, -60));
    r.session.setCourse({ name: '', marks: [newMark('reach', at(1500, 0))] });
    expect(r.session.snapshot().bias).toMatchObject({ favoured: 'neutral', swapped: false, start: 'reach' });
  });
  it('still sees swapped ends on an upwind start', () => {
    const r = rig();
    r.wind(0);
    r.session.placeEnd('pin', at(60, 0));
    r.session.placeEnd('committee', at(-60, 0));
    expect(r.session.snapshot().bias).toMatchObject({ swapped: true, start: 'beat' });
  });
});

describe('track of several races', () => {
  const fill = (track: RaceTrack, n: number, from: number) => {
    for (let i = 0; i < n; i++) track.add({ ...O, t: from + i * 1000, accuracy: 3, speed: null, heading: null });
  };

  it('the race being sailed takes the place of the ones before', () => {
    const r = rig();
    fill(r.session.track, 30_000, GUN - 40_000_000);
    r.session.start('5410');
    r.fix(0, -50, 0, 5);
    expect(r.session.track.points.at(-1)!.t).toBe(r.clock.now);
    expect(r.session.track.full).toBe(false);
  });

  it('the same after a reload in the middle of the race', () => {
    const r = rig();
    fill(r.session.track, 29_999, GUN - 40_000_000);
    r.session.start('5410');
    r.fix(0, -50, 0, 5);
    r.session.save();
    const again = rig(r.storage, r.clock.now + 1000);
    again.fix(0, -50, 0, 5);
    expect(again.session.track.points.map((p) => p.t)).toEqual([r.clock.now, r.clock.now + 1000]);
  });

  it('says so when one race alone fills it', () => {
    const track = new RaceTrack(undefined);
    fill(track, 30_000, GUN);
    expect(track.full).toBe(false);
    fill(track, 1, GUN + 40_000_000);
    expect(track.full).toBe(true);
    track.clear();
    expect(track.full).toBe(false);
  });
});
