/**
 * « Aujourd’hui » in words and events: the wind trend, the strongest gust, the rain spells, the
 * sun and the tides, all computed from the hourly data. Pure functions in base units (m/s, mm, m,
 * UNIX seconds). A missing value is said to be missing: it never reads as calm or dry.
 */
import { dayKey, type DayZone } from '../data/day';
import { compass } from '../data/units';
import { solarElevation } from '../timeline/sun';
import { tideExtremes, type TideExtreme } from './sailing';
import { localHour } from './table-model';
import { nextDayStart } from './time-window';

type Values = (number | null)[];
const HOUR = 3600;
const ok = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** Index of the hour nearest to `now` that has a wind value, −1 when none is within two hours. */
export function currentIndex(time: number[], wind: Values, now: number): number {
  let best = -1;
  for (let i = 0; i < time.length; i++) {
    if (!ok(wind[i])) continue;
    if (best < 0 || Math.abs(time[i] - now) < Math.abs(time[best] - now)) best = i;
  }
  return best >= 0 && Math.abs(time[best] - now) <= 2 * HOUR ? best : -1;
}

export interface Scope {
  start: number;
  end: number;
  label: string;
}

/** With under six hours left in the day, « today » is over for a sailor: tomorrow is told too. */
const EVENING_H = 6;

export function summaryScope(now: number, zone: DayZone): Scope {
  const start = Math.floor(now / HOUR) * HOUR;
  const midnight = nextDayStart(now, zone);
  if (midnight - now >= EVENING_H * HOUR) return { start, end: midnight, label: 'Aujourd’hui' };
  return { start, end: nextDayStart(midnight, zone), label: 'Ce soir et demain' };
}

// ---------------------------------------------------------------------------------------------
// Wind

export interface Trend {
  kind: 'calm' | 'steady' | 'rising' | 'falling' | 'peak' | 'dip' | 'variable';
  from: number;
  to: number;
  min: number;
  max: number;
  mean: number;
  /** Hour of the peak or of the lull; of the strongest wind when it merely varies. */
  extreme?: { t: number; v: number };
}

/** A change below this (about 5 kt) is not worth a word. */
const NOTABLE_MS = 2.5;
const CALM_MS = 1.5;

export function windTrend(points: { t: number; v: number }[]): Trend | null {
  if (!points.length) return null;
  const v = points.map((p) => p.v);
  // A three-hour mean decides the shape, so one odd hour does not; the figures told are the real ones
  const smooth = v.map((_, i) => {
    const near = v.slice(Math.max(0, i - 1), i + 2);
    return near.reduce((a, b) => a + b, 0) / near.length;
  });
  const min = Math.min(...v);
  const max = Math.max(...v);
  const base = { from: v[0], to: v[v.length - 1], min, max, mean: v.reduce((a, b) => a + b, 0) / v.length };
  if (max < CALM_MS) return { kind: 'calm', ...base };
  const first = smooth[0];
  const last = smooth[smooth.length - 1];
  const hi = Math.max(...smooth);
  const lo = Math.min(...smooth);
  if (hi - lo < NOTABLE_MS) return { kind: 'steady', ...base };
  const above = Math.min(hi - first, hi - last);
  const below = Math.min(first - lo, last - lo);
  if (Math.max(above, below) >= NOTABLE_MS) {
    const peak = above >= below;
    const p = points[v.indexOf(peak ? max : min)];
    return { kind: peak ? 'peak' : 'dip', ...base, extreme: { t: p.t, v: p.v } };
  }
  if (last - first >= NOTABLE_MS) return { kind: 'rising', ...base };
  if (first - last >= NOTABLE_MS) return { kind: 'falling', ...base };
  return { kind: 'variable', ...base, extreme: { t: points[v.indexOf(max)].t, v: max } };
}

