/**
 * Sailing weather window finder: pure logic. Given hourly wind, gusts, sea state, rain and
 * daylight, and the sailor's limits, it rates every hour and lists the best runs of good hours.
 *
 * All values are in base units (m/s, m, mm/h). A missing value never counts as within limits:
 * an hour with a gap is a no-go, whatever the other values say.
 */
import { L } from '../i18n';
import { KN_PER_MS } from '../data/units';

/** What can stop (or nearly stop) an hour. */
export type Factor = 'windMin' | 'windMax' | 'gust' | 'wave' | 'rain' | 'night' | 'missing';
export type HourStatus = 'ok' | 'marginal' | 'nogo';

export interface WindowLimits {
  /** Mean wind, m/s. */
  windMin: number;
  windMax: number;
  /** Gusts, m/s. */
  gustMax: number;
  /** Significant wave height, m. */
  waveMax: number;
  /** Rain, mm/h. */
  rainMax: number;
  /** Length of an outing, hours. */
  durationH: number;
  daylightOnly: boolean;
}

/** 8 kt, 20 kt, 25 kt. */
export const DEFAULT_WINDOW_LIMITS: WindowLimits = {
  windMin: 8 / KN_PER_MS,
  windMax: 20 / KN_PER_MS,
  gustMax: 25 / KN_PER_MS,
  waveMax: 2,
  rainMax: 1,
  durationH: 4,
  daylightOnly: true
};

/** A careful start for a small boat or a new skipper: 5 to 12 kt, gusts 17 kt, 0.8 m, 3 h by day. */
export const CAUTIOUS_LIMITS: WindowLimits = {
  windMin: 5 / KN_PER_MS,
  windMax: 12 / KN_PER_MS,
  gustMax: 17 / KN_PER_MS,
  waveMax: 0.8,
  rainMax: 0.5,
  durationH: 3,
  daylightOnly: true
};

export interface HourSample {
  /** Start of the hour, unix seconds. */
  t: number;
  wind: number | null;
  gust: number | null;
  wave: number | null;
  rain: number | null;
  /** True by day, false by night, null when unknown. */
  day: boolean | null;
}

export interface HourVerdict {
  t: number;
  status: HourStatus;
  /** Limits crossed (or data missing); empty unless `status` is `nogo`. */
  blockers: Factor[];
  /** The factor closest to its limit (marginal), or the first blocker (no-go); null when comfortably ok. */
  limiting: Factor | null;
}

export interface Window {
  start: number;
  /** End of the last hour, unix seconds. */
  end: number;
  /** 0 to 1: share of comfortable hours, marginal ones counting less. */
  score: number;
  hours: (HourVerdict & { sample: HourSample })[];
}

export interface Blocker {
  factor: Factor;
  hours: number;
}

export interface WindowResult {
  windows: Window[];
  /** Blocking hours per factor, most frequent first. */
  blockers: Blocker[];
}

const HOUR = 3600;
/** Within this share of a limit, an hour is "marginal". */
const MARGIN = 0.1;
const MARGINAL_QUALITY = 0.6;
const ORDER: Factor[] = ['missing', 'night', 'windMin', 'windMax', 'gust', 'wave', 'rain'];

const present = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v);

export function classifyHour(s: HourSample, l: WindowLimits): HourVerdict {
  const blockers: Factor[] = [];
  /** Relative room left before a limit, smaller is tighter; only for values that pass. */
  const tight: { factor: Factor; room: number }[] = [];

  const upper = (v: number | null, max: number, factor: Factor) => {
    if (!present(v)) return void (blockers.includes('missing') || blockers.push('missing'));
    if (v > max) blockers.push(factor);
    else if (v > max * (1 - MARGIN)) tight.push({ factor, room: max === 0 ? 0 : (max - v) / max });
  };
  if (!present(s.wind)) blockers.push('missing');
  else if (s.wind < l.windMin) blockers.push('windMin');
  else if (s.wind < l.windMin * (1 + MARGIN)) tight.push({ factor: 'windMin', room: (s.wind - l.windMin) / l.windMin });
  if (present(s.wind)) upper(s.wind, l.windMax, 'windMax');
  upper(s.gust, l.gustMax, 'gust');
  upper(s.wave, l.waveMax, 'wave');
  upper(s.rain, l.rainMax, 'rain');
  if (l.daylightOnly) {
    if (s.day === null) blockers.includes('missing') || blockers.push('missing');
    else if (!s.day) blockers.push('night');
  }

  if (blockers.length) return { t: s.t, status: 'nogo', blockers: sortFactors(blockers), limiting: sortFactors(blockers)[0] };
  if (tight.length) {
    tight.sort((a, b) => a.room - b.room);
    return { t: s.t, status: 'marginal', blockers: [], limiting: tight[0].factor };
  }
  return { t: s.t, status: 'ok', blockers: [], limiting: null };
}

