import { describe, expect, it } from 'vitest';
import { analyse, compareAt, positionAt, smoothTrack } from '../../src/race/analysis';
import { targetsFor } from '../../src/race/targets';
import { MAX_GPX_BYTES, parseGpx } from '../../src/race/gpx';
import { MS_PER_KN, offset } from '../../src/race/plane';
import { toGpx, type TrackPoint } from '../../src/tools/logbook';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';

const T0 = Date.UTC(2026, 6, 14, 12, 0, 0);
const O = { lat: 47.55, lon: -3.0 };

/** One point a second along legs of [seconds, course, knots]. */
function sail(legs: [number, number, number][], from = O): TrackPoint[] {
  let p = from;
  let t = T0;
  const out: TrackPoint[] = [{ ...p, t }];
  for (const [s, cog, kn] of legs)
    for (let i = 0; i < s; i++) {
      p = offset(p, cog, kn * MS_PER_KN);
      t += 1000;
      out.push({ ...p, t });
    }
  return out;
}
const opts = { windAt: () => ({ twd: 0, twsKn: 12 }), polar: BUILTIN_POLARS[1], sail: { ...DEFAULT_SAIL, efficiency: 1 } };

describe('after the race', () => {
  it('speed and course come back from the positions, over irregular fixes', () => {
    const pts = sail([[60, 315, 6]]).filter((_, i) => i % 3 !== 1);
    const s = smoothTrack(pts)[20];
    expect(s.sogKn).toBeCloseTo(6, 1);
    expect(s.cog).toBeCloseTo(315, 0);
  });

  it('a tack that crawls for 10 s costs about 17 m and 8 s', () => {
    // VMG before and after: 6 kn x cos 45 = 2,183 m/s. In the tack: 10 s at 0,97 kn north (0,5 m/s)
    // Loss: 10 x (2,183 - 0,5) = 16,8 m, or 7,7 s at that VMG
    const a = analyse(sail([[120, 315, 6], [10, 0, 0.97], [120, 45, 6]]), opts);
    expect(a.maneuvers).toHaveLength(1);
    expect(a.maneuvers[0].kind).toBe('tack');
    expect(a.maneuvers[0].to).toBe('port');
    expect(a.maneuvers[0].lossM!).toBeCloseTo(16.8, -0.5);
    expect(a.maneuvers[0].lossS!).toBeCloseTo(7.7, 0);
    expect(Math.abs((a.maneuvers[0].t - T0) / 1000 - 125)).toBeLessThan(6);
  });

  it('tells gybes from tacks, and a bear-away from both', () => {
    const a = analyse(sail([[90, 315, 6], [90, 210, 7], [90, 150, 7]]), opts);
    // 315 → 210 bears away on starboard; 210 → 150 gybes
    expect(a.maneuvers.map((m) => m.kind)).toEqual(['gybe']);
  });

  it('gives no loss when two tacks are too close to measure', () => {
    const a = analyse(sail([[60, 315, 6], [25, 45, 6], [60, 315, 6]]), opts);
    expect(a.maneuvers).toHaveLength(2);
    expect(a.maneuvers[0].lossM).toBeNull();
  });

  it('shares time and distance between points of sail, against the polar', () => {
    const a = analyse(sail([[100, 270, 7.3], [100, 180, 5.3]]), opts);
    const beam = a.byPoint.find((b) => b.point === 'travers')!;
    const run = a.byPoint.find((b) => b.point === 'vent arrière')!;
    expect(beam.share).toBeCloseTo(0.5, 1);
    expect(run.share).toBeCloseTo(0.5, 1);
    // 7,3 kn at 90 degrees and 5,3 kn dead downwind are the polar speeds at 12 kn
    expect(beam.percent).toBeCloseTo(100, -0.5);
    expect(run.meanKn).toBeCloseTo(5.3, 1);
    // The smoothing that takes the GPS error out rounds the corner: a few metres
    expect(Math.abs(a.distanceM / (100 * MS_PER_KN * 12.6) - 1)).toBeLessThan(0.01);
  });

  it('survives an empty track, a single point and a GPS gap', () => {
    expect(analyse([], opts).maneuvers).toEqual([]);
    expect(analyse([{ ...O, t: T0 }], opts).distanceM).toBe(0);
    const a = sail([[60, 315, 6]]);
    const later = sail([[60, 45, 6]], offset(O, 0, 5000)).map((p) => ({ ...p, t: p.t + 30 * 60_000 }));
    // 30 minutes without GPS: the change of tack inside the gap is not invented
    expect(analyse([...a, ...later], opts).maneuvers).toEqual([]);
  });

  it('places both boats at the same second and says who is ahead upwind', () => {
    const a = sail([[100, 0, 6]]);
    const b = sail([[100, 0, 5]]);
    expect(positionAt(a, T0 + 500)!.lat).toBeGreaterThan(a[0].lat);
    expect(positionAt(a, T0 - 1)).toBeNull();
    const c = compareAt(a, b, T0 + 100_000, 0)!;
    expect(c.aheadM).toBeCloseTo(100 * MS_PER_KN, 0);
    expect(c.apartM).toBeCloseTo(100 * MS_PER_KN, 0);
  });
});

