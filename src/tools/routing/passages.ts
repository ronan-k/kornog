/**
 * The known narrows a route goes through (Raz de Sein, Chenal du Four…), when, and what the tidal
 * stream does there at that time. The atlas gives one figure per narrows, the strongest cell: right
 * to say what the boat will meet at worst, wrong as a current over the whole approach. It never
 * enters the time of arrival, but it bounds the delay: when the narrows sailed at the worst against
 * that stream could cost more than the error of the hour itself, the arrival is no longer given.
 */
import { L } from '../../i18n';
import { narrowsNear, streamAt } from '../../data/streams';
import { DEFAULT_UNITS, KN_PER_MS, type UnitPrefs } from '../../data/units';
import { streamSpeed } from '../../panels/tide-view';
import type { Narrows } from '../../data/stream-atlas';
import { bearing, destination, haversine, KM_PER_NM, rad, type LatLon } from '../geo';
import type { TimeFormat } from '../route-time';
import { windText } from '../route-wind';
import { gateCrossings, gateMissed, timingErrorMin } from './gates';
import type { TrackPoint } from './timestep';

const HOUR = 3_600_000;
const STEP_MS = 5 * 60_000;
const TURN_STEP_MS = 10 * 60_000;
/** A stream turns within about six hours and a quarter. */
const TURN_WITHIN_MS = 8 * HOUR;
/** Too much against the boat from this many knots; against or on the beam, from this share of its speed. */
export const STREAM_AGAINST_KN = 2;
export const STREAM_SHARE = 0.5;
/** Wind against stream raises a short, breaking sea: from this wind on this stream, knots. */
export const ROUGH_WIND_KN = 15;
export const ROUGH_STREAM_KN = 2;
/** Share of the reach of a narrows a route must come within: farther out, it passes by. */
const THROUGH_SHARE = 0.6;
/** Slower than this over the ground, the boat is as good as stopped. */
const STOPPED_KN = 0.5;
/** Under this, there is no stream to speak of. */
const SLACK_KN = 0.5;

export interface RouteNode extends LatLon {
  tMs: number;
  /** Distance from the start of the route, km. */
  distKm?: number;
}

export interface PassageCrossing {
  name: string;
  /** Time in the reach of the narrows. */
  fromMs: number;
  toMs: number;
  /** The strongest stream met along or across the course, the contrary one when it is too strong; null where it is not known. */
  stream: { kn: number; way: 'against' | 'with' | 'across' | 'slack'; turnMs: number | null } | null;
  /** Against a stream too strong for the boat. */
  against: boolean;
  /** Strong wind against a strong stream, whichever way the boat goes. */
  windAgainst: boolean;
  /** A stream on the beam too strong for the boat to hold its course easily. */
  across: boolean;
  /** At the right hour of the pass, the strongest cross stream when it exceeds half of the boat's speed: the least bad hour, not a good one. */
  driftKn?: number;
  /** What the contrary stream does to the hour of arrival: late, nobody can say by how much, or no way through. */
  held?: 'late' | 'stopped';
  /** Since when the hours of the plan no longer hold. */
  heldFromMs?: number;
}

/** Wind on the way: speed in knots and where it blows from; null when unknown. */
export type PassageWind = (p: LatLon, tMs: number, distKm: number) => { twsKn: number; twd: number } | null;

/** Where the boat is at each recorded time of its track along `points`. */
export function trackNodes(points: LatLon[], track: TrackPoint[]): RouteNode[] {
  const starts = [0];
  for (let i = 1; i < points.length; i++) starts.push(starts[i - 1] + haversine(points[i - 1], points[i]));
  let i = 0;
  return track.map(({ distKm, tMs }) => {
    while (i < points.length - 2 && distKm >= starts[i + 1]) i++;
    const p = destination(points[i], bearing(points[i], points[i + 1]), Math.min(distKm, starts[i + 1]) - starts[i]);
    return { lat: p.lat, lon: p.lon, tMs, distKm };
  });
}

interface Sample {
  p: LatLon;
  tMs: number;
  distKm: number;
  heading: number;
  boatKn: number;
}

