/**
 * A day of forecast in one word and one wind, by one rule for every screen: the home card, the day
 * view, the sea bulletin and the weather window. The hours are the daylight ones, rated by the very
 * limits of the window; a light wind is « trop calme », never a refusal, and an unknown value is
 * never good. Pure functions in base units (m/s, m, UNIX seconds).
 */
import { L } from '../i18n';
import { dayKey, type DayZone } from '../data/day';
import { compass, KN_PER_MS } from '../data/units';
import { solarElevation } from '../timeline/sun';
import { localHour } from './table-model';
import { classifyHour, dayReason, findWindows, nogoKind, samplesFromResponses, type HourSample, type HourVerdict, type NogoKind, type WindowLimits } from './window';

const HOUR = 3600;
/** Sun's upper edge on the horizon, with the usual refraction. */
const HORIZON_DEG = -0.833;
/** A shift under this is the same wind for a sailor. */
const SHIFT_DEG = 45;
/** Gusts by night stronger than by day by this much are told: about 5 kt. */
const NOTABLE_MS = 5 / KN_PER_MS;

export interface DaySample extends HourSample {
  /** Where the wind comes from, degrees. */
  dir: number | null;
}

type Hourly = Parameters<typeof samplesFromResponses>[0];

/** An hour of daylight begins and ends with the sun up, as the window counts it. */
export function sunUp(t: number, lat: number, lon: number): boolean {
  const up = (x: number) => solarElevation(new Date(x * 1000), lat, lon) > HORIZON_DEG;
  return up(t) && up(t + HOUR);
}

/** The hours not over at `from`, with their direction; the sun says the daylight when the answer does not. */
export function daySamples(forecast: Hourly, sea: Hourly | null, place: { lat: number; lon: number }, from: number): DaySample[] {
  const dirs = new Map((forecast.hourly?.time ?? []).map((t, i) => [Number(t), forecast.hourly?.wind_direction_10m?.[i] ?? null]));
  return samplesFromResponses(forecast, sea, from).map((s) => ({ ...s, day: s.day ?? sunUp(s.t, place.lat, place.lon), dir: dirs.get(s.t) ?? null }));
}

/** The hours that speak for a day: its daylight, or all of them where the sun does not rise. */
const daylight = <T extends { day: boolean | null }>(day: T[]): T[] => {
  const light = day.filter((s) => s.day);
  return light.length ? light : day;
};

export interface DayWind {
  /** Lowest and highest mean wind, m/s; null when unknown. */
  wind: [number, number] | null;
  gust: number | null;
  /** Strongest gust of the night, only when it is notably stronger than by day. */
  nightGust: number | null;
  /** Where it comes from, degrees, in order: several when it shifts. */
  dirs: number[];
}

type Blow = Pick<DaySample, 'wind' | 'gust' | 'dir' | 'day'>;
const known = (v: (number | null)[]) => v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));

/** Mean direction weighted by the wind; null when it is unknown or comes from everywhere. */
function meanDir(hours: Blow[]): number | null {
  let x = 0;
  let y = 0;
  let sum = 0;
  for (const h of hours) {
    if (h.wind === null || h.dir === null) continue;
    const r = (h.dir * Math.PI) / 180;
    x += Math.sin(r) * h.wind;
    y += Math.cos(r) * h.wind;
    sum += h.wind;
  }
  if (!sum || Math.hypot(x, y) < 0.3 * sum) return null;
  return ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
}
const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** The wind of a day's daylight. Null when there is no hour at all. */
export function dayWind(day: Blow[]): DayWind | null {
  const light = daylight(day);
  if (!light.length) return null;
  const wind = known(light.map((s) => s.wind));
  const gusts = known(light.map((s) => s.gust));
  const night = known(day.filter((s) => !light.includes(s)).map((s) => s.gust));
  const gust = gusts.length ? Math.max(...gusts) : null;
  const strongest = night.length ? Math.max(...night) : null;
  // Morning, middle and end of the day: enough to see a breeze set in, and one odd hour does not count
  const third = Math.ceil(light.length / 3);
  const parts = [0, 1, 2].map((k) => meanDir(light.slice(k * third, (k + 1) * third))).filter((d): d is number => d !== null);
  const [first, last] = [parts[0], parts[parts.length - 1]];
  // The middle counts only when the wind goes there and comes back: on the way from one to the other it says nothing
  const detour = parts.length === 3 && apart(first, parts[1]) >= SHIFT_DEG && apart(parts[1], last) >= SHIFT_DEG && apart(first, parts[1]) + apart(parts[1], last) > apart(first, last) + 1;
  const mean = meanDir(light);
  return {
    wind: wind.length ? [Math.min(...wind), Math.max(...wind)] : null,
    gust,
    nightGust: strongest !== null && (gust === null || strongest - gust >= NOTABLE_MS) ? strongest : null,
    dirs: detour ? parts : parts.length > 1 && apart(first, last) >= SHIFT_DEG ? [first, last] : mean !== null ? [mean] : parts.slice(0, 1)
  };
}

/** « ONO », « S puis ONO » ; empty when unknown. */
export function turnText(dirs: number[]): string {
  const names = dirs.map(compass).filter((n, i, all) => n !== all[i - 1]);
  return names.join(L(' puis ', ' then '));
}

