import { describe, expect, it } from 'vitest';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';
import { newMark, requiredSide, type Course, type Side } from '../../src/race/course';
import { fromLocal, MS_PER_KN } from '../../src/race/plane';
import { RaceSession } from '../../src/race/session';

const O = { lat: 47.55, lon: -3.0 };
const GUN = Date.UTC(2026, 6, 14, 12, 5, 0);
const at = (x: number, y: number) => fromLocal(O, { x, y });
type P = [number, number];

/** A race under way, sailed along straight lines at 5 knots, one fix a second. */
function race(course: Course, from: P = [0, -20]) {
  const map = new Map<string, string>();
  const clock = { now: GUN - 60_000 };
  const s = new RaceSession({ storage: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) }, now: () => clock.now, boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });
  s.setWind({ twd: 0, twsKn: 12, sigma: 5, source: 'manual' });
  s.setSetting('bowM', 0);
  s.placeEnd('pin', at(-50, 0));
  s.placeEnd('committee', at(50, 0));
  s.setCourse(course);
  s.start('free', 1);
  clock.now = s.data.timer.gunAt! + 1000;
  s.tick();
  let [x, y] = from;
  const to = (...points: P[]) => {
    for (const [a, b] of points) {
      const [dx, dy] = [a - x, b - y];
      const cog = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
      const n = Math.max(1, Math.round(Math.hypot(dx, dy) / (5 * MS_PER_KN)));
      for (let i = 1; i <= n; i++) {
        clock.now += 1000;
        s.tick();
        s.onFix({ ...at(x + (dx * i) / n, y + (dy * i) / n), t: clock.now, accuracy: 4, speed: 5 * MS_PER_KN, heading: cog }, { cogDeg: cog, sogKt: 5, moving: true, source: 'device' });
      }
      [x, y] = [a, b];
    }
  };
  return { s, to };
}
const upDown = (side: Side): Course => ({ name: '', marks: [{ ...newMark('windward', at(0, 1000)), side }, newMark('leeward', at(0, 100))] });
/** Round the top mark leaving it to port (anticlockwise), then to starboard. */
const PORT: P[] = [[300, 700], [20, 980], [10, 1015], [-20, 1005], [-40, 900], [-40, 600]];
const STARBOARD: P[] = PORT.map(([x, y]) => [-x, y]);

describe('a mark left on the wrong side', () => {
  it('is not counted, and the sailor is told which side she left it on', () => {
    const { s, to } = race(upDown('port'));
    to(...STARBOARD);
    expect(s.data.leg).toBe(0);
    expect(s.snapshot().ask).toMatchObject({ kind: 'windward' });
    expect(s.snapshot().wrongSide).toBe('starboard');
  });

  it('left on the right side, either way round, it is counted without a question', () => {
    for (const [side, path] of [['port', PORT], ['starboard', STARBOARD]] as const) {
      const { s, to } = race(upDown(side));
      to(...path);
      expect(s.data.leg, side).toBe(1);
      expect(s.snapshot().ask).toBeNull();
    }
  });

  it('counts once the turn is undone and the mark rounded properly', () => {
    const { s, to } = race(upDown('port'));
    to(...STARBOARD.slice(0, 5));
    expect(s.snapshot().wrongSide).toBe('starboard');
    // Back the way she came, then round the other way
    to([20, 1005], [-10, 1015], [-20, 980], [-60, 900], [60, 900], [20, 980], [10, 1015], [-20, 1005], [-40, 900]);
    expect(s.data.leg).toBe(1);
    expect(s.snapshot().wrongSide).toBeNull();
  });

  it('passed closer than the GPS can tell, the side is not judged', () => {
    const { s, to } = race(upDown('port'));
    to([-4, 980], [-4, 1003], [0, 1006], [5, 995], [10, 900], [0, 700]);
    expect(s.data.leg).toBe(1);
  });

  it('the sailor may say the mark is good: it was not where the map had it', () => {
    const { s, to } = race(upDown('port'));
    to(...STARBOARD);
    s.answerPassed(true);
    expect(s.data.leg).toBe(1);
    expect(s.data.events.at(-1)).toMatchObject({ kind: 'mark', label: 'windward' });
  });

  it('crossing close under the mark on a beat is neither a rounding nor a mistake', () => {
    const { s, to } = race(upDown('port'));
    to([300, 680], [-300, 1280 - 320]);
    expect(s.data.leg).toBe(0);
    const { s: b, to: go } = race(upDown('port'));
    // 15 m under it on starboard tack, short of the layline
    go([250, 735], [-200, 1185 - 15]);
    expect(b.data.leg).toBe(0);
    expect(b.snapshot().wrongSide).toBeNull();
  });
});

describe('a gate', () => {
  const gate = { ...newMark('gate', at(-40, 100), at(40, 100)) };
  it('sailed through downwind: the left-hand mark, looking down, is left to port', () => {
    // Looking down the course (south), east is on the left
    expect(requiredSide(gate, 1, at(0, 1000))).toBe('port');
    expect(requiredSide(gate, 0, at(0, 1000))).toBe('starboard');
    expect(requiredSide(newMark('windward', at(0, 0)), 0, null)).toBe('port');
    expect(requiredSide(gate, 0, null)).toBeNull();
  });

  const down: Course = { name: '', marks: [newMark('windward', at(0, 1000)), gate, newMark('windward', at(0, 1000))] };
  it('rounded from the inside is counted, from the outside it is not', () => {
    const inside = race(down);
    inside.to(...PORT.slice(0, 5));
    expect(inside.s.data.leg).toBe(1);
    inside.to([20, 130], [25, 90], [50, 85], [60, 130], [200, 300]);
    expect(inside.s.data.leg).toBe(2);
    const outside = race(down);
    outside.to(...PORT.slice(0, 5), [60, 130], [55, 90], [35, 85], [20, 130], [0, 300]);
    expect(outside.s.data.leg).toBe(1);
    expect(outside.s.snapshot().wrongSide).toBe('starboard');
  });
});

it('beating, the arrival at the mark counts both tacks, not the straight line', () => {
  const { s, to } = race(upDown('port'));
  to([200, 180]);
  const leg = s.snapshot().leg!;
  const straight = leg.distM / (leg.targets!.speedKn * MS_PER_KN);
  expect(leg.targets!.mode).toBe('beat');
  expect(leg.markTimeS!).toBeCloseTo(leg.solution!.starboard.timeS + leg.solution!.port.timeS, 5);
  expect(leg.markTimeS!).toBeGreaterThan(straight * 1.2);
});

it('reaching, the arrival is the distance at the speed made toward the mark', () => {
  const { s, to } = race({ name: '', marks: [newMark('reach', at(2000, -20))] });
  to([200, -20]);
  const leg = s.snapshot().leg!;
  expect(leg.targets!.mode).toBe('reach');
  expect(leg.markTimeS!).toBeCloseTo(1800 / (5 * MS_PER_KN), -1);
});
