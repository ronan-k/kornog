/** Speed targets of a leg from the boat's polar and the sailor's settings, and the boat against them. */
import { rad } from '../tools/geo';
import { angleDiff } from '../tools/nav-math';
import { adjustPolar, bestVmg, polarSpeed, totalEfficiency, type Polar, type SailSettings } from '../tools/polars';
import type { Current } from './laylines';
import { bearingOf, norm, polar as vec, sub } from './plane';

export interface Targets {
  /** Beating and running go for VMG at the best angle; reaching goes straight at the mark. */
  mode: 'beat' | 'reach' | 'run';
  /** Wind angle to sail, degrees, never negative. */
  twa: number;
  speedKn: number;
  /** Speed made good along the wind; null on a reach. */
  vmgKn: number | null;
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

export function performance(polar: Polar, sail: SailSettings, twsKn: number, t: Targets, boat: Motion2, twd: number): Performance {
  const twa = Math.abs(angleDiff(boat.dir, twd));
  const up = boat.kn * Math.cos(rad(twa));
  const vmgKn = t.mode === 'run' ? -up : t.mode === 'beat' ? up : Math.abs(up);
  const target = t.vmgKn ?? polarSpeed(adjustPolar(polar, sail.minTwa), twa, twsKn) * totalEfficiency(twa, twsKn, sail);
  return { twa, vmgKn, percent: target > 0.1 ? ((t.vmgKn === null ? boat.kn : vmgKn) / target) * 100 : null };
}
