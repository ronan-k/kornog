/** Synthetic sails whose true answer is known: a boat at a set share of her polar, recorded as the logbook records. */
import { angleDiff } from '../../src/tools/nav-math';
import { Logbook, type TrackPoint } from '../../src/tools/logbook';
import { bestVmg, polarSpeed, type Polar } from '../../src/tools/polars';
import { add, bearingOf, fromLocal, norm, polar as vec, sub, type Vec } from '../../src/race/plane';

export const MIN = 60_000;
export const HOUR = 3_600_000;

/** Repeatable noise. */
export function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

export interface Leg {
  /** Angle to the wind, degrees, signed; 'stop' lies still, 'motor' goes dead upwind at 6 kn. */
  twa: number | 'stop' | 'motor';
  min: number;
}
export interface Sail {
  t0: number;
  legs: Leg[];
  polar: Polar;
  share: number;
  wind: { kn: number; from: number };
  /** Stream, knots and where it sets to, at a time. */
  stream?: (t: number) => { kn: number; to: number };
  at?: { lat: number; lon: number };
  seed?: number;
  /** GPS error of one fix, metres (one sigma). */
  noiseM?: number;
}

/** One fix a second, through the real logbook. The boat feels the wind over the moving water and turns in 10 s, regaining her speed in a minute. */
export function record(o: Sail): TrackPoint[] {
  const r = random(o.seed ?? 1);
  const log = new Logbook(undefined);
  log.start();
  const home = o.at ?? { lat: 47.3, lon: -3.4 };
  const noise = o.noiseM ?? 4;
  let p: Vec = { x: 0, y: 0 };
  let t = o.t0;
  let kn = 0;
  let heading: number | null = null;
  // A phone's error wanders rather than jumps
  let e: Vec = { x: 0, y: 0 };
  for (const leg of o.legs) {
    for (let s = 0; s < leg.min * 60; s++, t += 1000) {
      const stream = o.stream?.(t) ?? { kn: 0, to: 0 };
      const set = vec(stream.to, stream.kn);
      const felt = sub(vec(o.wind.from + 180, o.wind.kn), set);
      const from = bearingOf(felt) + 180;
      const want = leg.twa === 'stop' ? 0 : leg.twa === 'motor' ? 6 : polarSpeed(o.polar, leg.twa, norm(felt)) * o.share;
      const to: number = leg.twa === 'motor' ? from : leg.twa === 'stop' ? (heading ?? 0) : from + leg.twa;
      heading = heading === null ? to : heading + Math.max(-9, Math.min(9, angleDiff(heading, to)));
      // A manoeuvre costs half her speed
      if (s === 0) kn *= 0.5;
      kn += (want - kn) * (1 - Math.exp(-1 / 20));
      const over = leg.twa === 'stop' ? { x: 0, y: 0 } : add(vec(heading + 3 * gauss(r), kn), set);
      p = add(p, { x: (over.x * 1852) / 3600, y: (over.y * 1852) / 3600 });
      e = { x: e.x * 0.97 + gauss(r) * noise * 0.243, y: e.y * 0.97 + gauss(r) * noise * 0.243 };
      log.add({ ...fromLocal(home, add(p, e)), t, accuracy: 5, speed: null, heading: null });
    }
  }
  return log.points;
}

export const upwindAngle = (polar: Polar, kn: number) => bestVmg(polar, kn).upwind.twa + 3;
/** Leaving and coming back under way on a reach, and four boards upwind between. */
export const beat = (a: number, boardMin = 20): Leg[] => [{ twa: 90, min: 12 }, { twa: a, min: boardMin }, { twa: -a, min: boardMin }, { twa: a, min: boardMin }, { twa: -a, min: boardMin }, { twa: 90, min: 12 }];
