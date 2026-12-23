/**
 * The clock of the route: every hour of the planner, of the sheet and of the texts shared is told by
 * the clock of the place it starts from. One route is planned at a time, so one zone is held here and
 * every formatter below follows it: no hour can be left in another zone than its neighbour.
 *
 * The zone comes with the wind of the route (`timezone=auto`). Until then the clock is the device's.
 */
import { dayKey } from '../data/day';
import { L, LOCALE } from '../i18n';
import { safeStorage } from '../state/storage';
import type { LatLon } from './geo';

const DAY = 86_400_000;

let start: string | null = null;
/** Zone of the port of arrival. */
let end: string | null = null;

/** Formatters are slow to make and used by the hundred: one of each kind and zone. */
const made = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string, zone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale} ${zone} ${JSON.stringify(options)}`;
  let f = made.get(key);
  if (!f) made.set(key, (f = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone })));
  return f;
}

function known(zone: string | null | undefined): zone is string {
  if (!zone) return false;
  try {
    formatter('en-CA', zone, {});
    return true;
  } catch {
    return false;
  }
}

/** A browser may not know where it is (« Etc/Unknown »): its clock is then UTC. */
const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
const DEVICE = known(own) ? own : 'UTC';

export const routeZone = (): string => start ?? DEVICE;

/** Null for the clock of the device. True when the hours read otherwise than before. */
export function setRouteZone(zone: string | null, arrival: string | null = null): boolean {
  if (zone !== null && !known(zone)) return false;
  const before = `${routeZone()} ${end}`;
  start = zone;
  end = known(arrival) ? arrival : null;
  return `${routeZone()} ${end}` !== before;
}

/** Something told by the clock of another place, the port of arrival for instance. */
export function inRouteZone<T>(zone: string, tell: () => T): T {
  const held = start;
  start = zone;
  try {
    return tell();
  } finally {
    start = held;
  }
}

/* ------------------------------------------------------------------ hours in words */

/** What the texts of the route need of a formatter. */
export type TimeFormat = Pick<Intl.DateTimeFormat, 'format'>;
function told(options: Intl.DateTimeFormatOptions): TimeFormat {
  let zone = '';
  let f: Intl.DateTimeFormat;
  return {
    format(t) {
      if (zone !== routeZone()) f = formatter(LOCALE, (zone = routeZone()), options);
      return f.format(t);
    }
  };
}

const HOUR_MINUTE = { hour: '2-digit', minute: '2-digit' } as const;
/** « 13:05 » */
export const hm = told(HOUR_MINUTE);
/** « jeu. 24, 13:05 » */
export const dayHm = told({ weekday: 'short', day: 'numeric', ...HOUR_MINUTE });
/** « jeu. 13:05 » */
export const weekdayHm = told({ weekday: 'short', ...HOUR_MINUTE });
/** « jeu. » */
export const weekday = told({ weekday: 'short' });
/** « jeu. 24 » */
export const dayOnly = told({ weekday: 'short', day: 'numeric' });
/** « 24 déc. », « 1er avr. » */
const dayAndMonth = told({ day: 'numeric', month: 'short' });
export const dayMonth: TimeFormat = { format: (t) => dayAndMonth.format(t).replace(/^1(?= )/, L('1er', '1')) };
/** « jeudi 24 décembre » */
export const dayLong = told({ weekday: 'long', day: 'numeric', month: 'long' });
/** « jeudi 24 décembre 2026 » */
export const dateLong = told({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
/** « 24 décembre à 13:05 » */
export const stamp = told({ day: 'numeric', month: 'long', ...HOUR_MINUTE });

export const sameDay = (a: number, b: number): boolean => dayKey(a / 1000, routeZone()) === dayKey(b / 1000, routeZone());

/* ------------------------------------------------------------------ date and time fields */

/** What the clock of a zone shows, read as if it were UTC. */
function wall(ms: number, zone: string): number {
  const f = formatter('en-US', zone, { hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
}
const minute = (ms: number) => Math.floor(ms / 60_000) * 60_000;
const offset = (ms: number, zone: string) => wall(ms, zone) - minute(ms);

/** The value of a `datetime-local` field. */
export const inputValue = (ms: number): string => new Date(wall(ms, routeZone())).toISOString().slice(0, 16);

/** The time such a value stands for; NaN when it is none. An hour met twice is the first, a missing one the hour after. */
export function readInput(value: string): number {
  const want = /T\d\d:\d\d/.test(value) ? Date.parse(`${value}Z`) : NaN;
  if (Number.isNaN(want)) return NaN;
  const zone = routeZone();
  const [first, second] = [want - DAY, want + DAY].map((t) => want - offset(t, zone));
  return wall(first, zone) !== minute(want) && wall(second, zone) === minute(want) ? second : first;
}

/* ------------------------------------------------------------------ what is said of the zone */

/** « UTC+5:30 » */
export function utcOffset(ms: number, zone = routeZone()): string {
  const min = offset(ms, zone) / 60_000;
  const rest = Math.abs(min) % 60;
  return `UTC${min < 0 ? '−' : '+'}${Math.floor(Math.abs(min) / 60)}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

