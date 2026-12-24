/**
 * The line of the limits: does an outing fit, and when. It always says which day it speaks of, and
 * the rest of today is judged apart from tomorrow: a gale of tomorrow never puts « hors limites »
 * under a fine present. Pure functions in base units (m/s, m, UNIX seconds), by the clock of the place.
 */
import { L } from '../i18n';
import { noWindowKind } from './day-outlook';
import { whenLabel } from './day-summary';
import { localHour } from './table-model';
import { nextDayStart } from './time-window';
import { classifyHour, findWindows, nogoKind, type Factor, type HourSample, type HourVerdict, type LimitFormatters, type WindowLimits } from './window';

const HOUR = 3600;
/** From this hour the rest of the day is « ce soir ». */
const EVENING = 18;

export interface OutingOptions {
  now: number;
  /** Another day picked on the timeline: its midnight and its name. Null for the hours ahead. */
  day: { start: number; name: string } | null;
  tz: string;
  /** The sailor chose the limits: they are « vos limites ». */
  mine: boolean;
  format: LimitFormatters;
}

export interface OutingWords {
  /** An outing of the length wished fits. */
  ok: boolean;
  /** « Demain, hors limites : », with what follows in `text`. */
  verdict: string;
  text: string;
}

type Judged = HourVerdict & { sample: HourSample };

export function outingWords(samples: HourSample[], limits: WindowLimits, o: OutingOptions): OutingWords | null {
  const ahead = samples.filter((s) => s.t + HOUR > o.now);
  if (o.day) return dayWords(ahead, limits, o, o.day.start, o.day.name);
  const midnight = nextDayStart(o.now, o.tz);
  return restOfToday(ahead, limits, o, midnight) ?? dayWords(ahead, limits, o, midnight, L('Demain', 'Tomorrow'));
}

/** Null when the day is over: nothing of it is left to sail. */
function restOfToday(ahead: HourSample[], limits: WindowLimits, o: OutingOptions, midnight: number): OutingWords | null {
  const { now, tz } = o;
  // An outing may go on over midnight; the day after tomorrow is out of sight
  const end = nextDayStart(midnight, tz);
  const hours = judge(ahead.filter((s) => s.t < end), limits);
  const usable = hours.filter((v) => v.t < midnight && sailable(v, limits));
  const name = localHour(now, tz) >= EVENING ? L('Ce soir', 'Tonight') : L('Aujourd’hui', 'Today');
  const label = (t: number) => (t >= end ? L('demain 24 h', 'tomorrow 24:00') : t <= now ? L('maintenant', 'now') : whenLabel(t, now, tz));

  const windows = findWindows(hours.map((v) => v.sample), limits).windows.filter((w) => w.start < midnight).sort((a, b) => a.start - b.start);
  if (windows.length) return fits(name, windows, hours, midnight, limits, o, label);

  const present = usable[0]?.t <= now && usable[0].status !== 'nogo' ? usable[0] : null;
  const until = present ? runEnd(hours, present.t) : 0;
  if (Math.max(until, (usable[usable.length - 1]?.t ?? 0) + HOUR) - now < HOUR) return null;
  if (present) {
    const next = hours.find((v) => v.t === until);
    const gale = next && nogoKind(next.blockers) !== 'danger' ? galeAfter(hours, until, midnight, limits, o, label) : '';
    return {
      ok: false,
      verdict: L(`${name}, dans ${o.mine ? 'vos' : 'les'} limites jusqu’à ${label(until)}`, `${name}, within ${o.mine ? 'your' : 'the'} limits until ${label(until)}`),
      text: next ? `${L(', puis ', ', then ')}${gale ? `${brief(next)}${L(', et ', ', and ')}${gale}` : reason([next], limits, o.format)}.` : '.'
    };
  }
  // By night the present is not judged, but a wind that fits now must not read as refused
  const current = hours.find((v) => v.t <= now);
  const fine = current && classifyHour(current.sample, { ...limits, daylightOnly: false }).status !== 'nogo';
  const bad = usable.find((v) => v.status === 'nogo');
  return refused(name, usable, limits, o, fine && bad && bad.t > now ? L(` dès ${label(bad.t)}`, ` from ${label(bad.t)}`) : '');
}

/** One whole day, named. Null when the forecast does not reach it. */
function dayWords(ahead: HourSample[], limits: WindowLimits, o: OutingOptions, start: number, name: string): OutingWords | null {
  const end = nextDayStart(start, o.tz);
  const hours = judge(ahead.filter((s) => s.t >= start && s.t < end), limits);
  if (!hours.length) return null;
  const windows = findWindows(hours.map((v) => v.sample), limits).windows.sort((a, b) => a.start - b.start);
  const label = (t: number) => (t >= end ? L('24 h', '24:00') : t <= start ? L('0 h', '00:00') : whenLabel(t, start, o.tz));
  if (windows.length) return fits(name, windows, hours, end, limits, o, label);
  const usable = hours.filter((v) => sailable(v, limits));
  if (!usable.length) return { ok: false, verdict: L(`${name}, `, `${name}, `), text: L('nuit toute la journée.', 'dark all day.') };
  return refused(name, usable, limits, o, '');
}

