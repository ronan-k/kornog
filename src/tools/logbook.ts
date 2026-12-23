/**
 * Logbook: the boat's track recorded from « Ma position » into this browser's storage, with its
 * distance and duration, exported as GPX 1.1 for chart plotters and other apps. Nothing leaves the
 * device unless the user downloads the file.
 */
import { L } from '../i18n';
import type { KeyValueStorage } from '../state/storage';
import { haversine } from './geo';
import { markWaypoints, type LogMark } from './log-marks';
import type { Fix } from './position';

export interface TrackPoint {
  lat: number;
  lon: number;
  /** ms since epoch. */
  t: number;
}

/** Fixes worse than this are skipped: they would draw zig-zags at anchor or in a marina. */
export const MAX_ACCURACY_M = 50;
/** A point is kept once the boat has moved this far from the last one… */
export const MIN_MOVE_M = 15;
/** …or this long after it (so slow drifts and stops still show). */
export const MIN_INTERVAL_MS = 60_000;
/** Storage stays small: about two weeks of continuous sailing at one point a minute. */
export const MAX_POINTS = 20_000;
/** Above this gap between two points, the track is split into segments (GPS off, app closed). */
export const SEGMENT_GAP_MS = 10 * 60_000;
const KEY = 'kornog.logbook';
const SAVE_EVERY = 5;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export class Logbook {
  recording = false;
  points: TrackPoint[] = [];
  /** True once MAX_POINTS is reached: recording stopped by itself. */
  full = false;
  private unsaved = 0;
  /** False when the last write failed (storage full or blocked): the track is only in memory. */
  saved = true;

  constructor(private storage: KeyValueStorage | undefined) {
    try {
      const v = JSON.parse(storage?.getItem(KEY) ?? 'null') as { recording?: unknown; points?: unknown } | null;
      if (v && Array.isArray(v.points)) {
        this.points = v.points.filter((p): p is [number, number, number] => Array.isArray(p) && p.length === 3 && p.every(finite)).map(([lat, lon, t]) => ({ lat, lon, t }));
        this.recording = v.recording === true && this.points.length < MAX_POINTS;
      }
    } catch {
      // unreadable: start empty
    }
  }

  start(): void {
    if (this.points.length >= MAX_POINTS) {
      this.full = true;
      return;
    }
    this.recording = true;
    this.save();
  }

  stop(): void {
    this.recording = false;
    this.save();
  }

  clear(): void {
    this.points = [];
    this.full = false;
    this.save();
  }

  /** Records a fix when recording and worth keeping; true when a point was added. */
  add(fix: Fix): boolean {
    if (!this.recording || !finite(fix.lat) || !finite(fix.lon) || !finite(fix.t)) return false;
    if (finite(fix.accuracy) && fix.accuracy > MAX_ACCURACY_M) return false;
    const last = this.points[this.points.length - 1];
    if (last) {
      if (fix.t <= last.t) return false;
      if (haversine(last, fix) * 1000 < MIN_MOVE_M && fix.t - last.t < MIN_INTERVAL_MS) return false;
    }
    this.points.push({ lat: fix.lat, lon: fix.lon, t: fix.t });
    if (this.points.length >= MAX_POINTS) {
      this.full = true;
      this.recording = false;
      this.save();
      return true;
    }
    if (++this.unsaved >= SAVE_EVERY) this.save();
    return true;
  }

  /** Writes now (also called when the page is hidden, so the last points survive a closed tab). */
  save(): void {
    this.unsaved = 0;
    try {
      this.storage?.setItem(KEY, JSON.stringify({ recording: this.recording, points: this.points.map((p) => [Math.round(p.lat * 1e6) / 1e6, Math.round(p.lon * 1e6) / 1e6, p.t]) }));
      this.saved = true;
    } catch {
      // Storage full or blocked: keep recording in memory and say so; the export still works
      this.saved = false;
    }
  }

  get stats(): { distanceKm: number; durationMs: number; segments: number } {
    return trackStats(this.points);
  }
}

/** Track split where the GPS was off for a while: a straight line across that gap would be invented. */
export function segments(points: TrackPoint[]): TrackPoint[][] {
  const out: TrackPoint[][] = [];
  for (const p of points) {
    const seg = out[out.length - 1];
    if (!seg || p.t - seg[seg.length - 1].t > SEGMENT_GAP_MS) out.push([p]);
    else seg.push(p);
  }
  return out;
}

/** Distance sailed (within segments only) and time under way (sum of segment durations). */
export function trackStats(points: TrackPoint[]): { distanceKm: number; durationMs: number; segments: number } {
  const segs = segments(points);
  let distanceKm = 0;
  let durationMs = 0;
  for (const s of segs) {
    for (let i = 1; i < s.length; i++) distanceKm += haversine(s[i - 1], s[i]);
    durationMs += s[s.length - 1].t - s[0].t;
  }
  return { distanceKm, durationMs, segments: segs.length };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** GPX 1.1: one track, one segment per stretch without a long GPS gap. */
export function toGpx(points: TrackPoint[], name: string, marks: LogMark[] = []): string {
  const segs = segments(points)
    .map((s) => `    <trkseg>\n${s.map((p) => `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><time>${new Date(p.t).toISOString()}</time></trkpt>`).join('\n')}\n    </trkseg>`)
    .join('\n');
  const time = points.length ? `\n  <metadata><name>${esc(name)}</name><time>${new Date(points[0].t).toISOString()}</time></metadata>` : `\n  <metadata><name>${esc(name)}</name></metadata>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Kornog" xmlns="http://www.topografix.com/GPX/1/1">${time}${markWaypoints(marks)}\n  <trk>\n    <name>${esc(name)}</name>\n${segs}\n  </trk>\n</gpx>\n`;
}

/** File name of the export: kornog-trace-2026-12-22.gpx (date of the first point, local). */
export function gpxFileName(points: TrackPoint[], nowMs: number): string {
  const d = new Date(points[0]?.t ?? nowMs);
  const p = (n: number) => String(n).padStart(2, '0');
  return L(`kornog-trace-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.gpx`, `kornog-track-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.gpx`);
}