/** good: the whole day fits. near: it does, close to a limit. part: some hours do, long enough to go out. */
export type DayKind = 'good' | 'near' | 'part' | 'short' | 'calm' | 'rain' | 'danger' | 'unknown';

export interface DayOutlook extends DayWind {
  /** Local calendar day, in `zone`. */
  day: string;
  zone: DayZone;
  kind: DayKind;
  /** One word for the day, or the hours that fit. */
  word: string;
  /** The same in one word, for a column of 44 px. */
  brief: string;
  /** What must not be missed beside hours that fit: too strong the rest of the day. */
  tail: string;
  /** The same in full. */
  reason: string;
  /** The hour to look at: when the outing begins, else the middle of the day. UNIX seconds. */
  at: number;
}

const WORD: Record<Exclude<DayKind, 'part'>, string> = {
  good: L('bon', 'good'),
  near: L('limite', 'borderline'),
  short: L('trop court', 'too short'),
  calm: L('trop calme', 'too calm'),
  rain: L('pluie', 'rain'),
  danger: L('trop fort', 'too strong'),
  unknown: L('inconnu', 'unknown')
};

const BRIEF: Partial<typeof WORD> = { short: L('court', 'short'), calm: L('calme', 'calm'), danger: L('fort', 'strong') };
/** Not too much mean wind: « fort » beside the 12–15 knots shown would be read as that wind. */
const ROUGH = { word: L('mer trop forte', 'sea too rough'), brief: L('mer', 'sea') };
const GUSTY = { word: L('rafales trop fortes', 'gusts too strong'), brief: L('rafales', 'gusts') };

/** « 4 h favorables, sinon trop calme », from the daylight; a gale by night is told to who sails by night. */
export function dayWords(day: HourSample[], limits: WindowLimits): string {
  const light = daylight(day);
  const night = limits.daylightOnly ? [] : day.filter((s) => !light.includes(s)).map((s) => classifyHour(s, limits));
  return dayReason(light.map((s) => classifyHour(s, limits))) + (night.some((v) => nogoKind(v.blockers) === 'danger') ? L(', trop fort la nuit', ', too strong at night') : '');
}

/** Why no outing fits in these hours. Any hour too strong weighs more than all the light ones. */
export function noWindowKind(hours: Pick<HourVerdict, 'status' | 'blockers'>[]): 'danger' | 'unknown' | 'short' | 'rain' | 'calm' {
  const bad = hours.filter((v) => v.status === 'nogo');
  const count = (k: NogoKind) => bad.filter((v) => nogoKind(v.blockers) === k).length;
  if (count('danger')) return 'danger';
  if (count('missing')) return 'unknown';
  if (!bad.length) return 'short';
  return count('rain') > count('calm') ? 'rain' : 'calm';
}

function verdict(day: DaySample[], limits: WindowLimits, zone: DayZone): Pick<DayOutlook, 'kind' | 'word' | 'brief' | 'tail' | 'at'> {
  const light = daylight(day);
  const verdicts = light.map((s) => classifyHour(s, limits));
  const bad = verdicts.filter((v) => v.status === 'nogo');
  const middle = light[Math.floor(light.length / 2)].t;
  const say = (kind: Exclude<DayKind, 'part'>, at = middle) => ({ kind, word: WORD[kind], brief: BRIEF[kind] ?? WORD[kind], tail: '', at });
  // By night too, an outing can be longer than the daylight: the day then has to fit whole
  const durationH = limits.daylightOnly ? limits.durationH : Math.min(limits.durationH, light.length);
  const best = findWindows(light, { ...limits, durationH }).windows[0];
  if (!best) {
    const why = noWindowKind(verdicts);
    const hoursOf = (b: HourVerdict['blockers'][number]) => bad.filter((v) => v.blockers.includes(b)).length;
    const cause = why !== 'danger' || hoursOf('windMax') ? {} : hoursOf('gust') >= hoursOf('wave') ? GUSTY : ROUGH;
    return { ...say(why), ...cause };
  }
  if (!bad.length) return best.hours.some((v) => v.status === 'ok') ? say('good') : say('near');
  const hour = (t: number) => (typeof zone === 'string' ? localHour(t, zone) : Math.floor((((t + zone) / HOUR) % 24 + 24) % 24));
  const hours = L(`${hour(best.start)}–${hour(best.end) || 24} h`, `${hour(best.start)}–${hour(best.end) || 24} h`);
  return {
    kind: 'part',
    word: hours,
    brief: hours,
    tail: bad.some((v) => nogoKind(v.blockers) === 'danger') ? L('sinon fort', 'else strong') : '',
    at: best.start
  };
}

/** One outlook per local day, in order. */
export function dayOutlooks(samples: DaySample[], limits: WindowLimits, zone: DayZone): DayOutlook[] {
  const days = new Map<string, DaySample[]>();
  for (const s of samples) {
    const k = dayKey(s.t, zone);
    (days.get(k) ?? days.set(k, []).get(k)!).push(s);
  }
  return [...days].map(([day, hours]) => ({ day, zone, ...dayWind(hours)!, ...verdict(hours, limits, zone), reason: dayWords(hours, limits) }));
}