function fits(name: string, windows: { start: number; end: number }[], hours: Judged[], dayEnd: number, limits: WindowLimits, o: OutingOptions, label: (t: number) => string): OutingWords {
  const told = windows.slice(0, 2);
  const text = told.map((w) => L(`${label(w.start)} à ${label(w.end)}`, `${label(w.start)} to ${label(w.end)}`)).join(L(', puis ', ', then '));
  // Good hours never hide the gale that comes after them
  const last = told[told.length - 1].end;
  const next = hours.find((v) => v.t === last);
  const after = next && nogoKind(next.blockers) === 'danger' ? reason([next], limits, o.format) : galeAfter(hours, last, dayEnd, limits, o, label);
  const gale = after && `${L(', puis ', ', then ')}${after}`;
  return { ok: true, verdict: `${name}, ${o.mine ? L('dans vos limites : ', 'within your limits: ') : L('dans les limites : ', 'within the limits: ')}`, text: `${text}${gale}.` };
}

/**
 * « rafales de plus de 25 nd dès 15 h »: the first hour too strong that could be sailed in the day, after `t`. Empty
 * without one. One limit is enough, the gusts first: the line has three lines of a phone.
 */
function galeAfter(hours: Judged[], t: number, dayEnd: number, limits: WindowLimits, o: OutingOptions, label: (t: number) => string): string {
  const gale = hours.find((v) => v.t > t && v.t < dayEnd && sailable(v, limits) && nogoKind(v.blockers) === 'danger');
  if (!gale) return '';
  const worst = (['gust', 'windMax', 'wave'] as const).filter((x) => gale.blockers.includes(x)).slice(0, 1);
  const why = reason([{ ...gale, blockers: worst }], limits, o.format);
  return L(`${why} dès ${label(gale.t)}`, `${why} from ${label(gale.t)}`);
}

/** What ends the good hours, in a word: the gale that follows has the rest of the line. */
function brief(v: Judged): string {
  const kind = nogoKind(v.blockers);
  return kind === 'rain' ? L('pluie', 'rain') : kind === 'calm' ? L('trop calme', 'too calm') : kind === 'night' ? L('nuit', 'dark') : L('données manquantes', 'data missing');
}

/** `since`: « dès 13 h », when the hours before are fine. */
function refused(name: string, usable: Judged[], limits: WindowLimits, o: OutingOptions, since: string): OutingWords {
  const kind = noWindowKind(usable);
  const say = (verdict: string, text: string): OutingWords => ({ ok: false, verdict: L(`${name}, ${verdict}${since} : `, `${name}, ${verdict}${since}: `), text: `${text}.` });
  if (kind === 'short') {
    const longest = Math.max(...usable.map((v) => (runEnd(usable, v.t) - v.t) / HOUR));
    return say(L('trop court', 'too short'), L(`${longest} h de suite au plus, pour une sortie de ${limits.durationH} h`, `${longest} h in a row at most, for an outing of ${limits.durationH} h`));
  }
  const why = reason(usable, limits, o.format);
  if (kind === 'unknown') return say(L('inconnu', 'unknown'), why);
  // Too little wind is a dull day, not a danger
  if (kind === 'calm') return say(o.mine ? L('trop calme pour vous', 'too calm for you') : L('trop calme', 'too calm'), why);
  // So is the rain: « hors limites » is kept for what is dangerous
  if (kind === 'rain') return say(o.mine ? L('trop de pluie pour vous', 'too wet for you') : L('trop de pluie', 'too wet'), L(`plus de ${o.format.rain(limits.rainMax)}`, `over ${o.format.rain(limits.rainMax)}`));
  return say(o.mine ? L('hors de vos limites', 'outside your limits') : L('hors limites', 'outside the limits'), why);
}

const judge = (samples: HourSample[], limits: WindowLimits): Judged[] => [...samples].sort((a, b) => a.t - b.t).map((sample) => ({ ...classifyHour(sample, limits), sample }));

/** An hour that could be sailed; one whose daylight is unknown stays, to be told as unknown. */
const sailable = (v: Judged, limits: WindowLimits) => !limits.daylightOnly || v.sample.day !== false;

/** End of the hours within the limits that follow each other from `t`. */
function runEnd(hours: Judged[], t: number): number {
  let end = t;
  while (hours.some((v) => v.t === end && v.status !== 'nogo')) end += HOUR;
  return end;
}

/** What stops these hours: every limit crossed by too much, the most frequent first, else the main reason. */
function reason(hours: Judged[], l: WindowLimits, f: LimitFormatters): string {
  const over = (what: string, max: string) => L(`${what} de plus de ${max}`, `${what} over ${max}`);
  const words: Record<Factor, string> = {
    windMax: over(L('vent', 'wind'), f.speed(l.windMax)),
    gust: over(L('rafales', 'gusts'), f.speed(l.gustMax)),
    wave: over(f.outside ? L('mer du large', 'sea outside') : L('mer', 'sea'), f.wave(l.waveMax)),
    rain: over(L('pluie', 'rain'), f.rain(l.rainMax)),
    windMin: L(`vent sous ${f.speed(l.windMin)}`, `wind below ${f.speed(l.windMin)}`),
    night: L('nuit', 'dark'),
    missing: L('données manquantes', 'data missing')
  };
  const count = (x: Factor) => hours.filter((v) => v.blockers.includes(x)).length;
  const dangers = (['windMax', 'gust', 'wave'] as const).filter(count).sort((a, b) => count(b) - count(a));
  if (dangers.length) return dangers.map((x) => words[x]).join(', ');
  const rest = (['night', 'missing', 'rain', 'windMin'] as const).filter(count);
  // The same order as the verdict: an unknown hour weighs more than a dull one
  return words[rest.includes('night') ? 'night' : rest.includes('missing') ? 'missing' : count('rain') > count('windMin') ? 'rain' : 'windMin'];
}
