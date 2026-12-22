import { describe, expect, it } from 'vitest';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';
import { newMark, type CourseMark } from '../../src/race/course';
import { fromLocal, MS_PER_KN, polar as vec } from '../../src/race/plane';
import { RaceSession } from '../../src/race/session';

const O = { lat: 47.55, lon: -3.0 };
const GUN = Date.UTC(2026, 6, 14, 12, 5, 0);
const at = (x: number, y: number) => fromLocal(O, { x, y });
const SPORT = BUILTIN_POLARS.find((p) => p.label.includes('sport'))!;
const CRUISER = BUILTIN_POLARS[1];
const MARK_Y = 1480;

/** A race just started, wind from the north at 12 knots, one mark straight upwind. The boat sails at one fix a second. */
function race({ polar = CRUISER, marks, twd = 0 }: { polar?: typeof CRUISER; marks?: CourseMark[]; twd?: number } = {}) {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const clock = { now: GUN - 300_000 };
  const open = () => new RaceSession({ storage, now: () => clock.now, boat: () => ({ polar, sail: { ...DEFAULT_SAIL, efficiency: 1 } }) });
  const session = open();
  session.placeEnd('pin', at(-100, 0));
  session.placeEnd('committee', at(100, 0));
  session.setWind({ twd, twsKn: 12, sigma: 5, source: 'manual' });
  session.setSetting('bowM', 0);
  session.setCourse({ name: '', marks: marks ?? [newMark('windward', at(0, MARK_Y)), newMark('leeward', at(0, 100)), { ...newMark('finish'), at: at(-100, 0), at2: at(100, 0) }] });
  session.start('5410');
  const boat = { x: 0, y: -20 };
  const fix = (cog: number | null, kn: number) => session.onFix({ ...at(boat.x, boat.y), t: clock.now, accuracy: 4, speed: kn * MS_PER_KN, heading: cog }, { cogDeg: cog, sogKt: kn, moving: kn > 1, source: 'device' });
  /** Seconds on a course; `deaf` when the GPS gives nothing. */
  const go = (cog: number, kn: number, s: number, deaf = false) => {
    const v = vec(cog, kn * MS_PER_KN);
    for (let i = 0; i < s; i++) {
      clock.now += 1000;
      boat.x += v.x;
      boat.y += v.y;
      session.tick();
      if (!deaf) fix(cog, kn);
    }
  };
  const wait = (s: number) => {
    for (let i = 0; i < s; i++) {
      clock.now += 1000;
      session.tick();
      fix(null, 0);
    }
  };
  const put = (x: number, y: number) => Object.assign(boat, { x, y });
  const snap = () => session.snapshot();
  return { session, clock, boat, go, wait, put, snap, open };
}

/** Racing, the start behind her, with the angle between her tacks measured at 90 degrees. */
function measured() {
  const r = race();
  r.wait(300);
  r.go(315, 6, 60);
  r.go(45, 6, 40);
  expect(r.session.data.tackAngle).toBeCloseTo(90, 0);
  return r;
}

