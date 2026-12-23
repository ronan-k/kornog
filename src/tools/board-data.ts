/** What the page taken aboard and the text left ashore say, in words: no screen here. */
import { enclosedWater, nearestPort, portExtremes } from '../data/tides';
import type { TideExtreme } from '../data/turning-points';
import { L, LOCALE } from '../i18n';
import type { Waters } from './french-waters';
import type { LatLon } from './geo';

const HOUR = 3_600_000;

const dayLong = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });
const hm = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });

/**
 * A forecast is to be renewed six hours after it was fetched. The models behind it (AROME, ARPEGE,
 * ICON, ECMWF, GFS) each start a new run every six hours at least: from then on a newer one always
 * exists. Counted from the fetch, always known, rather than from the run, which cannot be told offline.
 */
export const FORECAST_LIFE_H = 6;

export interface ForecastEnd {
  ms: number;
  /** before: that hour comes before the departure; past: it is already gone. */
  why: 'before' | 'past' | null;
}

export function forecastEnd(fetchedAt: number, departureMs: number, nowMs: number): ForecastEnd {
  const ms = fetchedAt + FORECAST_LIFE_H * HOUR;
  return { ms, why: ms <= nowMs ? 'past' : ms < departureMs ? 'before' : null };
}

/** Whom to call: 196 is the French number, given for French waters only. */
export function rescueLine(w: Waters): string {
  const vhf = 'VHF\u00a016';
  const cross = 'CROSS\u00a0196';
  return w === 'all' ? `${vhf} · ${cross}` : w === 'part' ? `${vhf} · ${L('en eaux françaises, ', 'in French waters, ')}${cross}` : vhf;
}

export interface BoardTides {
  port: string;
  /** Largest error seen on the hours of that port, minutes. */
  minutes: number;
  list: TideExtreme[];
}

/** The tide before the hour and those that follow, about half a day; null without a port tide there. */
export function boardTides(p: LatLon, tMs: number): BoardTides | null {
  const near = enclosedWater(p.lat, p.lon) ? null : nearestPort(p.lat, p.lon);
  if (!near) return null;
  const t = tMs / 1000;
  const all = portExtremes(near.port, t - 9 * 3600, t + 21 * 3600);
  const next = all.findIndex((e) => e.t > t);
  return { port: near.port.name, minutes: near.port.minutes, list: all.slice(Math.max(0, next - 1), Math.max(0, next - 1) + 4) };
}

/** « UTC+2 », or null when the reader ashore reads the same clock without asking. */
export function zoneNote(ms: number, w: Waters, zone = Intl.DateTimeFormat().resolvedOptions().timeZone): string | null {
  const offset = (tz: string) => {
    const part = (type: string) => Number(parts.find((x) => x.type === type)!.value);
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(ms);
    return Math.round((Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute')) - Math.floor(ms / 60_000) * 60_000) / 60_000);
  };
  const min = offset(zone);
  if (w === 'all' && min === offset('Europe/Paris')) return null;
  const rest = Math.abs(min) % 60;
  return `UTC${min < 0 ? '−' : '+'}${Math.floor(Math.abs(min) / 60)}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

export interface ShoreInput {
  who: string;
  /** Its name, as typed; may be empty. */
  boat: string;
  /** Its model, or the profile the times are for. */
  model: string;
  from: string;
  to: string;
  stops: number;
  departureMs: number;
  etaMs: number;
  alarmMs: number;
  waters: Waters;
  /** Link to the route; null when it cannot be given. */
  url: string | null;
  zone: string | null;
}

const line = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The text the sailor sends: one fact per line, readable in any messaging app. */
export function shoreText(i: ShoreInput): string {
  const who = line(i.who);
  const boat = line(i.boat);
  const stops = i.stops ? L(` (${i.stops} étape${i.stops > 1 ? 's' : ''})`, ` (${i.stops} stop${i.stops > 1 ? 's' : ''})`) : '';
  const alarm = L(`Si pas de nouvelles ${dayLong.format(i.alarmMs)} à ${hm.format(i.alarmMs)}`, `If you have no news by ${hm.format(i.alarmMs)} on ${dayLong.format(i.alarmMs)}`);
  const call = {
    all: L('appelle le CROSS au 196.', 'call the French coastguard (CROSS) on 196.'),
    part: L('appelle le CROSS au 196 (eaux françaises) ou les secours en mer du pays.', 'call the CROSS on 196 (French waters) or the sea rescue service of the country.'),
    none: L('préviens les secours en mer du pays (en mer : VHF 16).', 'alert the sea rescue service of the country (at sea: VHF 16).')
  }[i.waters];
  return [
    L('Sortie en mer', 'Passage at sea'),
    who && L(`À bord : ${who}`, `On board: ${who}`),
    L(`Bateau : ${boat ? `${boat} (${i.model})` : i.model}`, `Boat: ${boat ? `${boat} (${i.model})` : i.model}`),
    L(`Trajet : ${line(i.from)} → ${line(i.to)}${stops}`, `Route: ${line(i.from)} → ${line(i.to)}${stops}`),
    L(`Départ : ${dayLong.format(i.departureMs)} à ${hm.format(i.departureMs)}`, `Departure: ${dayLong.format(i.departureMs)} at ${hm.format(i.departureMs)}`),
    L(`Arrivée prévue : ${dayLong.format(i.etaMs)} vers ${hm.format(i.etaMs)}`, `Expected arrival: ${dayLong.format(i.etaMs)} around ${hm.format(i.etaMs)}`),
    i.zone && L(`Heures données en ${i.zone}`, `Times are in ${i.zone}`),
    `${alarm}, ${call}`,
    i.url && L(`La route : ${i.url}`, `The route: ${i.url}`)
  ]
    .filter(Boolean)
    .join('\n');
}
