/**
 * « Right or left? » for the first beat. In the wind of each model the boat sails it twice, once
 * going right first and once left first, a single tack each: the seconds between the two say what a
 * side is worth if that model is right. The models see neither the relief of the coast nor the puffs.
 */
import { angleDiff } from '../tools/nav-math';
import type { LatLon } from '../tools/geo';
import { adjustPolar, polarSpeed, totalEfficiency, type Polar, type SailSettings } from '../tools/polars';
import { windAt, type ModelWind } from './briefing';
import { ground, solveLaylines, type Current } from './laylines';
import { add, bearingOf, fromLocal, MS_PER_KN, norm, norm360, polar as vec, toLocal } from './plane';
import { targetsFor, type Targets } from './targets';
import type { Tack } from './wind';

export interface FirstBeatInput {
  models: ModelWind[];
  from: LatLon;
  mark: LatLon;
  /** UNIX seconds. */
  startS: number;
  polar: Polar;
  sail: SailSettings;
  current: Current | null;
}

export interface FirstBeat {
  favoured: 'right' | 'left' | null;
  right: number;
  left: number;
  /** Models for which both sides are worth the same. */
  even: number;
  total: number;
  /** Mean over the models that favour the side; 0 without one. */
  gainS: number;
  /** Cost of that side in the worst model that says the opposite; without any, if the wind turned as much the other way. */
  lossS: number;
  /** Some models do say the opposite. */
  against: boolean;
  /** Mean time of the beat. */
  beatS: number;
}

/** Shorter than this, the wind of hourly models hardly turns during the beat. */
const MIN_BEAT_S = 15 * 60;
const MIN_MODELS = 3;
const STEP_S = 5;
const MAX_S = 4 * 3600;
/** Sides closer than this are worth the same: seconds, and share of the beat. */
const EVEN_S = 10;
const EVEN_SHARE = 0.01;

type Wind = (t: number) => { dir: number; kn: number } | null;

export function firstBeat(i: FirstBeatInput): FirstBeat | null {
  const table = adjustPolar(i.polar, i.sail.minTwa);
  const known = new Map<number, Targets>();
  const targets = (kn: number): Targets => {
    const k = Math.round(kn * 10);
    let t = known.get(k);
    if (!t) known.set(k, (t = targetsFor(i.polar, i.sail, k / 10, 0)));
    return t;
  };

  /** Seconds to the mark when the first tack goes to that side; null when it is not a beat or cannot be sailed. */
  const sail = (wind: Wind, first: Tack): number | null => {
    let at = i.from;
    let tack = first;
    for (let s = 0; s < MAX_S; s += STEP_S) {
      const w = wind(i.startS + s);
      if (!w) return null;
      const t = targets(w.kn);
      const sailed = { twd: w.dir, angle: t.twa, speedKn: t.speedKn, current: i.current };
      const l = solveLaylines({ ...sailed, boat: at, mark: i.mark });
      if (!l) return null;
      const to = toLocal(at, i.mark);
      let v = ground(tack, sailed);
      // One tack is enough from here: straight at the mark
      if (l.starboard.timeS <= 0 || l.port.timeS <= 0) {
        if (s === 0) return null;
        const twa = angleDiff(bearingOf(to), w.dir);
        tack = twa > 0 ? 'starboard' : 'port';
        const angle = Math.max(Math.abs(twa), t.twa);
        const kn = polarSpeed(table, angle, w.kn) * totalEfficiency(angle, w.kn, i.sail);
        v = vec(bearingOf(to), kn * MS_PER_KN);
        if (i.current) v = add(v, vec(i.current.to, i.current.kn * MS_PER_KN));
      }
      const speed = norm(v);
      if (speed < 0.05) return null;
      if (norm(to) <= speed * STEP_S) return s + norm(to) / speed;
      at = fromLocal(at, { x: v.x * STEP_S, y: v.y * STEP_S });
    }
    return null;
  };
  /** Seconds the right gains over the left (negative: loses), and the time of the beat. */
  const worth = (wind: Wind): { rightS: number; beatS: number } | null => {
    // With the wind on her left she goes to the right
    const right = sail(wind, 'port');
    const left = right === null ? null : sail(wind, 'starboard');
    return right === null || left === null ? null : { rightS: left - right, beatS: (left + right) / 2 };
  };

  const all = i.models.flatMap((m) => {
    const wind: Wind = (t) => windAt(m, t);
    const w = worth(wind);
    return w ? [{ ...w, wind }] : [];
  });
  if (all.length < MIN_MODELS) return null;
  const mean = (l: number[]) => l.reduce((a, x) => a + x, 0) / l.length;
  const beatS = mean(all.map((a) => a.beatS));
  if (beatS < MIN_BEAT_S) return null;

  const even = Math.max(EVEN_S, EVEN_SHARE * beatS);
  const right = all.filter((a) => a.rightS >= even);
  const left = all.filter((a) => a.rightS <= -even);
  const favoured = right.length * 2 > all.length ? 'right' : left.length * 2 > all.length ? 'left' : null;
  const counts = { favoured, right: right.length, left: left.length, even: all.length - right.length - left.length, total: all.length, beatS } as const;
  if (!favoured) return { ...counts, gainS: 0, lossS: 0, against: right.length > 0 && left.length > 0 };
  const [mine, others] = favoured === 'right' ? [right, left] : [left, right];
  const mirrored = () => {
    const costs = mine.flatMap(({ wind }) => {
      const start = wind(i.startS)!.dir;
      const w = worth((t) => {
        const x = wind(t);
        return x && { ...x, dir: norm360(start - angleDiff(start, x.dir)) };
      });
      return w ? [Math.abs(w.rightS)] : [];
    });
    return costs.length ? mean(costs) : 0;
  };
  return { ...counts, gainS: mean(mine.map((a) => Math.abs(a.rightS))), lossS: others.length ? Math.max(...others.map((a) => Math.abs(a.rightS))) : mirrored(), against: others.length > 0 };
}