describe('lifts and headers', () => {
  it('no header is called before the first tack when the wind has not moved', () => {
    const r = race({ polar: SPORT });
    r.wait(300);
    r.go(315, 6, 60);
    // Steady at 45 degrees where the polar says 36: that is this boat, not a shift
    expect(Math.abs(r.snap().lift?.deg ?? 0)).toBeLessThan(1);
    expect(r.snap().low).toBeCloseTo(9, 0);
  });

  it('before the first tack, a shift is told against the course she had settled on', () => {
    const r = race({ polar: SPORT });
    r.wait(300);
    r.go(315, 6, 60);
    r.go(305, 6, 15);
    expect(r.snap().lift).toMatchObject({ base: 'tack', sure: true });
    expect(r.snap().lift!.deg).toBeCloseTo(-10, 0);
  });

  it('a reach away from the wind is no reference', () => {
    const r = race();
    r.wait(300);
    r.go(290, 6, 40);
    expect(r.snap().lift).toBeNull();
    r.go(315, 6, 15);
    expect(r.snap().lift).toBeNull();
  });

  for (const deg of [14, 20, 30])
    it(`a header of ${deg} degrees still speaks, and owns up that bearing away looks the same`, () => {
      const r = measured();
      r.go(45 + deg, 6, 20);
      expect(r.snap().lift!.deg).toBeLessThan(-deg + 3);
      expect(r.snap().lift).toMatchObject({ base: 'mean', sure: false });
    });

  for (const deg of [12, 20, 30])
    it(`a lift of ${deg} degrees at full speed is a lift`, () => {
      const r = measured();
      r.go(45 - deg, 6, 20);
      expect(r.snap().lift!.deg).toBeGreaterThan(deg - 3);
      expect(r.snap().lift!.sure).toBe(true);
    });

  it('higher but much slower may only be pinching', () => {
    const r = measured();
    r.go(31, 3.6, 25);
    expect(r.snap().lift).toMatchObject({ sure: false });
  });

  it('a wind entered 12 degrees off is no header once two tacks have measured it', () => {
    const r = race({ twd: 12 });
    r.wait(300);
    r.go(315, 6, 60);
    r.go(45, 6, 40);
    expect(Math.abs(r.snap().lift!.deg)).toBeLessThan(2);
    r.go(315, 6, 30);
    expect(Math.abs(r.snap().lift!.deg)).toBeLessThan(2);
  });

  it('reaching or running away, she is not « lower than the polar »', () => {
    const r = race();
    r.wait(300);
    r.go(315, 6, 30);
    r.go(210, 6, 20);
    expect(r.snap().low).toBeNull();
  });

  it('says nothing while she turns', () => {
    const r = measured();
    for (let h = 45; h >= -45; h -= 15) {
      r.go((h + 360) % 360, 4, 1);
      if (h < 30) expect(r.snap().lift).toBeNull();
    }
  });
});

describe('time to the layline', () => {
  /** What is really left: seconds on this tack before the other one, at the same angle and speed, lays the mark. */
  const left = (r: ReturnType<typeof race>, kn: number) => (MARK_Y - r.boat.y + r.boat.x) / 2 / (kn * MS_PER_KN * Math.SQRT1_2);

  it('is counted at the speed and the angle she sails', () => {
    const r = race();
    r.wait(300);
    r.go(315, 6, 60);
    const l = r.snap().leg!;
    expect(l.sailed).toBe(true);
    expect(Math.abs(l.layline!.timeS - left(r, 6))).toBeLessThan(5);
    expect(l.layline!.minS).toBeLessThan(left(r, 6));
    expect(l.layline!.maxS!).toBeGreaterThan(left(r, 6));
    // It then runs down with the clock
    r.go(315, 6, 60);
    expect(Math.abs(l.layline!.timeS - r.snap().leg!.layline!.timeS - 60)).toBeLessThan(3);
  });

  it('says when it is only the target speed, with a wider margin', () => {
    const r = race();
    r.wait(300);
    r.go(315, 3, 4);
    const l = r.snap().leg!;
    expect(l.sailed).toBe(false);
    expect(l.layline!.maxS! - l.layline!.minS).toBeGreaterThan(0.2 * l.layline!.timeS);
  });

  it('keeps her own speed through a tack, not the polar’s', () => {
    const r = race();
    r.wait(300);
    r.go(315, 6, 60);
    r.go(0, 3, 5);
    expect(r.snap().leg!.sailed).toBe(true);
  });

  it('measured tacks and a sure shift: the other tack turns with the wind', () => {
    const r = measured();
    // Wind now from 010: port on 055, starboard on 325
    r.go(55, 6, 20);
    const l = r.snap().leg!;
    const [s, p] = [vec(325, 6 * MS_PER_KN), vec(55, 6 * MS_PER_KN)];
    const [dx, dy] = [-r.boat.x, MARK_Y - r.boat.y];
    const real = (s.x * dy - s.y * dx) / (s.x * p.y - s.y * p.x);
    expect(Math.abs(l.layline!.timeS - real)).toBeLessThan(6);
  });
});

