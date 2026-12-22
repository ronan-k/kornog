/** What the boat herself does: the steady courses of the last seconds, through the water. */
import { angleDiff } from '../tools/nav-math';
import { meanDirection } from './wind';

export interface Steady {
  /** Direction of travel through the water, degrees true. */
  dir: number;
  kn: number;
  /** Share the speed varied by over the time, 0 to 1. */
  spread: number;
}

/** A course is steady within this of its mean: helm and waves move it, a turn moves it more. */
const STEADY_DEG = 12;
const KEEP_MS = 20_000;
/** Two fixes further apart than this are not one stretch. */
const GAP_MS = 5000;

export class OwnSailing {
  private points: { t: number; dir: number; kn: number }[] = [];

  add(t: number, dir: number | null, kn: number | null): void {
    const last = this.points[this.points.length - 1];
    if (dir === null || kn === null || (last && (t < last.t || t - last.t > GAP_MS))) this.points = [];
    if (dir !== null && kn !== null) this.points = [...this.points.filter((p) => t - p.t <= KEEP_MS), { t, dir, kn }];
  }

  /** The course held over the last `ms`; null when she turned, stopped or was not heard all along. */
  steady(ms: number): Steady | null {
    const last = this.points[this.points.length - 1];
    if (!last) return null;
    const p = this.points.filter((x) => last.t - x.t <= ms);
    const dir = meanDirection(p.map((x) => x.dir));
    if (last.t - p[0].t < ms - 2000 || dir === null || p.some((x) => Math.abs(angleDiff(dir, x.dir)) > STEADY_DEG)) return null;
    const kn = p.reduce((a, x) => a + x.kn, 0) / p.length;
    const deviation = Math.sqrt(p.reduce((a, x) => a + (x.kn - kn) ** 2, 0) / p.length);
    return { dir, kn, spread: kn > 0 ? deviation / kn : 1 };
  }
}
