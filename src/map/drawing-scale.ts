/**
 * How finely the map is drawn. The cost of a picture follows its pixels, hardly the number of
 * particles, so this is what keeps a moving map fluid: a limit for every window, then less on a
 * device seen to fall behind.
 */
import { lightMode } from '../boot-guard';

/** On a Mac, a large Retina window (8 million) at times took longer than a 60 Hz screen allows. */
const MAX_PIXELS = 4_500_000;

/** Share of the scale kept after each step down. */
const STEPS = [1, 0.75, 0.6];
/** A moving map whose better pictures come further apart than this is not fluid (45 a second). */
const SLOW_MS = 22;
/** Too few pictures in a move say nothing. */
const ENOUGH = 30;
/** Longer than this the page was busy or away, not drawing. */
const PAUSE_MS = 250;
/** A step that does not bring this much was in vain. */
const GAIN = 0.9;

/**
 * Tells from the pictures of the moves how far down to go. When a step does not help (a phone that
 * saves its battery shows thirty pictures a second whatever they cost), it is taken back for good.
 */
export class FluidJudge {
  private step = 0;
  private settled = false;
  private last: number | null = null;
  private gaps: number[] = [];
  /** Time between two pictures before the last step down. */
  private before: number | null = null;

  /** A picture was drawn at `now` (ms) while the map moves. */
  frame(now: number): void {
    if (this.last !== null && now - this.last < PAUSE_MS) this.gaps.push(now - this.last);
    this.last = now;
  }

  /** The move is over: the share of the scale to draw with from now on. */
  end(): number {
    this.last = null;
    if (!this.settled && this.gaps.length >= ENOUGH) {
      // A finger that rests leaves long gaps: the better quarter tells what the device can do
      const gap = this.gaps.sort((a, b) => a - b)[Math.floor(this.gaps.length / 4)];
      this.gaps = [];
      if (this.before !== null && gap > this.before * GAIN) {
        this.step--;
        this.settled = true;
      } else if (gap > SLOW_MS && this.step < STEPS.length - 1) {
        this.before = gap;
        this.step++;
      } else {
        this.before = null;
      }
    }
    return STEPS[this.step];
  }
}

let share = 1;

/**
 * Drawing scale of the map: capped, close to one device pixel per CSS pixel in light mode, and lower
 * on a large window or a slow device; never under one, where the labels would blur. It is taken
 * from the window, not from the map: two maps side by side share the same pixels.
 */
export function mapPixelRatio(kept = share): number {
  const fine = Math.min(window.devicePixelRatio || 1, lightMode() ? 1.25 : 2);
  const fluid = Math.sqrt(MAX_PIXELS / Math.max(1, window.innerWidth * window.innerHeight));
  return Math.min(fine, Math.max(1, Math.min(fine, fluid) * kept));
}

interface ScaledMap {
  getPixelRatio(): number;
  setPixelRatio(ratio: number): void;
  isMoving(): boolean;
  on(event: 'resize' | 'render' | 'moveend' | 'remove', then: () => void): unknown;
}

const maps = new Set<ScaledMap>();

function apply(map: ScaledMap): void {
  const ratio = mapPixelRatio();
  // Setting it resizes the map again, which comes back here; a hair's breadth is not worth it
  if (Math.abs(map.getPixelRatio() - ratio) > 0.02) map.setPixelRatio(ratio);
}

/** Keep the drawing scale of a map right when its window changes size, or another map proves too slow. */
export function followPixelRatio(map: ScaledMap): void {
  maps.add(map);
  map.on('remove', () => maps.delete(map));
  map.on('resize', () => apply(map));
}

/** Draw every map less finely when this one does not keep up with its own moves. */
export function watchFluidity(map: ScaledMap): void {
  const judge = new FluidJudge();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    // Resizing the map would cut short the next gesture
    if (map.isMoving()) return;
    maps.forEach(apply);
  };
  map.on('render', () => {
    if (map.isMoving()) judge.frame(performance.now());
  });
  map.on('moveend', () => {
    share = judge.end();
    clearTimeout(timer);
    timer = setTimeout(settle, 300);
  });
  map.on('remove', () => clearTimeout(timer));
}