describe('a mark the phone did not see her round', () => {
  const toMark = () => {
    const r = race();
    r.wait(300);
    r.go(0, 6, 5);
    r.put(110, MARK_Y - 110);
    r.go(315, 6, 10);
    return r;
  };

  it('is asked about once the GPS is back and she is leaving it', () => {
    const r = toMark();
    r.go(315, 6, 35, true);
    r.go(210, 6, 25, true);
    expect(r.snap().ask).toBeNull();
    r.go(210, 6, 15);
    expect(r.session.data.leg).toBe(0);
    expect(r.snap().ask).toMatchObject({ kind: 'windward' });
    r.session.answerPassed(true);
    expect(r.session.data.leg).toBe(1);
    expect(r.session.data.events.at(-1)).toMatchObject({ kind: 'mark' });
    expect(r.session.data.events.at(-1)!.t).toBeLessThan(r.clock.now - 15_000);
    expect(r.snap().ask).toBeNull();
  });

  it('is asked about even when the page was reloaded meanwhile', () => {
    const r = toMark();
    r.session.save();
    r.go(315, 6, 35, true);
    r.go(210, 6, 25, true);
    const again = r.open();
    const v = vec(210, 6 * MS_PER_KN);
    for (let i = 0; i < 15; i++) {
      r.clock.now += 1000;
      r.boat.x += v.x;
      r.boat.y += v.y;
      again.onFix({ ...at(r.boat.x, r.boat.y), t: r.clock.now, accuracy: 4, speed: 3, heading: 210 }, { cogDeg: 210, sogKt: 6, moving: true, source: 'device' });
    }
    expect(again.snapshot().ask).not.toBeNull();
  });

  it('is not asked about when she could not have been there and back', () => {
    const r = race();
    r.wait(300);
    r.go(0, 6, 5);
    r.put(300, MARK_Y - 500);
    r.go(45, 6, 10);
    r.go(135, 6, 40, true);
    r.go(135, 6, 30);
    expect(r.snap().ask).toBeNull();
  });

  it('« no » is the end of it until she comes back to the mark', () => {
    const r = toMark();
    r.go(315, 6, 35, true);
    r.go(210, 6, 25, true);
    r.go(210, 6, 15);
    r.session.answerPassed(false);
    r.go(210, 6, 20);
    expect(r.snap().ask).toBeNull();
    expect(r.session.data.leg).toBe(0);
  });

  it('rounded wide, 80 to 200 m off: asked, never counted alone', () => {
    for (const off of [80, 150, 200]) {
      const r = race();
      r.wait(300);
      r.go(0, 6, 5);
      r.put(off, MARK_Y - 300);
      r.go(0, 6, Math.round((300 + off) / 3.087));
      r.go(270, 6, Math.round((2 * off) / 3.087));
      r.go(180, 6, Math.round((off + 220) / 3.087));
      expect(r.session.data.leg).toBe(0);
      expect(r.snap().ask).toMatchObject({ kind: 'windward' });
    }
  });

  it('a tack 150 m short of the mark raises no question', () => {
    const r = race();
    r.wait(300);
    r.go(0, 6, 5);
    r.put(-300, MARK_Y - 450);
    const asked: boolean[] = [];
    for (let i = 0; i < 200; i++) {
      r.go(i < 130 ? 45 : 315, 6, 1);
      asked.push(r.snap().ask !== null);
    }
    expect(asked).not.toContain(true);
  });
});

describe('a start line left on one side', () => {
  const outside = () => {
    const r = race();
    r.put(-160, -60);
    r.wait(300);
    r.go(0, 6, 40);
    return r;
  };

  it('is told while she can go back', () => {
    const r = outside();
    expect(r.snap().missedLine).toBe(true);
    r.go(180, 6, 45);
    expect(r.snap().missedLine).toBe(false);
  });

  it('is remembered after a reload, and can be dismissed', () => {
    const r = outside();
    r.session.save();
    const again = r.open();
    expect(again.snapshot().missedLine).toBe(true);
    again.dismissMissedLine();
    expect(again.snapshot().missedLine).toBe(false);
    r.session.dismissMissedLine();
    r.go(0, 6, 20);
    expect(r.snap().missedLine).toBe(false);
  });

  it('is not told after a good start, nor when the GPS was silent at the line, nor after the first mark', () => {
    const good = race();
    good.wait(300);
    good.go(0, 6, 40);
    expect(good.session.data.startedAt).not.toBeNull();
    expect(good.snap().missedLine).toBe(false);
    const deaf = race();
    deaf.wait(300);
    deaf.go(0, 6, 20, true);
    deaf.go(0, 6, 20);
    expect(deaf.snap().missedLine).toBe(false);
    const late = outside();
    late.session.moveLeg(1);
    expect(late.snap().missedLine).toBe(false);
  });
});
