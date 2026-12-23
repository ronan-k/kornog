/** What the page taken aboard and the text left ashore say, in words: no screen here. */
import { enclosedWater, nearestPort, portExtremes } from '../data/tides';
import type { TideExtreme } from '../data/turning-points';
import { L } from '../i18n';
import type { ArrivalDoubt } from './arrival';
import type { Waters } from './french-waters';
import { bearing, KM_PER_NM, rad, type LatLon } from './geo';
import { arrivalLocal, dayLong, hm, routeZone, utcOffset } from './route-time';
import type { PlanLeg } from './routing/plan';

const HOUR = 3_600_000;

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

/** The tide before the hour and the two that follow; null without a port tide there. */
export function boardTides(p: LatLon, tMs: number): BoardTides | null {
  const near = enclosedWater(p.lat, p.lon) ? null : nearestPort(p.lat, p.lon);
  if (!near) return null;
  const t = tMs / 1000;
  const all = portExtremes(near.port, t - 9 * 3600, t + 21 * 3600);
  const next = all.findIndex((e) => e.t > t);
  return { port: near.port.name, minutes: near.port.minutes, list: all.slice(Math.max(0, next - 1), Math.max(0, next - 1) + 3) };
}

export const JOINED_NOTE = L('Petits virages le long de la côte réunis, à 90 m au plus du tracé ; tracé complet sur la carte et dans le GPX.', 'Small turns along the coast are joined, within 90 m of the track; full track on the map and in the GPX.');
/** How far from the path followed a straight line on the sheet may pass: a third of the usual distance to the coast. */
export const JOIN_NM = 0.05;

/** Distance from a point to the segment a-b, km; flat, for legs of a few miles. */
function offLine(p: LatLon, a: LatLon, b: LatLon): number {
  const k = 111.2;
  const kx = k * Math.cos(rad(a.lat));
  const [bx, by] = [(b.lon - a.lon) * kx, (b.lat - a.lat) * k];
  const [px, py] = [(p.lon - a.lon) * kx, (p.lat - a.lat) * k];
  const t = Math.max(0, Math.min(1, (px * bx + py * by) / (bx * bx + by * by || 1)));
  return Math.hypot(px - t * bx, py - t * by);
}

/**
 * The legs worth a line on paper. Going round a coast adds turns every few hundred metres (« 1a »,
 * « 1b »): those the straight line passes close to are joined. The sailor's own points always stay.
 */
export function boardLegs(legs: readonly PlanLeg[]): PlanLeg[] {
  const out: PlanLeg[] = [];
  for (let i = 0; i < legs.length; ) {
    let last = i;
    for (let j = i + 1; j < legs.length && /[a-z]/.test(legs[j - 1].toName ?? ''); j++)
      if (legs.slice(i, j).every((l) => offLine(l.to, legs[i].from, legs[j].to) <= JOIN_NM * KM_PER_NM)) last = j;
    out.push(last === i ? legs[i] : joined(legs.slice(i, last + 1)));
    i = last + 1;
  }
  return out;
}

function joined(group: PlanLeg[]): PlanLeg {
  const sum = (f: (l: PlanLeg) => number) => group.reduce((a, l) => a + f(l), 0);
  const [first, last] = [group[0], group[group.length - 1]];
  const longest = group.reduce((a, l) => (l.durationH > a.durationH ? l : a));
  const gusts = group.flatMap((l) => l.gustKn ?? []);
  const durationH = sum((l) => l.durationH);
  return {
    ...longest,
    index: last.index,
    toName: last.toName,
    from: first.from,
    to: last.to,
    distKm: sum((l) => l.distKm),
    cumKm: last.cumKm,
    startMs: first.startMs,
    endMs: last.endMs,
    durationH,
    headingDeg: bearing(first.from, last.to),
    twsKn: durationH > 0 ? sum((l) => l.twsKn * l.durationH) / durationH : longest.twsKn,
    maxTwsKn: Math.max(...group.map((l) => l.maxTwsKn)),
    gustKn: gusts.length ? Math.max(...gusts) : null,
    motor: group.some((l) => l.motor),
    motorH: sum((l) => l.motorH),
    maneuvers: { tacks: sum((l) => l.maneuvers.tacks), gybes: sum((l) => l.maneuvers.gybes) },
    lostS: sum((l) => l.lostS)
  };
}

/** « UTC+2 », or null when the reader ashore reads the same clock without asking. */
export function zoneNote(ms: number, w: Waters, zone = routeZone()): string | null {
  const name = utcOffset(ms, zone);
  return w === 'all' && name === utcOffset(ms, 'Europe/Paris') ? null : name;
}