function samples(nodes: RouteNode[]): Sample[] {
  const out: Sample[] = [];
  let km = 0;
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1];
    const b = nodes[i];
    const d = haversine(a, b);
    const ms = b.tMs - a.tMs;
    // A pause on the spot (time lost tacking) has no heading of its own
    if (d < 1e-6) continue;
    const heading = bearing(a, b);
    const n = Math.max(1, Math.ceil(ms / STEP_MS));
    for (let k = 0; k <= n; k++) out.push({ p: destination(a, heading, (d * k) / n), tMs: a.tMs + (ms * k) / n, distKm: (a.distKm ?? km) + (d * k) / n, heading, boatKn: ms > 0 ? d / KM_PER_NM / (ms / HOUR) : 0 });
    km += d;
  }
  return out;
}

/** Component of the stream on a heading, knots: positive with the boat, negative against it. */
function along(n: Narrows, tMs: number, heading: number): { kn: number; to: number; along: number } | null {
  const s = streamAt(n, tMs / 1000);
  if (!s) return null;
  const kn = s.speed * KN_PER_MS;
  return { kn, to: s.to, along: kn * Math.cos(rad(s.to - heading)) };
}

/** When the stream next runs the other way from what it does at that time. */
function turnAfter(n: Narrows, tMs: number): number | null {
  const now = streamAt(n, tMs / 1000);
  if (!now) return null;
  for (let t = tMs + TURN_STEP_MS; t <= tMs + TURN_WITHIN_MS; t += TURN_STEP_MS) {
    const s = streamAt(n, t / 1000);
    if (s && Math.cos(rad(s.to - now.to)) < 0) return t;
  }
  return null;
}

/** The narrows itself sailed at the worst against its stream, hour by hour as the delay grows. */
function heldIn(n: Narrows, inside: Sample[], startMs: number): Pick<PassageCrossing, 'held' | 'heldFromMs'> {
  const core = inside.filter((x) => haversine(x.p, n) <= n.reachKm * THROUGH_SHARE);
  if (core.length < 2) return {};
  let t = core[0].tMs;
  for (let i = 1; i < core.length; i++) {
    const [a, b] = [core[i - 1], core[i]];
    const ms = b.tMs - a.tMs;
    if (ms <= 0) continue;
    const s = along(n, t, b.heading);
    // A fair stream here takes nothing back: how far it reaches is not known either
    const kn = b.boatKn + Math.min(0, s?.along ?? 0);
    if (kn < STOPPED_KN && b.boatKn >= STOPPED_KN) return { held: 'stopped', heldFromMs: core[0].tMs };
    t += (ms * b.boatKn) / Math.max(kn, STOPPED_KN);
  }
  const end = core[core.length - 1].tMs;
  return t - end > timingErrorMin(end - startMs) * 60_000 ? { held: 'late', heldFromMs: core[0].tMs } : {};
}

/**
 * A pass taken at its hour is judged by that hour, not by the share of the boat's speed: the atlas gives
 * one stream for its strongest cell, and laid over the approaches, where the course turns, it is on the
 * beam at every good hour of the Raz de Sein. One danger the hour does not cover remains: a cross stream
 * faster than the boat in the pass itself. Undefined when no hour rules here, or when it is missed.
 */
function sweptAtItsHour(n: Narrows, inside: Sample[], nodes: RouteNode[]): { kn: number; way: 'across'; at: Sample } | null | undefined {
  const [from, to] = [inside[0].tMs, inside[inside.length - 1].tMs];
  const here = gateCrossings(nodes).filter((g) => g.gate.name === n.name && g.atMs >= from && g.atMs <= to);
  if (!here.length || here.some(gateMissed)) return undefined;
  for (const g of here) {
    const at = inside.reduce((a, b) => (Math.abs(b.tMs - g.atMs) < Math.abs(a.tMs - g.atMs) ? b : a));
    const s = along(n, g.atMs, at.heading);
    const kn = s ? Math.sqrt(Math.max(0, s.kn ** 2 - s.along ** 2)) : 0;
    if (kn > SLACK_KN && kn > at.boatKn) return { kn, way: 'across', at };
  }
  return null;
}

