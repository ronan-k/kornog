/**
 * ETA along a fixed polyline by stepping through time: at each step the wind at the boat's position
 * and time gives the angle to the wind on the heading steered, the polar gives the speed made good
 * along the leg (tacking or gybing where it is inside the no-go zone), and the boat advances at
 * that speed plus the current along the leg. The cross set is steered out, which changes the angle to
 * the wind: see holdLine.
 */
import { L } from '../../i18n';
import { pointOfSail, type PointOfSail } from '../../panels/sailing';
import { bearing, destination, haversine, KM_PER_NM, type LatLon } from '../geo';
import { adjustPolar, DEFAULT_SAIL, type LegSpeed, type Polar, type SailSettings } from '../polars';
import { dayHm } from '../route-time';
import type { CurrentFn } from './current';
import { holdLine } from './hold-line';
import type { WindFn } from './wind';

const HOUR = 3_600_000;
/** While beating or running, one tack or gybe per hour of zig-zag (at least one per leg that zig-zags). */
export const BOARD_HOURS = 1;

export interface TimeStepInput {
  points: LatLon[];
  departureMs: number;
  polar: Polar;
  /** 0.6 to 1.1. */
  efficiency: number;
  wind: WindFn;
  /** Surface current; absent or null at a place = slack water. */
  current?: CurrentFn;
  /** Pro settings (rendements, ris, moteur, virements); `efficiency` above stays the global factor. */
  settings?: Partial<SailSettings>;
  /** Writes a wind in the user's unit, for the messages (default: knots). */
  windText?: (kn: number) => string;
  /** Time step, ms (default 10 min). */
  stepMs?: number;
  /** Give up this long after departure (default 14 days). */
  maxMs?: number;
}

export interface TimeStepLeg {
  index: number;
  distKm: number;
  /** Heading at the start of the leg, degrees true. */
  headingDeg: number;
  startMs: number;
  endMs: number;
  durationH: number;
  /** Time-weighted means over the leg. */
  twsKn: number;
  /** The strongest wind met on the leg, and where and when. */
  maxTws: { kn: number; distKm: number; tMs: number };
  twa: number;
  pointOfSail: PointOfSail;
  /** Polar boat speed (efficiency applied), knots. */
  boatKn: number;
  /** Speed made good along the leg through the water, knots. */
  alongKn: number;
  /** Speed made good along the leg over the ground (with the current), knots. */
  sogKn: number;
  /** Dominant way of sailing the leg: direct, tacking (no-go zone) or gybing. */
  mode: LegSpeed['mode'];
  /** Tack the leg starts on: the wind comes from that side of the boat. */
  side: 'babord' | 'tribord';
  /** True when the engine drove part of the leg. */
  motor: boolean;
  /** Hours under engine. */
  motorH: number;
  /** Hours sailed tacking up the leg (inside the no-go zone). */
  tackH: number;
  /** Tacks and gybes counted in this leg, including the one at its start. */
  maneuvers: { tacks: number; gybes: number };
  /** Time lost to those manoeuvres, seconds (included in the duration). */
  lostS: number;
}

export interface TrackPoint {
  distKm: number;
  tMs: number;
}

export type TimeStepError = {
  /** `current`: the stream stops the boat, whatever the wind. */
  kind: 'no-wind' | 'calm' | 'current' | 'horizon';
  message: string;
  atMs: number;
  /** Distance sailed when it stopped, km. */
  distKm: number;
};

export type TimeStepResult =
  | { ok: true; etaMs: number; totalKm: number; legs: TimeStepLeg[]; track: TrackPoint[]; /** Strongest current met on the way, knots (0 without current). */ maxCurrentKn: number }
  | { ok: false; error: TimeStepError; legs: TimeStepLeg[]; track: TrackPoint[] };


