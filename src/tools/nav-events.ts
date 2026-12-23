/**
 * What comes next for the boat: the forecast wind or gusts crossing the limits, the stream turning in
 * the narrows ahead, the sunset, the next waypoint. One line, the nearest that matters; the rest in a
 * list. Every sentence says what a forecast says, and which. « Nothing » is only said of hours the
 * forecast covers; a missing or old one is told as such.
 */
import { L, LOCALE } from '../i18n';
import { NARROWS, type Narrows } from '../data/stream-atlas';
import { narrowsNear, streamAt, weakestStreams } from '../data/streams';
import { formatValue, type UnitPrefs } from '../data/units';
import { sunEvents } from '../panels/day-summary';
import { densify, haversine, type LatLon } from './geo';
import { ageText } from './fix-words';
import { angleDiff } from './nav-math';

const HOUR = 3600;
/** The line looks this far; the list further. */
export const LINE_H = 3;
export const LIST_H = 12;
/** A run older than this is told as old: the models here have two to eight a day. */
const OLD_RUN_MS = 18 * HOUR * 1000;
/** Same for a forecast kept on the device, or whose run is not known, from when it was received. */
const OLD_FETCH_MS = 6 * HOUR * 1000;
/** A position older than this is no longer where the boat is. */
export const LOST_PLACE_MS = 30 * 60_000;
const SILENT_MS = 60_000;
/** The stream turns when it sets this differently an hour before and after its weakest. */
const TURN_DEG = 90;
const NARROWS_STEP_KM = 1;
/** A route goes through a narrows this near its middle, in share of its reach, as in the route calculation. */
const THROUGH_SHARE = 0.6;

export type EventKind = 'gust' | 'wind' | 'stream' | 'sunset' | 'waypoint';

export interface SeaEvent {
  kind: EventKind;
  atMs: number;
  text: string;
  source: string;
}

export interface ForecastModel {
  label: string;
  /** Run start, UNIX seconds. */
  run: number | null;
}

export type SeaForecast =
  | { status: 'loading' | 'missing' }
  | {
      status: 'ready';
      /** UNIX seconds, hourly; wind and gusts in m/s. */
      time: number[];
      wind: (number | null)[];
      gust: (number | null)[];
      fetchedAt: number;
      stale: boolean;
      modelAt: (tSec: number) => ForecastModel | null;
    };

export interface OutlookInput {
  now: number;
  /** Where the GPS puts the boat, null when it never did. */
  place: LatLon | null;
  placeAgeMs: number;
  tz: string;
  /** What remains of the route, or points ahead on the course; empty when neither is known. */
  ahead: LatLon[];
  /** `ahead` is a route: only the narrows it crosses count. */
  onRoute: boolean;
  /** `source`: where its hour comes from. */
  waypoint: { number: number; total: number; name?: string; etaMs: number; source: string } | null;
  forecast: SeaForecast;
  /** m/s */
  limits: { windMax: number; gustMax: number; chosen: boolean };
  units: UnitPrefs;
  /** The wind of now is above the limits and an alert says so just above: not told twice. */
  windSaid?: boolean;
}