it('close-hauled is judged on VMG: pinching where the polar has no speed is not a record', () => {
  // 6 kn at 20 degrees: 5,64 kn made good, against the best the polar gives upwind
  const best = targetsFor(opts.polar, opts.sail, 12, 0).vmgKn!;
  const a = analyse(sail([[120, 20, 6]]), opts);
  expect(a.byPoint[0].point).toBe('près');
  expect(a.byPoint[0].percent!).toBeCloseTo((6 * Math.cos((20 * Math.PI) / 180) * 100) / best, 0);
});

it('shooting a mark, nearly head to wind, is not two extra tacks', () => {
  const a = analyse(sail([[90, 315, 6], [20, 18, 3], [90, 315, 6]]), opts);
  expect(a.maneuvers).toEqual([]);
});

describe('GPX import', () => {
  it('reads back its own export', () => {
    const pts = sail([[20, 315, 6]]);
    const r = parseGpx(toGpx(pts, 'Régate <A>'));
    expect(r).toMatchObject({ ok: true, name: 'Régate <A>' });
    if (r.ok) {
      expect(r.points).toHaveLength(21);
      expect(r.points[20].t).toBe(pts[20].t);
      expect(r.points[20].lat).toBeCloseTo(pts[20].lat, 5);
    }
  });
  it('accepts other writers: prefixed names, unordered points', () => {
    const r = parseGpx('<g:gpx xmlns:g="http://www.topografix.com/GPX/1/1"><g:trk><g:trkseg><g:trkpt lat="47.1" lon="-3"><g:time>2026-07-14T12:00:10Z</g:time></g:trkpt><g:trkpt lat="47" lon="-3"><g:time>2026-07-14T12:00:00Z</g:time></g:trkpt></g:trkseg></g:trk></g:gpx>');
    expect(r.ok && r.points.map((p) => p.lat)).toEqual([47, 47.1]);
  });
  it('says why a file cannot be used', () => {
    expect(parseGpx('hello')).toMatchObject({ ok: false });
    expect(parseGpx('<gpx><trk><trkseg><trkpt lat="47" lon="-3"/></trkseg></trk></gpx>')).toMatchObject({ ok: false, error: expect.stringContaining('heure') });
    expect(parseGpx('<gpx></gpx>')).toMatchObject({ ok: false, error: expect.stringContaining('trace') });
    expect(parseGpx('x'.repeat(MAX_GPX_BYTES + 1))).toMatchObject({ ok: false, error: expect.stringContaining('volumineux') });
  });
});

it('replays across the 180th meridian without going round the world', () => {
  const p = positionAt([{ lat: -18, lon: 179.9999, t: 0 }, { lat: -18, lon: -179.9997, t: 1000 }], 500)!;
  expect(p.lon).toBeCloseTo(-179.9999, 6);
  expect(positionAt([{ lat: -18, lon: 179.9997, t: 0 }, { lat: -18, lon: -179.9999, t: 1000 }], 500)!.lon).toBeCloseTo(179.9999, 6);
});

it('a tack made while the wind shifts still shows what it cost', () => {
  // Wind 10 degrees to the left during the tack: starboard on 315, then port on 035 and not 045
  const a = analyse(sail([[120, 315, 6], [10, 0, 0.97], [120, 35, 6]]), opts);
  // On the axis 2,183 m/s before and 2,528 after: 5 s of each, sailed at 0,5 m/s, cost 18,5 m
  expect(Math.abs(a.maneuvers[0].lossM! - 18.5)).toBeLessThan(1);
});

it('a tack that seems free because the wind shifted has no known cost', () => {
  const a = analyse(sail([[120, 315, 6], [120, 30, 6]]), opts);
  expect(a.maneuvers[0].lossM).toBeNull();
});