export function timeStepRoute(input: TimeStepInput): TimeStepResult {
  const { points, departureMs, efficiency, wind } = input;
  const windText = input.windText ?? ((kn: number) => L(`${kn.toFixed(1)} nd`, `${kn.toFixed(1)} kn`));
  const sail: SailSettings = { ...DEFAULT_SAIL, ...input.settings, efficiency };
  const polar = adjustPolar(input.polar, sail.minTwa);
  let prevSide: 'babord' | 'tribord' | null = null;
  const dt = input.stepMs ?? 10 * 60_000;
  const horizon = departureMs + (input.maxMs ?? 14 * 24 * HOUR);
  const legs: TimeStepLeg[] = [];
  const track: TrackPoint[] = [{ distKm: 0, tMs: departureMs }];
  let t = departureMs;
  let travelled = 0;
  let cur = points[0];
  let maxCurrentKn = 0;

  const fail = (kind: TimeStepError['kind'], message: string): TimeStepResult => ({ ok: false, error: { kind, message, atMs: t, distKm: travelled }, legs, track });

  for (let i = 0; i < points.length - 1; i++) {
    const end = points[i + 1];
    const legKm = haversine(points[i], end);
    const acc = { w: 0, tws: 0, twa: 0, boat: 0, along: 0, sog: 0, direct: 0, tack: 0, gybe: 0, motor: 0 };
    const legStart = t;
    const maxTws = { kn: 0, distKm: travelled, tMs: t };
    const met = (kn: number) => {
      if (kn > maxTws.kn) Object.assign(maxTws, { kn, distKm: travelled, tMs: t });
    };
    const headingDeg = bearing(points[i], end);
    let side: 'babord' | 'tribord' = 'tribord';
    let first = true;
    /** The wind may cross the bow or the stern on the way: the next leg is entered from there. */
    let lastSide: 'babord' | 'tribord' = side;
    let lostS = 0;
    const maneuvers = { tacks: 0, gybes: 0 };
    while (haversine(cur, end) > 1e-6) {
      if (t >= horizon) return fail('horizon', L(`Le trajet dépasse ${Math.round((horizon - departureMs) / (24 * HOUR))} jours : arrêt du calcul.`, `The passage takes more than ${Math.round((horizon - departureMs) / (24 * HOUR))} days: calculation stopped.`));
      const w = wind(cur, t, travelled);
      if (!w) return fail('no-wind', L(`Pas de données de vent le ${dayHm.format(t)} après ${(travelled / KM_PER_NM).toFixed(1)} NM : calcul arrêté, aucune vitesse n’est supposée.`, `No wind data on ${dayHm.format(t)} after ${(travelled / KM_PER_NM).toFixed(1)} NM: calculation stopped, no speed is assumed.`));
      met(w.twsKn);
      const heading = bearing(cur, end);
      const stream = input.current?.(cur, t) ?? null;
      maxCurrentKn = Math.max(maxCurrentKn, stream?.kn ?? 0);
      const { heading: steered, twa, ls, sogKn: sog } = holdLine(polar, sail, heading, w, stream);
      const now = (((w.twd - steered) % 360) + 540) % 360 - 180 >= 0 ? 'tribord' : 'babord';
      lastSide = now;
      if (first) {
        first = false;
        side = now;
        // Changing tack at a waypoint costs time: a tack close to the wind, a gybe away from it
        if (prevSide && side !== prevSide && !ls.motor) {
          const gybe = twa >= 90;
          lostS += gybe ? sail.gybeLossS : sail.tackLossS;
          maneuvers[gybe ? 'gybes' : 'tacks']++;
          t += (gybe ? sail.gybeLossS : sail.tackLossS) * 1000;
          track.push({ distKm: travelled, tMs: t });
        }
      }
      if (ls.alongKn < sail.minAlongKn) return fail('calm', L(`Vent trop faible (${windText(w.twsKn)}) le ${dayHm.format(t)} après ${(travelled / KM_PER_NM).toFixed(1)} NM : le voilier n’avance plus, calcul arrêté.`, `Too little wind (${windText(w.twsKn)}) on ${dayHm.format(t)} after ${(travelled / KM_PER_NM).toFixed(1)} NM: the boat makes no more way, calculation stopped.`));
      if (sog < sail.minAlongKn) return fail('current', L(`Le courant empêche le voilier d’avancer sur le fond le ${dayHm.format(t)} après ${(travelled / KM_PER_NM).toFixed(1)} NM : le voilier n’avance plus sur le fond, calcul arrêté.`, `The current keeps the boat from making way over the ground on ${dayHm.format(t)} after ${(travelled / KM_PER_NM).toFixed(1)} NM: the boat no longer moves over the ground, calculation stopped.`));
      const kmh = sog * KM_PER_NM;
      const remain = haversine(cur, end);
      const stepKm = (kmh * dt) / HOUR;
      const used = stepKm >= remain ? (remain / kmh) * HOUR : dt;
      const hours = used / HOUR;
      acc.w += hours;
      acc.tws += w.twsKn * hours;
      acc.twa += twa * hours;
      acc.boat += ls.boatKn * hours;
      acc.along += ls.alongKn * hours;
      acc.sog += sog * hours;
      acc[ls.mode] += hours;
      if (ls.motor) acc.motor += hours;
      if (stepKm >= remain) {
        travelled += remain;
        cur = end;
      } else {
        travelled += stepKm;
        cur = destination(cur, heading, stepKm);
      }
      t += used;
      track.push({ distKm: travelled, tMs: t });
    }
    cur = end;
    met(wind(cur, t, travelled)?.twsKn ?? 0);
    // Zig-zag inside the leg: one tack or gybe per hour of it, at least one
    for (const kind of ['tack', 'gybe'] as const) {
      if (acc[kind] <= 0) continue;
      const n = Math.max(1, Math.round(acc[kind] / BOARD_HOURS));
      const each = kind === 'tack' ? sail.tackLossS : sail.gybeLossS;
      maneuvers[kind === 'tack' ? 'tacks' : 'gybes'] += n;
      lostS += n * each;
      t += n * each * 1000;
    }
    if (acc.tack > 0 || acc.gybe > 0) track.push({ distKm: travelled, tMs: t });
    prevSide = lastSide;
    const w = acc.w || 1e-9;
    const twa = acc.twa / w;
    legs.push({
      index: i,
      distKm: legKm,
      headingDeg,
      startMs: legStart,
      endMs: t,
      durationH: (t - legStart) / HOUR,
      twsKn: acc.tws / w,
      maxTws,
      twa,
      pointOfSail: pointOfSail(twa),
      boatKn: acc.boat / w,
      alongKn: acc.along / w,
      sogKn: acc.sog / w,
      mode: acc.tack >= acc.gybe && acc.tack > acc.direct ? 'tack' : acc.gybe > acc.direct ? 'gybe' : 'direct',
      side,
      motor: acc.motor > 0,
      motorH: acc.motor,
      tackH: acc.tack,
      maneuvers,
      lostS
    });
  }
  return { ok: true, etaMs: t, totalKm: travelled, legs, track, maxCurrentKn };
}

/** Time at which the boat passes `distKm` along the route, interpolated on the recorded track. */
export function timeAtDistance(track: TrackPoint[], distKm: number): number {
  if (distKm <= track[0].distKm) return track[0].tMs;
  for (let i = 1; i < track.length; i++) {
    if (distKm <= track[i].distKm) {
      const a = track[i - 1];
      const b = track[i];
      const span = b.distKm - a.distKm;
      return span > 0 ? a.tMs + ((b.tMs - a.tMs) * (distKm - a.distKm)) / span : b.tMs;
    }
  }
  return track[track.length - 1].tMs;
}
