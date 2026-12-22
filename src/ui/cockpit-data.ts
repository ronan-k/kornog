/**
 * Pure helpers of the cockpit view: which hour to show, the 3-hour pressure trend, the next hours
 * of wind, the Beaufort name, and the grid cell a moving position is snapped to for requests.
 */
import { L } from '../i18n';
import type { Values } from '../panels/charts';
import { segmentAt, withRun, type Sources } from '../panels/sources';

const H = 3600;

/** Index of the hour nearest to `at` (UNIX seconds), clamped to the data; -1 when there is none. */
export function indexAt(time: number[], at: number): number {
  if (!time.length) return -1;
  let best = 0;
  for (let i = 1; i < time.length; i++) if (Math.abs(time[i] - at) < Math.abs(time[best] - at)) best = i;
  return best;
}

/** The model behind the hour `t` (UNIX seconds). `undefined`: not known yet; `null`: cannot be told. */
export function modelText(sources: Sources | null | undefined, t: number): string {
  if (sources === undefined) return L('en cours d’identification', 'being identified');
  const seg = sources && segmentAt(sources.segments, t);
  return seg ? withRun(seg.label, sources.runs) : L('mélange automatique d’Open-Meteo', 'automatic Open-Meteo mix');
}

export interface Trend {
  /** Change over the last 3 h, in the series' unit, or null when unknown. */
  delta: number | null;
  label: 'en hausse' | 'en baisse' | 'stable' | 'en hausse rapide' | 'en baisse rapide' | 'tendance inconnue';
}

/** The label is a key that code compares; this is what the screen shows. */
export function trendText(label: Trend['label']): string {
  const english: Record<Trend['label'], string> = { 'en hausse': 'rising', 'en baisse': 'falling', stable: 'steady', 'en hausse rapide': 'rising fast', 'en baisse rapide': 'falling fast', 'tendance inconnue': 'trend unknown' };
  return L<string>(label, english[label]);
}

/** Pressure now against 3 h earlier: stable under 1 hPa, rapid from 4 hPa. */
export function pressureTrend(time: number[], pressure: Values, at: number, rapid = 4, steady = 1): Trend {
  const i = indexAt(time, at);
  if (i < 0) return { delta: null, label: 'tendance inconnue' };
  const j = time.findIndex((t) => Math.abs(t - (time[i] - 3 * H)) < H / 2);
  const now = pressure[i];
  const before = j >= 0 ? pressure[j] : null;
  if (now === null || now === undefined || before === null || before === undefined) return { delta: null, label: 'tendance inconnue' };
  const delta = now - before;
  const a = Math.abs(delta);
  if (a < steady) return { delta, label: 'stable' };
  if (delta > 0) return { delta, label: a >= rapid ? 'en hausse rapide' : 'en hausse' };
  return { delta, label: a >= rapid ? 'en baisse rapide' : 'en baisse' };
}

export interface StripCell {
  t: number;
  speed: number | null;
  gust: number | null;
  direction: number | null;
}

export interface WindSeries {
  time: number[];
  windSpeed: Values;
  windGusts: Values;
  windDirection: Values;
}

/** The wind of the next `count` hours, starting with the hour nearest to `at`. */
export function windStrip(w: WindSeries, at: number, count = 6): StripCell[] {
  const i = indexAt(w.time, at);
  if (i < 0) return [];
  const out: StripCell[] = [];
  for (let k = i; k < Math.min(w.time.length, i + count); k++) {
    out.push({ t: w.time[k], speed: w.windSpeed[k] ?? null, gust: w.windGusts[k] ?? null, direction: w.windDirection[k] ?? null });
  }
  return out;
}

const BEAUFORT = L(
  ['Calme', 'Très légère brise', 'Légère brise', 'Petite brise', 'Jolie brise', 'Bonne brise', 'Vent frais', 'Grand frais', 'Coup de vent', 'Fort coup de vent', 'Tempête', 'Violente tempête', 'Ouragan'],
  ['Calm', 'Light air', 'Light breeze', 'Gentle breeze', 'Moderate breeze', 'Fresh breeze', 'Strong breeze', 'Near gale', 'Gale', 'Severe gale', 'Storm', 'Violent storm', 'Hurricane force']
);

export function beaufortName(force: number): string {
  return BEAUFORT[Math.max(0, Math.min(12, Math.round(force)))];
}

/** Snap a position to a 0.05° cell (about 5 km): a boat under way reuses one forecast request. */
export function quantisePlace(lat: number, lon: number): { lat: number; lon: number } {
  const snap = (v: number) => Number((Math.round(v / 0.05) * 0.05).toFixed(2));
  return { lat: snap(lat), lon: snap(lon) };
}
