import { describe, expect, it } from 'vitest';
import type { ModelWind } from '../../src/race/briefing';
import { firstBeat } from '../../src/race/first-beat';
import { offset } from '../../src/race/plane';
import { targetsFor } from '../../src/race/targets';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';

const H = 3600;
const T0 = 1_798_286_400;
const from = { lat: 47.53, lon: -3.02 };
const polar = BUILTIN_POLARS[1];
const sail = DEFAULT_SAIL;
/** Direction at each hour from the start. */
const model = (label: string, dirs: number[], kn = 12): ModelWind => ({ label, time: dirs.map((_, i) => T0 + i * H), dir: dirs, speed: dirs.map(() => kn), gust: dirs.map(() => null) });
const beat = (models: ModelWind[], o: { nm?: number; bearing?: number; current?: { kn: number; to: number } | null } = {}) =>
  firstBeat({ models, from, mark: offset(from, o.bearing ?? 0, (o.nm ?? 3) * 1852), startS: T0, polar, sail, current: o.current ?? null });

describe('right or left on the first beat', () => {
  it('a veer in every model: the right pays, and costs if the wind backs instead', () => {
    const r = beat([model('A', [0, 25]), model('B', [2, 30]), model('C', [358, 20])])!;
    expect(r).toMatchObject({ favoured: 'right', right: 3, left: 0, even: 0, total: 3, against: false });
    expect(r.gainS).toBeGreaterThan(30);
    expect(r.lossS).toBeGreaterThan(30);
  });
  it('mirrored wind, mirrored answer', () => {
    const right = beat([model('A', [0, 25]), model('B', [0, 30]), model('C', [0, 20])])!;
    const left = beat([model('A', [0, -25]), model('B', [0, -30]), model('C', [0, -20])].map((m) => ({ ...m, dir: m.dir.map((d) => (d! + 360) % 360) })))!;
    expect(left.favoured).toBe('left');
    expect(left.gainS).toBeCloseTo(right.gainS, -1);
  });
  it('steady wind, or models that disagree evenly: no side', () => {
    expect(beat([model('A', [0, 0]), model('B', [5, 5]), model('C', [355, 355])])).toMatchObject({ favoured: null, even: 3 });
    expect(beat([model('A', [0, 25]), model('B', [0, 25]), model('C', [360, 335]), model('D', [360, 335])])).toMatchObject({ favoured: null, right: 2, left: 2 });
  });
  it('the loss comes from the models that say the opposite, when some do', () => {
    const r = beat([model('A', [0, 25]), model('B', [0, 25]), model('C', [0, 25]), model('D', [360, 330])])!;
    expect(r).toMatchObject({ favoured: 'right', right: 3, left: 1, against: true });
    expect(r.lossS).toBeGreaterThan(r.gainS);
  });
  it('time of the beat close to the way to windward at the best VMG', () => {
    const vmg = targetsFor(polar, sail, 12, 0).vmgKn!;
    const r = beat([model('A', [0, 0, 0]), model('B', [0, 0, 0]), model('C', [0, 0, 0])])!;
    expect(r.beatS).toBeGreaterThan((3 / vmg) * H * 0.98);
    expect(r.beatS).toBeLessThan((3 / vmg) * H * 1.02);
    // A foul current makes it longer
    expect(beat([model('A', [0, 0, 0]), model('B', [0, 0, 0]), model('C', [0, 0, 0])], { current: { kn: 1, to: 180 } })!.beatS).toBeGreaterThan(r.beatS * 1.2);
  });
  it('nothing when it would mean nothing: short leg, no beat, too few models, no wind, no data', () => {
    const veer = [model('A', [0, 25]), model('B', [0, 25]), model('C', [0, 25])];
    expect(beat(veer, { nm: 0.8 })).toBeNull();
    expect(beat(veer, { bearing: 90 })).toBeNull();
    expect(beat(veer.slice(0, 2))).toBeNull();
    expect(beat(veer.map((m) => ({ ...m, speed: [0, 0] })))).toBeNull();
    expect(beat(veer.map((m) => ({ ...m, dir: [null, null] })))).toBeNull();
    expect(beat(veer, { nm: 40 })).toBeNull();
  });
});
