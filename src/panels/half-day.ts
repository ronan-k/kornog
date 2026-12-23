/**
 * « Où naviguer ? »: each spot over a morning or an afternoon, against the sailor's limits. The
 * hours are rated by the very rules of the « Quand sortir ? » tab, and told in the words of the day cards.
 */
import { L } from '../i18n';
import { dayKey } from '../data/day';
import type { SpotResponse } from '../data/spots';
import { formatDay } from './charts';
import { localHour } from './table-model';
import { dayStart } from './time-window';
import { classifyHour, dayReason, nogoKind, samplesFromResponses, type HourSample, type WindowLimits } from './window';

const HOUR = 3600;
export type Half = 'am' | 'pm';
/** Local hours, the last one not included. */
export const HALF_HOURS: Record<Half, [number, number]> = { am: [8, 13], pm: [13, 18] };
/** With less than this left, the next half-day is the one to look at. */
const WORTH_H = 2;

export interface Choice {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string;
  half: Half;
}
export interface DayOption {
  day: string;
  label: string;
  halves: Half[];
}

/** Today, tomorrow and the coming weekend, without what is over. */
export function halfDays(now: number, tz: string): DayOption[] {
  // From noon: a day of 23 or 25 hours cannot skip a date
  const noon = dayStart(now, tz) + 12 * HOUR;
  const hour = localHour(now, tz);
  const out: DayOption[] = [];
  for (let k = 0; k < 8; k++) {
    const t = noon + k * 24 * HOUR;
    const day = dayKey(t, tz);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    if (k > 1 && weekday !== 6 && weekday !== 0) continue;
    const halves = (['am', 'pm'] as const).filter((h) => k > 0 || hour < HALF_HOURS[h][1]);
    if (!halves.length) continue;
    const name = formatDay(t, tz);
    out.push({ day, halves, label: k === 0 ? L('Aujourd’hui', 'Today') : k === 1 ? L('Demain', 'Tomorrow') : name.charAt(0).toUpperCase() + name.slice(1) });
  }
  return out;
}

export function defaultChoice(now: number, tz: string): Choice {
  const today = dayKey(now, tz);
  const hour = localHour(now, tz);
  for (const d of halfDays(now, tz)) {
    const half = d.halves.find((x) => d.day !== today || HALF_HOURS[x][1] - hour >= WORTH_H);
    if (half) return { day: d.day, half };
  }
  return { day: today, half: 'pm' };
}

/** good: every hour of daylight fits. part: some do. The rest says why none does. */
export type Kind = 'good' | 'part' | 'calm' | 'other' | 'danger' | 'unknown';

export interface Rating {
  kind: Kind;
  text: string;
  /** Lowest and highest mean wind, m/s; null when unknown. */
  wind: [number, number] | null;
  gust: number | null;
  wave: number | null;
  /** First hour rated, UNIX seconds. */
  start: number | null;
  /** 0 to 1: share of the daylight hours inside the limits, those close to a limit counting less. */
  score: number;
}

export function rateHalfDay(spot: { forecast: SpotResponse; sea: SpotResponse | null }, limits: WindowLimits, { day, half }: Choice, now: number): Rating {
  const tz = spot.forecast.timezone;
  const [from, to] = HALF_HOURS[half];
  const hours = samplesFromResponses(spot.forecast, spot.sea, now).filter((s) => {
    const h = localHour(s.t, tz);
    return h >= from && h < to && dayKey(s.t, tz) === day;
  });
  const known = (pick: (s: HourSample) => number | null) => hours.map(pick).filter((v): v is number => v !== null);
  const wind = known((s) => s.wind);
  const gust = known((s) => s.gust);
  const wave = known((s) => s.wave);
  const facts = {
    wind: wind.length ? ([Math.min(...wind), Math.max(...wind)] as [number, number]) : null,
    gust: gust.length ? Math.max(...gust) : null,
    wave: wave.length ? Math.max(...wave) : null,
    start: hours[0]?.t ?? null
  };
  if (!facts.wind) return { kind: 'unknown', text: L('pas de prévision', 'no forecast'), score: 0, ...facts };

  const verdicts = hours.map((s) => classifyHour(s, limits));
  // Before sunrise nobody blames the spot
  const light = verdicts.filter((v) => !v.blockers.includes('night'));
  const score = light.length ? light.reduce((a, v) => a + (v.status === 'ok' ? 1 : v.status === 'marginal' ? 0.6 : 0), 0) / light.length : 0;
  const kinds = (light.length ? light : verdicts).filter((v) => v.status === 'nogo').map((v) => nogoKind(v.blockers));
  const danger = kinds.includes('danger');
  if (facts.wave === null && !danger) return { kind: 'unknown', text: L('vagues inconnues', 'waves unknown'), score: 0, ...facts };
  const text = dayReason(verdicts);
  if (score > 0) return { kind: kinds.length ? 'part' : 'good', text, score, ...facts };
  const all = (k: string) => kinds.every((x) => x === k);
  return { kind: danger ? 'danger' : all('missing') ? 'unknown' : all('calm') ? 'calm' : 'other', text, score, ...facts };
}

const ORDER: Kind[] = ['good', 'part', 'calm', 'other', 'danger', 'unknown'];

/** Best fit first; without any hour that fits, too calm before too strong, and the unknown last. */
export function rankSpots<T extends { rating: Rating }>(spots: readonly T[]): T[] {
  return [...spots].sort((a, b) => b.rating.score - a.rating.score || ORDER.indexOf(a.rating.kind) - ORDER.indexOf(b.rating.kind));
}