/** What kind of « no » it is. Too little wind must never look like too much. */
export type NogoKind = 'danger' | 'night' | 'missing' | 'rain' | 'calm';

export function nogoKind(blockers: Factor[]): NogoKind {
  if (blockers.some((f) => f === 'windMax' || f === 'gust' || f === 'wave')) return 'danger';
  if (blockers.includes('night')) return 'night';
  if (blockers.includes('missing')) return 'missing';
  if (blockers.includes('rain')) return 'rain';
  return 'calm';
}

const DANGER_WORD: Partial<Record<Factor, string>> = L({ windMax: 'vent', gust: 'rafales', wave: 'mer' }, { windMax: 'wind', gust: 'gusts', wave: 'sea' });

/** The day in a few words, from its daylight hours when it has any: « trop calme ». */
export function dayReason(day: Pick<HourVerdict, 'status' | 'blockers'>[]): string {
  const light = day.filter((v) => !v.blockers.includes('night'));
  if (!light.length) return day.some((v) => nogoKind(v.blockers) === 'danger') ? L('nuit, et trop fort', 'night, and too strong') : L('nuit', 'night');
  const good = light.filter((v) => v.status === 'ok').length;
  const near = light.filter((v) => v.status === 'marginal').length;
  const bad = light.filter((v) => v.status === 'nogo');
  const count = (k: NogoKind) => bad.filter((v) => nogoKind(v.blockers) === k).length;
  const kinds: NogoKind[] = ['danger', 'missing', 'rain', 'calm'];
  // The most frequent reason; danger first when equal
  const top = kinds.reduce((a, b) => (count(b) > count(a) ? b : a));
  let why = '';
  if (bad.length) {
    if (top === 'danger') {
      const words = (['windMax', 'gust', 'wave'] as const).filter((f) => bad.some((v) => v.blockers.includes(f))).map((f) => DANGER_WORD[f]);
      why = L(`trop fort : ${words.join(', ')}`, `too strong: ${words.join(', ')}`);
    } else why = L({ missing: 'données manquantes', rain: 'pluie', calm: 'trop calme' }, { missing: 'missing data', rain: 'rain', calm: 'too calm' })[top as 'missing' | 'rain' | 'calm'];
    // Danger is told even when it is not the main reason
    if (top !== 'danger' && count('danger')) why += L(`, et trop fort ${count('danger')} h`, `, and too strong for ${count('danger')} h`);
  }
  const some = [good ? L(`${good} h favorable${good > 1 ? 's' : ''}`, `${good} h good`) : '', near ? L(`${near} h limite${near > 1 ? 's' : ''}`, `${near} h borderline`) : ''].filter(Boolean).join(', ');
  if (!some) return why;
  return `${some}${why ? L(`, sinon ${why}`, `, otherwise ${why}`) : ''}`;
}

function sortFactors(f: Factor[]): Factor[] {
  return [...f].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
}

/** Maximal runs of consecutive hours (no gap in time, none a no-go) at least `durationH` long, best first. */
export function findWindows(samples: HourSample[], limits: WindowLimits): WindowResult {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const verdicts = sorted.map((s) => ({ ...classifyHour(s, limits), sample: s }));

  const counts = new Map<Factor, number>();
  for (const v of verdicts) for (const f of v.blockers) counts.set(f, (counts.get(f) ?? 0) + 1);
  const blockers = [...counts]
    .map(([factor, hours]) => ({ factor, hours }))
    .sort((a, b) => b.hours - a.hours || ORDER.indexOf(a.factor) - ORDER.indexOf(b.factor));

  const windows: Window[] = [];
  let run: typeof verdicts = [];
  const flush = () => {
    if (run.length >= Math.max(1, limits.durationH)) {
      const quality = run.reduce((sum, v) => sum + (v.status === 'ok' ? 1 : MARGINAL_QUALITY), 0) / run.length;
      windows.push({ start: run[0].t, end: run[run.length - 1].t + HOUR, score: quality, hours: run });
    }
    run = [];
  };
  for (const v of verdicts) {
    // A no-go hour or a gap in time ends the run
    if (v.status === 'nogo' || (run.length && v.t !== run[run.length - 1].t + HOUR)) flush();
    if (v.status !== 'nogo') run.push(v);
  }
  flush();

  windows.sort((a, b) => b.score - a.score || b.end - b.start - (a.end - a.start) || a.start - b.start);
  return { windows, blockers };
}

export interface LimitFormatters {
  speed: (ms: number) => string;
  wave: (m: number) => string;
  /** The waves are those outside these sheltered waters. */
  outside?: boolean;
  rain: (mmh: number) => string;
}