export const differsFromDevice = (ms: number): boolean => offset(ms, routeZone()) !== offset(ms, DEVICE);

const nameOf = (ms: number, timeZoneName: 'shortOffset' | 'longGeneric') => formatter(LOCALE, routeZone(), { timeZoneName }).formatToParts(ms).find((p) => p.type === 'timeZoneName')!.value;
/** « UTC+1 », « GMT+1 » in English. */
export const offsetName = (ms: number): string => nameOf(ms, 'shortOffset');

/** « heure d’Europe centrale »; null for a zone that only has a number. */
function zoneName(ms: number): string | null {
  const name = nameOf(ms, 'longGeneric');
  return /^(UTC|GMT)/.test(name) ? null : name;
}

/** « heure d’Europe centrale (UTC+1) »; null while the device shows the same hour. */
export function zoneShort(ms: number): string | null {
  if (!differsFromDevice(ms)) return null;
  const name = zoneName(ms);
  return name ? `${name} (${offsetName(ms)})` : offsetName(ms);
}

/** For the head of the planner; null while the device shows the same hour. */
export function zoneSentence(ms: number): string | null {
  if (!differsFromDevice(ms)) return null;
  const min = (offset(ms, routeZone()) - offset(ms, DEVICE)) / 60_000;
  const hours = Math.floor(Math.abs(min) / 60);
  const rest = Math.abs(min) % 60;
  const gap = !hours ? `${rest}\u00a0min` : `${hours}\u00a0h${rest ? `\u00a0${rest}` : ''}`;
  const name = zoneName(ms) ?? offsetName(ms);
  return L(
    `Heures de la route : ${name}, ${gap} de ${min > 0 ? 'plus' : 'moins'} que sur cet appareil. La frise de la carte garde l’heure de l’appareil.`,
    `Times of the route: ${name}, ${gap} ${min > 0 ? 'ahead of' : 'behind'} this device. The timeline of the map keeps the time of the device.`
  );
}

/** « 12:00 heure locale », when the port of arrival has another hour than the route. */
export function arrivalLocal(ms: number): string | null {
  const zone = end;
  if (!zone || offset(ms, zone) === offset(ms, routeZone())) return null;
  const other = inRouteZone(zone, () => inputValue(ms).slice(0, 10)) !== inputValue(ms).slice(0, 10);
  const text = inRouteZone(zone, () => (other ? dayHm : hm).format(ms));
  return L(`${text} heure locale`, `${text} local time`);
}

/* ------------------------------------------------------------------ zones already met */

const KEY = 'kornog.route.zones.v1';
const KEPT = 40;
type Kept = [place: string, zone: string][];
/** About a kilometre: enough for a border, and not where the boat is moored. */
const placeKey = (p: LatLon) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;

function kept(): Kept {
  try {
    const raw: unknown = JSON.parse(safeStorage()?.getItem(KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is Kept[number] => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string') : [];
  } catch {
    return [];
  }
}

export const recallZone = (p: LatLon): string | null => kept().find(([place]) => place === placeKey(p))?.[1] ?? null;

export function rememberZone(p: LatLon, zone: string): void {
  const place = placeKey(p);
  try {
    safeStorage()?.setItem(KEY, JSON.stringify([[place, zone], ...kept().filter(([x]) => x !== place)].slice(0, KEPT)));
  } catch {
    // private mode or full storage: asked again with the next forecast
  }
}