function crossing(n: Narrows, inside: Sample[], wind: PassageWind, nodes: RouteNode[]): PassageCrossing {
  const base = { name: n.name, fromMs: inside[0].tMs, toMs: inside[inside.length - 1].tMs };
  let top: { kn: number; way: 'against' | 'with' | 'across'; at: Sample } | null = null;
  /** The strongest contrary stream: told first when it is what makes the passage unwise. */
  let contrary: { kn: number; way: 'against'; at: Sample } | null = null;
  let against = false;
  let windAgainst = false;
  let swept = false;
  let driftKn = 0;
  for (const x of inside) {
    const s = along(n, x.tMs, x.heading);
    if (!s) return { ...base, stream: null, against: false, windAgainst: false, across: false };
    const across = Math.sqrt(Math.max(0, s.kn ** 2 - s.along ** 2));
    const met = across > Math.abs(s.along) ? { kn: across, way: 'across' as const } : { kn: Math.abs(s.along), way: s.along < 0 ? ('against' as const) : ('with' as const) };
    if (!top || met.kn > top.kn) top = { ...met, at: x };
    if (s.along < 0 && (!contrary || -s.along > contrary.kn)) contrary = { kn: -s.along, way: 'against', at: x };
    if (s.along < 0 && (-s.along > STREAM_AGAINST_KN || -s.along > x.boatKn * STREAM_SHARE)) against = true;
    if (across > SLACK_KN && across > x.boatKn * STREAM_SHARE) {
      swept = true;
      driftKn = Math.max(driftKn, across);
    }
    const w = wind(x.p, x.tMs, x.distKm);
    // The wind is named from where it blows, the stream to where it runs: opposed when they agree
    if (w && w.twsKn >= ROUGH_WIND_KN && s.kn >= ROUGH_STREAM_KN && Math.cos(rad(w.twd - s.to)) > 0.5) windAgainst = true;
  }
  const ruled = swept ? sweptAtItsHour(n, inside, nodes) : undefined;
  if (ruled === null) swept = false;
  const t = against ? contrary! : (ruled ?? top!);
  return { ...base, stream: { kn: t.kn, way: t.kn < SLACK_KN ? 'slack' : t.way, turnMs: turnAfter(n, t.at.tMs) }, against, windAgainst, across: swept, ...(ruled === null ? { driftKn } : {}), ...(against ? heldIn(n, inside, nodes[0].tMs) : {}) };
}

/** The narrows met along the way, in order. */
export function crossings(nodes: RouteNode[], wind: PassageWind): PassageCrossing[] {
  const out: PassageCrossing[] = [];
  let current: Narrows | null = null;
  let inside: Sample[] = [];
  const flush = () => {
    const n = current;
    if (n && inside.some((s) => haversine(s.p, n) <= n.reachKm * THROUGH_SHARE)) out.push(crossing(n, inside, wind, nodes));
    inside = [];
  };
  for (const s of samples(nodes)) {
    const n = narrowsNear(s.p.lat, s.p.lon);
    if (n !== current) {
      flush();
      current = n;
    }
    if (n) inside.push(s);
  }
  flush();
  return out;
}

const speed = (kn: number, units: UnitPrefs) => streamSpeed(kn / KN_PER_MS, units).replace(/\s/g, '\u00a0');
const WAY = { against: L('contre', 'foul'), with: L('portant', 'fair'), across: L('de travers', 'cross') } as const;

/** « 3,1 nd contre » */
export function streamWords(s: PassageCrossing['stream'], units: UnitPrefs = DEFAULT_UNITS): string {
  if (!s) return L('courant non connu', 'stream not known');
  return s.way === 'slack' ? L('courant faible', 'weak stream') : `${speed(s.kn, units)} ${WAY[s.way]}`;
}