/** « Aucun créneau : les rafales dépassent 25 nd la plupart du temps. » */
export function limitingFactorSummary(blockers: Blocker[], l: WindowLimits, totalHours: number, fmt: LimitFormatters): string {
  const top = blockers[0];
  if (!totalHours) return L('Aucun créneau : pas de prévision disponible.', 'No window: no forecast available.');
  if (!top) return L(`Aucun créneau : les bonnes heures ne font jamais ${l.durationH} h d’affilée.`, `No window: the good hours never last ${l.durationH} h in a row.`);
  const what: Record<Factor, string> = {
    windMin: L(`le vent moyen reste sous ${fmt.speed(l.windMin)}`, `the mean wind stays below ${fmt.speed(l.windMin)}`),
    windMax: L(`le vent moyen dépasse ${fmt.speed(l.windMax)}`, `the mean wind exceeds ${fmt.speed(l.windMax)}`),
    gust: L(`les rafales dépassent ${fmt.speed(l.gustMax)}`, `gusts exceed ${fmt.speed(l.gustMax)}`),
    wave: L(`la mer${fmt.outside ? ' du large' : ''} dépasse ${fmt.wave(l.waveMax)}`, `the sea${fmt.outside ? ' outside' : ''} exceeds ${fmt.wave(l.waveMax)}`),
    rain: L(`la pluie dépasse ${fmt.rain(l.rainMax)}`, `the rain exceeds ${fmt.rain(l.rainMax)}`),
    night: L('il fait nuit', 'it is dark'),
    missing: L('des données manquent', 'data is missing')
  };
  const often = `${what[top.factor]} ${top.hours / totalHours > 0.5 ? L('la plupart du temps', 'most of the time') : L('le plus souvent', 'most often')}`;
  // A limit crossed by too much is always told, and before the rest, even when it is not the most frequent reason
  const danger = (b: Blocker) => b.factor === 'windMax' || b.factor === 'gust' || b.factor === 'wave';
  const others = blockers.filter((b) => b !== top && danger(b)).map((b) => `${what[b.factor]} (${b.hours} h)`);
  const parts = danger(top) ? [often, ...others] : [...others, often];
  return L(`Aucun créneau : ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, et ${parts[parts.length - 1]}` : parts[0]}.`, `No window: ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}` : parts[0]}.`);
}

/** Limits read back from storage: any missing or nonsensical field falls back to its default. */
export function sanitizeLimits(raw: unknown): WindowLimits {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (k: keyof WindowLimits, min: number, max: number): number => {
    const v = r[k];
    return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : (DEFAULT_WINDOW_LIMITS[k] as number);
  };
  return {
    windMin: num('windMin', 0, 60),
    windMax: num('windMax', 0, 60),
    gustMax: num('gustMax', 0, 80),
    waveMax: num('waveMax', 0, 30),
    rainMax: num('rainMax', 0, 100),
    durationH: Math.round(num('durationH', 1, 48)),
    daylightOnly: typeof r.daylightOnly === 'boolean' ? r.daylightOnly : DEFAULT_WINDOW_LIMITS.daylightOnly
  };
}

interface HourlyResponse {
  hourly?: Record<string, (number | null)[] | undefined>;
}

/**
 * Merge the forecast (wind, gusts, rain, daylight) and marine (waves) responses by timestamp and
 * drop the hours already over at `nowSec`. A series that is absent or not a number is missing.
 */
export function samplesFromResponses(forecast: HourlyResponse, marine: HourlyResponse | null, nowSec: number): HourSample[] {
  const time = (forecast.hourly?.time ?? []).map(Number);
  const f = forecast.hourly ?? {};
  const waveAt = new Map<number, number | null>();
  const mt = marine?.hourly?.time ?? [];
  const mw = marine?.hourly?.wave_height ?? [];
  mt.forEach((x, i) => waveAt.set(Number(x), mw[i] ?? null));
  const val = (series: (number | null)[] | undefined, i: number): number | null => {
    const v = series?.[i];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const out: HourSample[] = [];
  time.forEach((t, i) => {
    if (t + HOUR <= nowSec) return;
    // A sample stands for the hour that follows it: daylight only if the hour also ends in the day,
    // or « 11 h à 18 h » is offered with the sun set at 17:06 (persona re-test)
    const begins = val(f.is_day, i);
    const ends = i + 1 < time.length ? val(f.is_day, i + 1) : begins;
    const day = begins === null ? null : begins > 0 && (ends === null || ends > 0) ? 1 : 0;
    const wave = waveAt.get(t);
    out.push({
      t,
      wind: val(f.wind_speed_10m, i),
      gust: val(f.wind_gusts_10m, i),
      wave: typeof wave === 'number' && Number.isFinite(wave) ? wave : null,
      rain: val(f.precipitation, i),
      day: day === null ? null : day > 0
    });
  });
  return out;
}
