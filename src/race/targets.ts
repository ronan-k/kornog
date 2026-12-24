/** Speed targets of a leg from the boat's polar and the sailor's settings, and the boat against them. */
import { rad, type LatLon } from '../tools/geo';
import { angleDiff } from '../tools/nav-math';
import { adjustPolar, bestVmg, polarSpeed, totalEfficiency, type Polar, type SailSettings } from '../tools/polars';
import { ground, solveLaylines, type Current } from './laylines';
import { bearingOf, bearingTo, cross, dot, norm, polar as vec, sub, toLocal } from './plane';

export interface Targets {
  /** Beating and running go for VMG at the best angle; reaching goes straight at the mark. */
  mode: 'beat' | 'reach' | 'run';
  /** Wind angle to sail, degrees, never negative. */
  twa: number;
  speedKn: number;
  /** Speed made good along the wind; null on a reach. */
  vmgKn: number | null;
  /** No heading brings the boat to the mark: too little wind for the current. */
  blocked?: boolean;
}

/** Targets toward a mark seen at `twaToMark` from the wind. */
export function targetsFor(polar: Polar, sail: SailSettings, twsKn: number, twaToMark: number): Targets {
  const p = adjustPolar(polar, sail.minTwa);
  const best = bestVmg(p, twsKn);
  const a = Math.abs(twaToMark);
  const pick = (mode: 'beat' | 'run', v: { twa: number; speed: number; vmg: number }): Targets => {
    const eff = totalEfficiency(v.twa, twsKn, sail);
    return { mode, twa: v.twa, speedKn: v.speed * eff, vmgKn: v.vmg * eff };
  };
  if (a <= best.upwind.twa) return pick('beat', best.upwind);
  if (a >= best.downwind.twa) return pick('run', best.downwind);
  return { mode: 'reach', twa: a, speedKn: polarSpeed(p, a, twsKn) * totalEfficiency(a, twsKn, sail), vmgKn: null };
}

export interface LegInput {
  polar: Polar;
  sail: SailSettings;
  twsKn: number;
  twd: number;
  boat: LatLon;
  mark: LatLon;
  /** Angle between the tacks measured on the water; null to use the polar's. */
  tackAngle: number | null;
  current: Current | null;
}

/** Leaving the beat or the run takes this much more than the layline: on it, GPS noise would flip the screen. */
const LEAVE_DEG = 3;

/**
 * Targets of the leg to a mark, from what the boat can lay over the ground: while both tacks are
 * needed it is a beat (or a run), whatever the angle on the chart. `before` is the mode shown until now.
 */
export function legTargets(i: LegInput, before: Targets['mode'] | null = null): Targets {
  const { polar, sail, twsKn, twd, current } = i;
  const beat = targetsFor(polar, sail, twsKn, 0);
  const run = targetsFor(polar, sail, twsKn, 180);
  const beatAngle = i.tackAngle === null ? beat.twa : i.tackAngle / 2;
  const sailed = {
    beat: { twd, current, angle: beatAngle, speedKn: beat.speedKn },
    run: { twd, current, angle: run.twa, speedKn: run.speedKn }
  };
  const bearing = bearingTo(i.boat, i.mark);
  const needs = (mode: 'beat' | 'run', marginDeg: number): boolean => {
    const s = sailed[mode];
    const [a, b] = [ground('starboard', s), ground('port', s)];
    // A current stronger than the boat carries both tacks the wrong way
    if (dot({ x: a.x + b.x, y: a.y + b.y }, vec(mode === 'beat' ? twd : twd + 180, 1)) <= 0) return false;
    const l = solveLaylines({ ...s, boat: i.boat, mark: i.mark });
    if (l && l.starboard.timeS > 0 && l.port.timeS > 0) return true;
    return Math.min(...[a, b].map((v) => Math.abs(angleDiff(bearingOf(v), bearing)))) < marginDeg;
  };
  if (needs('beat', 0)) return beat;
  if (needs('run', 0)) return run;
  if (before === 'beat' && needs('beat', LEAVE_DEG)) return beat;
  if (before === 'run' && needs('run', LEAVE_DEG)) return run;

  const p = adjustPolar(polar, sail.minTwa);
  const speedAt = (a: number) => polarSpeed(p, a, twsKn) * totalEfficiency(a, twsKn, sail);
  const twa = Math.abs(angleDiff(bearing, twd));
  if (!current || current.kn <= 0) return { mode: 'reach', twa, speedKn: speedAt(twa), vmgKn: null };
  // The heading whose course over the ground goes to the mark, between the closest and the widest angle
  const to = toLocal(i.boat, i.mark);
  let best: { twa: number; speedKn: number; closing: number } | null = null;
  const angles = [sailed.beat, ...Array.from({ length: Math.max(0, Math.ceil(run.twa - beatAngle) - 1) }, (_, k) => ({ angle: beatAngle + k + 1, speedKn: speedAt(beatAngle + k + 1) })), sailed.run];
  for (const tack of ['starboard', 'port'] as const) {
    const v = angles.map((a) => ground(tack, { twd, current, angle: a.angle, speedKn: a.speedKn }));
    for (let k = 1; k < v.length; k++) {
      const [c0, c1] = [cross(v[k - 1], to), cross(v[k], to)];
      if (c0 === c1 || c0 * c1 > 0) continue;
      const f = c0 / (c0 - c1);
      const mix = (a: number, b: number) => a + (b - a) * f;
      const closing = mix(dot(v[k - 1], to), dot(v[k], to));
      if (closing > (best?.closing ?? 0)) best = { twa: mix(angles[k - 1].angle, angles[k].angle), speedKn: mix(angles[k - 1].speedKn, angles[k].speedKn), closing };
    }
  }
  return best ? { mode: 'reach', twa: best.twa, speedKn: best.speedKn, vmgKn: null } : { ...(twa < 90 ? beat : run), blocked: true };
}

export interface Motion2 {
  kn: number;
  /** Direction of travel, degrees true. */
  dir: number;
}

/** Speed and direction through the water: the GPS motion with the current taken off. */
export function throughWater(cog: number, sogKn: number, current: Current | null): Motion2 {
  if (!current || current.kn <= 0) return { kn: sogKn, dir: cog };
  const w = sub(vec(cog, sogKn), vec(current.to, current.kn));
  return { kn: norm(w), dir: bearingOf(w) };
}

export interface Performance {
  /** Wind angle sailed, degrees, never negative. */
  twa: number;
  /** Along the wind toward the leg's goal: upwind when beating, downwind when running. */
  vmgKn: number;
  /** Of the target: VMG when beating or running, speed for the angle sailed on a reach. */
  percent: number | null;
}

/** No boat sails this close to the wind: she is tacking, motoring, or the wind entered is wrong. */
export const NO_SAIL_DEG = 25;

export function performance(polar: Polar, sail: SailSettings, twsKn: number, t: Targets, boat: Motion2, twd: number): Performance {
  const twa = Math.abs(angleDiff(boat.dir, twd));
  const up = boat.kn * Math.cos(rad(twa));
  const vmgKn = t.mode === 'run' ? -up : t.mode === 'beat' ? up : Math.abs(up);
  const target = t.vmgKn ?? polarSpeed(adjustPolar(polar, sail.minTwa), twa, twsKn) * totalEfficiency(twa, twsKn, sail);
  return { twa, vmgKn, percent: twa >= NO_SAIL_DEG && target > 0.1 ? ((t.vmgKn === null ? boat.kn : vmgKn) / target) * 100 : null };
}