export interface Outlook {
  line: string;
  detail: string;
  /** « unknown »: something could not be looked at, or is old. */
  tone: 'plain' | 'watch' | 'unknown';
  /** Worth the little room of a reduced panel: wind or stream to come, or something not known. */
  glance: boolean;
  events: SeaEvent[];
  notes: string[];
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** A figure never leaves its unit at the end of a line. */
const tied = (s: string) => s.replace(/ /g, '\u00a0');
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** « 13:00 », « 01:00 demain », by the clock of the place. */
export function clockText(ms: number, now: number, tz: string): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz });
  const time = new Intl.DateTimeFormat(LOCALE, { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(ms);
  const days = Math.round((Date.parse(day.format(ms)) - Date.parse(day.format(now))) / 86_400_000);
  if (days === 0) return time;
  if (days === 1) return L(`${time} demain`, `${time} tomorrow`);
  if (days === -1) return L(`${time} hier`, `${time} yesterday`);
  return `${time} ${new Intl.DateTimeFormat(LOCALE, { timeZone: tz, weekday: 'short', day: 'numeric' }).format(ms)}`;
}

/** « AROME de 06 h UTC », « AROME du 22/12, 18 h UTC », « la prévision reçue à 11:10 ». */
export function modelRun(m: ForecastModel | null, fetchedAt: number, now: number, tz: string): string {
  const received = clockText(fetchedAt, now, tz);
  if (!m) return L(`la prévision reçue à ${received}`, `the forecast received at ${received}`);
  if (m.run === null) return L(`${m.label}, reçu à ${received}`, `${m.label}, received at ${received}`);
  const d = new Date(m.run * 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  const hour = L(`${two(d.getUTCHours())}\u00a0h\u00a0UTC`, `${two(d.getUTCHours())}:00\u00a0UTC`);
  if (d.toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10)) return L(`${m.label} de ${hour}`, `the ${hour} ${m.label}`);
  const date = `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}`;
  return L(`${m.label} du ${date}, ${hour}`, `${m.label} of ${date}, ${hour}`);
}

/** The narrows the boat is in, else the first on the points ahead; on a route, only one it goes through. */
export function narrowsAhead(boat: LatLon, ahead: LatLon[], onRoute = false): Narrows | null {
  const path = [boat, ...ahead];
  for (let i = 0; i < path.length; i++) {
    const leg = i === 0 ? [boat] : densify([path[i - 1], path[i]], Math.min(500, Math.max(1, Math.ceil(haversine(path[i - 1], path[i]) / NARROWS_STEP_KM))));
    for (const p of leg) {
      const n = onRoute ? NARROWS.find((c) => haversine(p, c) <= c.reachKm * THROUGH_SHARE) : narrowsNear(p.lat, p.lon);
      if (n) return n;
    }
  }
  return null;
}

/** Indexes from the hour under way to the last that begins before the horizon. */
const hoursAhead = (time: number[], nowSec: number, h: number): number[] => time.flatMap((t, i) => (t > nowSec - HOUR && t <= nowSec + h * HOUR ? [i] : []));

const isNum = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

export function outlook(o: OutlookInput): Outlook {
  const { now, tz, place, forecast: f } = o;
  const nowSec = now / 1000;
  if (!place || o.placeAgeMs > LOST_PLACE_MS) {
    const why = place ? L(`GPS muet depuis ${ageText(o.placeAgeMs)}`, `GPS silent for ${ageText(o.placeAgeMs)}`) : L('pas encore de position GPS', 'no GPS position yet');
    return { line: L(`Événements à venir inconnus : ${why}`, `Coming events unknown: ${why}`), detail: '', tone: 'unknown', glance: false, events: [], notes: [] };
  }
  const events: SeaEvent[] = [];
  const notes: string[] = [];
  const at = (ms: number) => clockText(ms, now, tz);

  /* ---- wind and gusts */
  let selon = '';
  let gap = '';
  let old = false;
  if (f.status === 'ready') {
    const source = (m: ForecastModel | null) => L(`selon ${modelRun(m, f.fetchedAt, now, tz)}`, `according to ${modelRun(m, f.fetchedAt, now, tz)}`);
    const near = hoursAhead(f.time, nowSec, LINE_H);
    const first = near.length ? f.modelAt(f.time[near[0]]) : null;
    selon = source(first);
    const received = now - f.fetchedAt > OLD_FETCH_MS;
    old = first && first.run !== null ? now - first.run * 1000 > OLD_RUN_MS || (f.stale && received) : received;
    if (near.length < LINE_H || !near.every((i) => isNum(f.wind[i]) && isNum(f.gust[i]))) gap = L('Prévision du vent incomplète pour les 3 prochaines heures', 'The wind forecast has gaps in the next 3 hours');
    const crossing = (kind: 'gust' | 'wind', series: (number | null)[], limit: number) => {
      const i = hoursAhead(f.time, nowSec, LIST_H).find((k) => isNum(series[k]) && series[k]! > limit);
      if (i === undefined) return;
      const v = tied(formatValue(series[i], 'speed', o.units));
      const max = tied(formatValue(limit, 'speed', o.units));
      const atMs = Math.max(now, f.time[i] * 1000);
      const when = atMs === now ? L('en ce moment', 'now') : L(`à ${at(atMs)}`, `at ${at(atMs)}`);
      const bound = o.limits.chosen ? L(`votre limite de ${max}`, `your limit of ${max}`) : L(`la limite par défaut de ${max}`, `the default limit of ${max}`);
      const text = kind === 'gust' ? L(`Rafales prévues à ${v} ${when}, au-dessus de ${bound}`, `Gusts forecast at ${v} ${when}, above ${bound}`) : L(`Vent moyen prévu à ${v} ${when}, au-dessus de ${bound}`, `Mean wind forecast at ${v} ${when}, above ${bound}`);
      events.push({ kind, atMs, text, source: source(f.modelAt(f.time[i])) });
    };
    crossing('gust', f.gust, o.limits.gustMax);
    crossing('wind', f.wind, o.limits.windMax);
  } else gap = f.status === 'loading' ? L('Vent à venir : chargement de la prévision…', 'Coming wind: loading the forecast…') : L('Vent à venir inconnu : prévision indisponible', 'Coming wind unknown: no forecast available');

  /* ---- stream in the narrows ahead */
  const n = narrowsAhead(place, o.ahead, o.onRoute);
  if (n && !n.atlas) notes.push(L(`${n.name} : heure de renverse inconnue de Kornog`, `${n.name}: Kornog does not know when the stream turns`));
  else if (n)
    for (const s of weakestStreams(n, nowSec, nowSec + LIST_H * HOUR)) {
      const before = streamAt(n, s.t - HOUR);
      const after = streamAt(n, s.t + HOUR);
      const turns = before && after && Math.abs(angleDiff(before.to, after.to)) > TURN_DEG;
      const when = at(s.t * 1000);
      events.push({ kind: 'stream', atMs: s.t * 1000, text: turns ? L(`${n.name} : renverse prévue vers ${when}`, `${n.name}: stream turning around ${when}`) : L(`${n.name} : courant prévu au plus faible vers ${when}`, `${n.name}: weakest stream around ${when}`), source: L('selon l’atlas de courants du Shom', 'according to the Shom stream atlas') });
    }

  /* ---- sunset, waypoint */
  const set = sunEvents(nowSec, LIST_H, place.lat, place.lon).find((e) => e.kind === 'set');
  if (set) events.push({ kind: 'sunset', atMs: set.t * 1000, text: L(`Coucher du soleil à ${at(set.t * 1000)}`, `Sunset at ${at(set.t * 1000)}`), source: L('calculé pour votre position', 'computed for your position') });
  const w = o.waypoint;
  if (w) events.push({ kind: 'waypoint', atMs: w.etaMs, text: w.name ? L(`${w.name} (point ${w.number} sur ${w.total}) vers ${at(w.etaMs)}`, `${w.name} (waypoint ${w.number} of ${w.total}) around ${at(w.etaMs)}`) : L(`Point ${w.number} sur ${w.total} vers ${at(w.etaMs)}`, `Waypoint ${w.number} of ${w.total} around ${at(w.etaMs)}`), source: w.source });
  events.sort((a, b) => a.atMs - b.atMs);

  /* ---- the line */
  if (o.placeAgeMs > SILENT_MS) notes.push(L(`calculé depuis la position d’il y a ${ageText(o.placeAgeMs)}`, `computed from the position of ${ageText(o.placeAgeMs)} ago`));
  const soon = events.filter((e) => e.atMs <= now + LINE_H * HOUR * 1000);
  // The next waypoint is on the navigation screen already: it takes the line when nothing else does
  const isWind = (e: SeaEvent) => e.kind === 'gust' || e.kind === 'wind';
  const told = (e: SeaEvent) => !!o.windSaid && isWind(e) && e.atMs <= now + HOUR * 1000;
  const news = soon.filter((e) => !told(e));
  const main = news.find((e) => e.kind !== 'waypoint') ?? news[0];
  const aged = old ? L(', prévision ancienne', ', old forecast') : '';
  const nothing = gap || L(`rien dans les ${LINE_H} prochaines heures, ${selon}${aged}`, `nothing in the next ${LINE_H} hours, ${selon}${aged}`);
  const unsure = Boolean(gap) || old;
  const glance = (unsure && f.status !== 'loading') || soon.some((e) => isWind(e) || e.kind === 'stream');
  if (!main && soon.length) return { line: L(`Rien d’autre dans les ${LINE_H} prochaines heures`, `Nothing else in the next ${LINE_H} hours`), detail: upper([`${selon}${aged}`, ...notes].join(' · ')), tone: unsure ? 'unknown' : 'plain', glance, events, notes };
  if (!main) return { line: upper(nothing), detail: upper(notes.join(' · ')), tone: unsure ? 'unknown' : 'plain', glance, events, notes };
  const later = news.find(isWind);
  const wind = isWind(main) || (!later && soon.some(told))
    ? gap
    : later
      ? L(`puis ${lower(later.text)}`, `then ${lower(later.text)}`)
      : gap || (main.kind === 'waypoint' ? L(`sinon ${nothing}`, `otherwise ${nothing}`) : L(`vent sous vos limites ${selon}${aged}`, `wind under your limits ${selon}${aged}`));
  return { line: main.text, detail: upper([`${main.source}${isWind(main) ? aged : ''}`, wind, ...notes].filter(Boolean).join(' · ')), tone: unsure ? 'unknown' : isWind(main) ? 'watch' : 'plain', glance, events, notes };
}