/** Smallest angle between two directions, degrees. */
function turn(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// ---------------------------------------------------------------------------------------------
// Rain

export interface RainSpell {
  start: number;
  end: number;
  /** mm */
  total: number;
}

/** From this amount in an hour, it rains (the smallest step the models give). */
export const WET_MM = 0.1;

/** Rain spells in (start, end]. An hourly value is the total of the hour before it. */
export function rainSpells(time: number[], rain: Values, start: number, end: number): RainSpell[] {
  const out: RainSpell[] = [];
  time.forEach((t, i) => {
    const v = rain[i];
    if (t <= start || t > end || !ok(v) || v < WET_MM) return;
    const last = out[out.length - 1];
    if (last && t - HOUR - last.end <= HOUR) {
      last.end = t;
      last.total += v;
    } else out.push({ start: t - HOUR, end: t, total: v });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// The sentence

export interface SummaryFormat {
  speed: (ms: number) => string;
  rain: (mm: number) => string;
}

export interface DaySeries {
  time: number[];
  wind: Values;
  gust: Values;
  dir: Values;
  /** mm per hour; null while it is still loading (then nothing is said about it). */
  rain: Values | null;
}

/** « 15 h », « minuit », « demain 6 h ». */
export function whenLabel(t: number, now: number, tz: string): string {
  if (t === nextDayStart(now, tz)) return 'minuit';
  const hour = localHour(t, tz);
  return `${dayKey(t, tz) === dayKey(now, tz) ? '' : 'demain '}${hour === 0 ? 'minuit' : `${hour} h`}`;
}

export function daySentence(s: DaySeries, now: number, tz: string, f: SummaryFormat): string {
  const { start, end } = summaryScope(now, tz);
  const when = (t: number) => whenLabel(t, now, tz);
  const idx = s.time.map((_, i) => i).filter((i) => s.time[i] >= start && s.time[i] < end);
  const parts = [windPart(s, idx, when, f), gustPart(s, idx, when, f)];
  if (s.rain) parts.push(rainPart(s.time, s.rain, start, end, when, f));
  return parts.join(' ');
}

function windPart(s: DaySeries, idx: number[], when: (t: number) => string, f: SummaryFormat): string {
  const known = idx.filter((i) => ok(s.wind[i]));
  const t = windTrend(known.map((i) => ({ t: s.time[i], v: s.wind[i] as number })));
  if (!t) return 'Vent : données manquantes.';
  if (t.kind === 'calm') return `Presque pas de vent, ${f.speed(t.max)} au plus.`;
  const dirs = known.filter((i) => ok(s.dir[i])).map((i) => s.dir[i] as number);
  const a = dirs[0];
  const b = dirs[dirs.length - 1];
  const from = dirs.length ? ` de ${compass(a)}${turn(a, b) >= 45 ? ` tournant ${compass(b)}` : ''}` : '';
  const at = t.extreme ? ` vers ${when(t.extreme.t)}` : '';
  const last = when(s.time[known[known.length - 1]]);
  const told: Record<Exclude<Trend['kind'], 'calm'>, string> = {
    steady: ` stable autour de ${f.speed(t.mean)}`,
    variable: `, entre ${f.speed(t.min)} et ${f.speed(t.max)}, au plus fort${at}`,
    rising: `, de ${f.speed(t.from)} fraîchissant à ${f.speed(t.to)} d’ici ${last}`,
    falling: `, de ${f.speed(t.from)} mollissant à ${f.speed(t.to)} d’ici ${last}`,
    peak: `, de ${f.speed(t.from)} fraîchissant à ${f.speed(t.extreme?.v ?? t.max)}${at}, puis mollissant à ${f.speed(t.to)}`,
    dip: `, de ${f.speed(t.from)} mollissant à ${f.speed(t.extreme?.v ?? t.min)}${at}, puis fraîchissant à ${f.speed(t.to)}`
  };
  return `Vent${from}${told[t.kind]}${known.length < idx.length ? ' (données incomplètes)' : ''}.`;
}

function gustPart(s: DaySeries, idx: number[], when: (t: number) => string, f: SummaryFormat): string {
  const known = idx.filter((i) => ok(s.gust[i]));
  if (!known.length) return 'Rafales : données manquantes.';
  const top = known.reduce((a, b) => ((s.gust[b] as number) > (s.gust[a] as number) ? b : a));
  const low = Math.min(...known.map((i) => s.gust[i] as number));
  const max = s.gust[top] as number;
  return `Rafales jusqu’à ${f.speed(max)}${max - low >= NOTABLE_MS ? ` vers ${when(s.time[top])}` : ''}.`;
}

function rainPart(time: number[], rain: Values, start: number, end: number, when: (t: number) => string, f: SummaryFormat): string {
  const inside = time.map((t, i) => ({ t, v: rain[i] })).filter((x) => x.t > start && x.t <= end);
  const holes = inside.filter((x) => !ok(x.v)).length;
  if (!inside.length || holes === inside.length) return 'Pluie : données manquantes.';
  const spells = rainSpells(time, rain, start, end);
  if (!spells.length) return holes ? 'Pluie : données incomplètes, rien de prévu aux heures connues.' : 'Pas de pluie prévue.';
  const total = f.rain(spells.reduce((a, x) => a + x.total, 0));
  const tail = holes ? ', données incomplètes' : '';
  const span = (x: RainSpell) => {
    if (x.start <= start && x.end >= end) return 'sans arrêt';
    if (x.start <= start) return `jusqu’à ${when(x.end)}`;
    if (x.end >= end) return `à partir de ${when(x.start)}`;
    return `de ${when(x.start)} à ${when(x.end)}`;
  };
  if (spells.length <= 2) return `Pluie ${spells.map(span).join(' et ')} (${total}${tail}).`;
  const until = when(spells[spells.length - 1].end);
  return `Pluie par moments ${spells[0].start <= start ? `jusqu’à ${until}` : `entre ${when(spells[0].start)} et ${until}`} (${total}${tail}).`;
}

// ---------------------------------------------------------------------------------------------
// Sun, tides, sea

export interface SunEvent {
  kind: 'rise' | 'set';
  t: number;
}

/** Sun's upper edge on the horizon, with the usual refraction. */
const HORIZON_DEG = -0.833;

/** Sunrises and sunsets in the `spanH` hours after `from`, in order. Empty in polar day or night. */
export function sunEvents(from: number, spanH: number, lat: number, lon: number): SunEvent[] {
  const above = (t: number) => solarElevation(new Date(t * 1000), lat, lon) > HORIZON_DEG;
  const out: SunEvent[] = [];
  const step = 600;
  let was = above(from);
  for (let t = from; t < from + spanH * HOUR; t += step) {
    const up = above(t + step);
    if (up !== was) {
      let a = t;
      let b = t + step;
      while (b - a > 20) {
        const m = (a + b) / 2;
        if (above(m) === up) b = m;
        else a = m;
      }
      out.push({ kind: up ? 'rise' : 'set', t: Math.round(b) });
    }
    was = up;
  }
  return out;
}

export function nextTides(time: number[], level: Values, now: number): { high: TideExtreme | null; low: TideExtreme | null } {
  const next = tideExtremes(time, level).filter((e) => e.t >= now);
  return { high: next.find((e) => e.kind === 'high') ?? null, low: next.find((e) => e.kind === 'low') ?? null };
}

const SEA_STATES: [number, string][] = [
  [0.1, 'calme'],
  [0.5, 'belle'],
  [1.25, 'peu agitée'],
  [2.5, 'agitée'],
  [4, 'forte'],
  [6, 'très forte'],
  [9, 'grosse'],
  [14, 'très grosse']
];

/** Douglas scale in its French wording, from the significant wave height in metres. */
export function seaState(height: number): string {
  return SEA_STATES.find(([max]) => height < max)?.[1] ?? 'énorme';
}
