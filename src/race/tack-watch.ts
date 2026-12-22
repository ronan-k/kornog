/**
 * Reads the wind from the boat's own tacks: once she has sailed a steady course on one tack and
 * then on the other, the bisector is the wind. The courses come from the GPS with the known current
 * taken off, so leeway and what is not known of the current are in it: good to a few degrees, not more.
 */
import { angleDiff } from '../tools/nav-math';
import { meanDirection, twdFromTacks, type TackWind } from './wind';

interface Course {
  t: number;
  cog: number;
  kn: number;
}

/** A tack is steady after this long within the tolerance. */
const STEADY_MS = 20_000;
const STEADY_DEG = 12;
/** Longest time between the two steady courses: beyond it the wind may have changed. */
const MAX_BETWEEN_MS = 60_000;
const MIN_KN = 1.5;
/** The bisector must look like the wind already known, or it was a gybe or a mark. */
const MAX_FROM_KNOWN_DEG = 40;
/** The two courses must be as far apart as this boat's tacks: two reaches along the line are wider. */
const DEFAULT_TACKING_DEG = 90;
const TACKING_TOLERANCE_DEG = 20;
/** Two close-hauled tacks go at about the same speed. */
const MAX_SPEED_GAP = 0.3;

export class TackWatch {
  private window: Course[] = [];
  private last: { cog: number; kn: number; until: number } | null = null;

  /** Adds a fix; returns the wind when a second tack has just become steady. `knownTwd` is a rough idea of it. */
  add(t: number, cog: number | null, sogKn: number | null, knownTwd: number | null, tackingDeg = DEFAULT_TACKING_DEG): TackWind | null {
    if (cog === null || sogKn === null || sogKn < MIN_KN) return null;
    this.window = [...this.window.filter((c) => t - c.t <= STEADY_MS && t >= c.t), { t, cog, kn: sogKn }];
    if (t - this.window[0].t < STEADY_MS - 2000) return null;
    const mean = meanDirection(this.window.map((c) => c.cog));
    if (mean === null || this.window.some((c) => Math.abs(angleDiff(mean, c.cog)) > STEADY_DEG)) return null;
    const kn = this.window.reduce((a, c) => a + c.kn, 0) / this.window.length;
    const prev = this.last;
    const turned = prev !== null && Math.abs(angleDiff(prev.cog, mean)) > 2 * STEADY_DEG;
    if (prev && !turned) {
      this.last = { cog: mean, kn, until: t };
      return null;
    }
    this.last = { cog: mean, kn, until: t };
    if (!prev || knownTwd === null || this.window[0].t - prev.until > MAX_BETWEEN_MS) return null;
    const w = twdFromTacks(prev.cog, mean);
    const alike = Math.abs(kn - prev.kn) <= MAX_SPEED_GAP * Math.max(kn, prev.kn);
    return w && alike && Math.abs(w.angle - tackingDeg) <= TACKING_TOLERANCE_DEG && Math.abs(angleDiff(knownTwd, w.twd)) <= MAX_FROM_KNOWN_DEG ? w : null;
  }
}
