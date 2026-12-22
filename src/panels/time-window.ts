/**
 * The span of time shown by every chart of a tab: zoom, pan, pinch and presets. Pure arithmetic
 * plus one small observable object; the gestures and buttons that drive it are in chart-zoom.ts.
 * All times are UNIX seconds.
 */
import { dayKey, type DayZone } from '../data/day';

export interface Span {
  min: number;
  max: number;
}

export type Preset = 'today' | '48h' | 'all';

const HOUR = 3600;
/** Closest zoom: seven hourly values still make a readable curve. */
export const MIN_SPAN = 6 * HOUR;
/** One press of + or −, one double-click. */
export const ZOOM_STEP = 1.6;

/** `span` moved and resized as little as possible to lie inside `full` and stay readable. */
export function clampSpan(span: Span, full: Span): Span {
  const whole = full.max - full.min;
  const width = Math.min(whole, Math.max(MIN_SPAN, span.max - span.min));
  if (width >= whole) return { ...full };
  // A span resized by the limits keeps its middle
  const min = width === span.max - span.min ? span.min : (span.min + span.max) / 2 - width / 2;
  const inside = Math.min(full.max - width, Math.max(full.min, min));
  return { min: inside, max: inside + width };
}

/** The width a span of `width` seconds may really take. */
function allowedWidth(width: number, full: Span): number {
  const whole = full.max - full.min;
  return Math.min(whole, Math.max(Math.min(MIN_SPAN, whole), width));
}

/** Zoom by `factor` (above 1 goes closer); the time under `anchor` stays where it is. */
export function zoomSpan(span: Span, factor: number, anchor: number, full: Span): Span {
  const width = span.max - span.min;
  const next = allowedWidth(width / factor, full);
  const share = width > 0 ? (anchor - span.min) / width : 0.5;
  const min = anchor - share * next;
  return clampSpan({ min, max: min + next }, full);
}

export function panSpan(span: Span, seconds: number, full: Span): Span {
  return clampSpan({ min: span.min + seconds, max: span.max + seconds }, full);
}

/** Two fingers, in pixels from the left and top of the plot. */
export interface Fingers {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

/** Span after two fingers went from `from` to `to`: their distance zooms, and the time under their middle follows them. */
export function pinchSpan(start: Span, from: Fingers, to: Fingers, plotWidth: number, full: Span): Span {
  const gap = (f: Fingers) => Math.max(1, Math.hypot(f.ax - f.bx, f.ay - f.by));
  const width = start.max - start.min;
  const next = allowedWidth((width * gap(from)) / gap(to), full);
  const held = start.min + ((from.ax + from.bx) / 2 / plotWidth) * width;
  const min = held - ((to.ax + to.bx) / 2 / plotWidth) * next;
  return clampSpan({ min, max: min + next }, full);
}

const QUARTER = 900;

/** Midnight at the place, at or before `t` (quarter-hour search: some zones are offset by 30 or 45 minutes). */
export function dayStart(t: number, zone: DayZone): number {
  const key = dayKey(t, zone);
  let s = Math.floor(t / QUARTER) * QUARTER;
  while (dayKey(s - QUARTER, zone) === key) s -= QUARTER;
  return s;
}

/** The next midnight at the place, after `t`. */
export function nextDayStart(t: number, zone: DayZone): number {
  const key = dayKey(t, zone);
  let s = Math.floor(t / QUARTER) * QUARTER + QUARTER;
  while (dayKey(s, zone) === key) s += QUARTER;
  return s;
}

function daySpan(t: number, zone: DayZone): Span {
  return { min: dayStart(t, zone), max: nextDayStart(t, zone) };
}

export function presetSpan(preset: Preset, now: number, full: Span, zone: DayZone): Span {
  if (preset === 'all') return { ...full };
  // A forecast that does not contain now (an old offline copy) opens on its own beginning
  const at = now >= full.min && now <= full.max ? now : full.min;
  if (preset === 'today') return clampSpan(daySpan(at, zone), full);
  const min = Math.floor(at / HOUR) * HOUR - HOUR;
  return clampSpan({ min, max: min + 48 * HOUR }, full);
}

export class TimeWindow {
  /** What is on screen, null until some data is known. */
  span: Span | null = null;
  full: Span | null = null;
  zone: DayZone = 0;
  /** The preset on screen, null once the user zoomed or moved. */
  preset: Preset | null;
  private listeners = new Set<() => void>();

  constructor(
    initial: Preset,
    private now: () => number = () => Date.now() / 1000
  ) {
    this.preset = initial;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(span: Span, preset: Preset | null): void {
    const same = this.span !== null && Math.abs(this.span.min - span.min) < 1 && Math.abs(this.span.max - span.max) < 1;
    // Pushing against an end of the data moves nothing: the preset stays lit
    if (same && (preset === null || preset === this.preset)) return;
    this.span = span;
    this.preset = preset;
    for (const l of [...this.listeners]) l();
  }

  /** A chart brings its own time range: the window covers them all. */
  include(min: number, max: number, zone: DayZone = this.zone): void {
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;
    this.zone = zone;
    const full = this.full ? { min: Math.min(this.full.min, min), max: Math.max(this.full.max, max) } : { min, max };
    if (this.full && this.span && full.min === this.full.min && full.max === this.full.max) return;
    this.full = full;
    const next = this.preset || !this.span ? presetSpan(this.preset ?? 'all', this.now(), full, zone) : clampSpan(this.span, full);
    this.set(next, this.preset);
  }

  setPreset(p: Preset): void {
    if (!this.full) this.preset = p;
    else this.set(presetSpan(p, this.now(), this.full, this.zone), p);
  }

  /** Set the span directly (gestures); clamped to the data. */
  show(span: Span): void {
    if (this.full) this.set(clampSpan(span, this.full), null);
  }

  showDay(t: number): void {
    this.show(daySpan(t, this.zone));
  }

  zoom(factor: number, anchor?: number): void {
    if (!this.span || !this.full) return;
    this.set(zoomSpan(this.span, factor, anchor ?? (this.span.min + this.span.max) / 2, this.full), null);
  }

  pan(seconds: number): void {
    if (this.span && this.full) this.set(panSpan(this.span, seconds, this.full), null);
  }

  /** Keyboard: arrows move by a quarter of the view, + and − zoom, 0 shows everything. True when used. */
  key(key: string): boolean {
    if (!this.span) return false;
    const quarter = (this.span.max - this.span.min) / 4;
    if (key === 'ArrowRight') this.pan(quarter);
    else if (key === 'ArrowLeft') this.pan(-quarter);
    else if (key === '+' || key === '=') this.zoom(ZOOM_STEP);
    else if (key === '-' || key === '−') this.zoom(1 / ZOOM_STEP);
    else if (key === '0') this.setPreset('all');
    else return false;
    return true;
  }

  get atClosest(): boolean {
    return !!this.span && this.span.max - this.span.min <= MIN_SPAN + 1;
  }
  get atWidest(): boolean {
    return !!this.span && !!this.full && this.span.max - this.span.min >= this.full.max - this.full.min - 1;
  }
}