/** One passage of the outing. */
export interface ShoreLeg {
  departureMs: number;
  etaMs: number;
  doubt: ArrivalDoubt | null;
  url: string | null;
}

export interface ShoreInput {
  who: string;
  /** Its name, as typed; may be empty. */
  boat: string;
  /** Its model; null while the sailor has not chosen one. */
  model: string | null;
  from: string;
  to: string;
  stops: number;
  departureMs: number;
  etaMs: number;
  /** Set when a contrary stream takes the hour of arrival away: it is then not written. */
  doubt?: ArrivalDoubt | null;
  /** The way out, when this passage is the way back prepared from it. */
  outward?: ShoreLeg | null;
  alarmMs: number;
  waters: Waters;
  /** Link to the route; null when it cannot be given. */
  url: string | null;
  zone: string | null;
}

const line = (s: string) => s.replace(/\s+/g, ' ').trim();

/** `local`: the hour of the port of arrival, when it has another one. */
const hours = ({ departureMs, etaMs, doubt }: Pick<ShoreInput, 'departureMs' | 'etaMs' | 'doubt'>, local: string | null = null): string[] => [
  L(`Départ : ${dayLong.format(departureMs)} à ${hm.format(departureMs)}`, `Departure: ${dayLong.format(departureMs)} at ${hm.format(departureMs)}`),
  doubt
    ? L(`Arrivée : ${doubt.blocked ? 'pas d’heure' : 'heure non fiable'}, courant contraire ${doubt.where}`, `Arrival: ${doubt.blocked ? 'no time' : 'time not reliable'}, foul stream ${doubt.where}`)
    : L(`Arrivée prévue : ${dayLong.format(etaMs)} vers ${hm.format(etaMs)}${local ? ` (${local})` : ''}`, `Expected arrival: ${dayLong.format(etaMs)} around ${hm.format(etaMs)}${local ? ` (${local})` : ''}`)
];

/** The text the sailor sends: one fact per line, readable in any messaging app. */
export function shoreText(i: ShoreInput): string {
  const who = line(i.who);
  const boat = [line(i.boat), i.model].filter(Boolean);
  const { outward } = i;
  const [from, to] = [line(i.from), line(i.to)];
  const stops = i.stops ? L(` (${i.stops} étape${i.stops > 1 ? 's' : ''})`, ` (${i.stops} stop${i.stops > 1 ? 's' : ''})`) : '';
  const alarm = L(`Si pas de nouvelles ${dayLong.format(i.alarmMs)} à ${hm.format(i.alarmMs)}`, `If you have no news by ${hm.format(i.alarmMs)} on ${dayLong.format(i.alarmMs)}`);
  const call = {
    all: L('appelle le CROSS au 196.', 'call the French coastguard (CROSS) on 196.'),
    part: L('appelle le CROSS au 196 (eaux françaises) ou les secours en mer du pays.', 'call the CROSS on 196 (French waters) or the sea rescue service of the country.'),
    none: L('préviens les secours en mer du pays (en mer : VHF 16).', 'alert the sea rescue service of the country (at sea: VHF 16).')
  }[i.waters];
  return [
    outward ? L('Sortie en mer, aller et retour', 'Passage at sea, there and back') : L('Sortie en mer', 'Passage at sea'),
    who && L(`À bord : ${who}`, `On board: ${who}`),
    boat.length && L(`Bateau : ${boat.length > 1 ? `${boat[0]} (${boat[1]})` : boat[0]}`, `Boat: ${boat.length > 1 ? `${boat[0]} (${boat[1]})` : boat[0]}`),
    ...(outward ? [L(`Aller : ${to} → ${from}${stops}`, `Way out: ${to} → ${from}${stops}`), ...hours(outward)] : []),
    outward ? L(`Retour : ${from} → ${to}${stops}`, `Way back: ${from} → ${to}${stops}`) : L(`Trajet : ${from} → ${to}${stops}`, `Route: ${from} → ${to}${stops}`),
    ...hours(i, arrivalLocal(i.etaMs)),
    i.zone && L(`Heures données en ${i.zone}`, `Times are in ${i.zone}`),
    `${alarm}, ${call}`,
    !outward && L('Ce message ne couvre que ce trajet : un retour éventuel n’est pas compris.', 'This message covers this passage only: a way back, if any, is not included.'),
    outward?.url && L(`La route aller : ${outward.url}`, `The route out: ${outward.url}`),
    i.url && (outward ? L(`La route retour : ${i.url}`, `The route back: ${i.url}`) : L(`La route : ${i.url}`, `The route: ${i.url}`))
  ]
    .filter(Boolean)
    .join('\n');
}