/** « Raz de Sein de 14:39 à 15:23 : courant 3,1 nd contre, renverse vers 15:30. » */
export function crossingText(c: PassageCrossing, fmt: TimeFormat, units: UnitPrefs = DEFAULT_UNITS): string {
  const when = L(`${c.name} de ${fmt.format(c.fromMs)} à ${fmt.format(c.toMs)}`, `${c.name} from ${fmt.format(c.fromMs)} to ${fmt.format(c.toMs)}`);
  if (!c.stream) return L(`${when} : courant fort possible, non connu de Kornog. Consultez l’atlas du Shom.`, `${when}: strong stream possible, not known to Kornog. See the Shom tidal stream atlas.`);
  const s = c.stream;
  return L(`${when} : ${s.way === 'slack' ? '' : 'courant '}${streamWords(s, units)}${s.turnMs !== null ? `, renverse vers ${fmt.format(s.turnMs)}` : ''}${c.windAgainst ? ', vent contre courant : mer dure' : ''}.`, `${when}: ${streamWords(s, units)}${s.way === 'slack' ? '' : ' stream'}${s.turnMs !== null ? `, turn of the stream around ${fmt.format(s.turnMs)}` : ''}${c.windAgainst ? ', wind against stream: rough sea' : ''}.`);
}

const SOURCE = L('Shom, atlas de courants de marée 2D, Licence Ouverte 2.0', 'Shom, 2D tidal stream atlas, Licence Ouverte 2.0');
export const STREAMS_IGNORED = L(`L’heure d’arrivée ne tient pas compte de ces courants, donnés au plus fort du passage (${SOURCE}).`, `The arrival time does not allow for these streams, given at the strongest point of the passage (${SOURCE}).`);
/** When the arrival itself is not given. */
export const STREAMS_SOURCE = L(`Courants donnés au plus fort du passage (${SOURCE}).`, `Streams given at the strongest point of the passage (${SOURCE}).`);
/** With the optimiser, which sails in the ocean model's current. */
export const STREAMS_UNDERSTATED = L(`L’heure d’arrivée compte le courant du modèle, bien plus faible que ces courants, donnés au plus fort du passage (${SOURCE}).`, `The arrival time counts the model’s current, much weaker than these streams, given at the strongest point of the passage (${SOURCE}).`);
export const streamRule = (units: UnitPrefs): string => L(`Un passage est déconseillé avec plus de ${speed(STREAM_AGAINST_KN, units)} de courant contraire, un courant contraire ou de travers de plus de la moitié de la vitesse du bateau, ou au moins ${windText(ROUGH_WIND_KN, units)} de vent contre au moins ${speed(ROUGH_STREAM_KN, units)} de courant. À la bonne heure d’un passage dont Kornog donne les heures, le courant de travers n’est retenu que s’il dépasse la vitesse du bateau. Ces courants n’entrent pas dans la durée : contraires et forts, ils retirent l’heure d’arrivée. Ils ne sont vérifiés que dans les passages connus (${SOURCE}).`, `A narrow passage is not advised with more than ${speed(STREAM_AGAINST_KN, units)} of foul stream, a foul or cross stream of more than half the boat’s speed, or at least ${windText(ROUGH_WIND_KN, units)} of wind against at least ${speed(ROUGH_STREAM_KN, units)} of stream. At the right hour of a passage whose hours Kornog gives, a cross stream only counts when it is faster than the boat. These streams are not counted in the duration: strong and foul, they take the time of arrival away. They are only checked in the passages Kornog knows (${SOURCE}).`);

/** The narrows on the way whose stream is not known: an answer « within the limits » must name them. */
export const unknownStreams = (passages: readonly Pick<PassageCrossing, 'name' | 'stream'>[] | undefined): string[] => [...new Set((passages ?? []).filter((p) => !p.stream).map((p) => p.name))];
export function streamReserve(passages: Parameters<typeof unknownStreams>[0]): string {
  const names = unknownStreams(passages).join(', ');
  return names && L(`Sous réserve du courant, non connu de Kornog : ${names}.`, `Subject to the tidal stream, which Kornog does not know: ${names}.`);
}
