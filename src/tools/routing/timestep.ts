/**
 * ETA along a fixed polyline by stepping through time: at each step the wind at the boat's position
 * and time gives the angle to the wind on the current leg, the polar gives the speed made good
 * along it (tacking or gybing where the leg is inside the no-go zone), and the boat advances.
 */
import { pointOfSail, trueWindAngle, type PointOfSail } from '../../panels/sailing';
import { bearing, destination, haversine, KM_PER_NM, type LatLon } from '../geo';
import { legSpeed, type LegSpeed, type Polar } from '../polars';
import type { WindFn } from './wind';

const HOUR = 3_600_000;
/** Under this speed made good the boat is considered becalmed. */
const MIN_ALONG_KN = 0.2;

export interface TimeStepInput {
  points: LatLon[];
  departureMs: number;
  polar: Polar;
  /** 0.6 to 1.1. */
  efficiency: number;
  wind: WindFn;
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
  twa: number;
  pointOfSail: PointOfSail;
  /** Polar boat speed (efficiency applied), knots. */
  boatKn: number;
  /** Speed made good along the leg, knots. */
  alongKn: number;
  /** Dominant way of sailing the leg: direct, tacking (no-go zone) or gybing. */
  mode: LegSpeed['mode'];
}

export interface TrackPoint {
  distKm: number;
  tMs: number;
}

export type TimeStepError = {
  kind: 'no-wind' | 'calm' | 'horizon';
  message: string;
  atMs: number;
  /** Distance sailed when it stopped, km. */
  distKm: number;
};

export type TimeStepResult =
  | { ok: true; etaMs: number; totalKm: number; legs: TimeStepLeg[]; track: TrackPoint[] }
  | { ok: false; error: TimeStepError; legs: TimeStepLeg[]; track: TrackPoint[] };

const clock = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function timeStepRoute(input: TimeStepInput): TimeStepResult {
  const { points, departureMs, polar, efficiency, wind } = input;
  const dt = input.stepMs ?? 10 * 60_000;
  const horizon = departureMs + (input.maxMs ?? 14 * 24 * HOUR);
  const legs: TimeStepLeg[] = [];
  const track: TrackPoint[] = [{ distKm: 0, tMs: departureMs }];
  let t = departureMs;
  let travelled = 0;
  let cur = points[0];

  const fail = (kind: TimeStepError['kind'], message: string): TimeStepResult => ({ ok: false, error: { kind, message, atMs: t, distKm: travelled }, legs, track });

  for (let i = 0; i < points.length - 1; i++) {
    const end = points[i + 1];
    const legKm = haversine(points[i], end);
    const acc = { w: 0, tws: 0, twa: 0, boat: 0, along: 0, direct: 0, tack: 0, gybe: 0 };
    const legStart = t;
    const headingDeg = bearing(points[i], end);
    while (haversine(cur, end) > 1e-6) {
      if (t >= horizon) return fail('horizon', `Le trajet dépasse ${Math.round((horizon - departureMs) / (24 * HOUR))} jours : arrêt du calcul.`);
      const w = wind(cur, t, travelled);
      if (!w) return fail('no-wind', `Pas de données de vent le ${clock.format(t)} après ${(travelled / KM_PER_NM).toFixed(1)} NM : calcul arrêté, aucune vitesse n’est supposée.`);
      const heading = bearing(cur, end);
      const twa = trueWindAngle(heading, w.twd);
      const ls = legSpeed(polar, twa, w.twsKn, efficiency);
      if (ls.alongKn < MIN_ALONG_KN) return fail('calm', `Vent trop faible (${w.twsKn.toFixed(1)} nd) le ${clock.format(t)} après ${(travelled / KM_PER_NM).toFixed(1)} NM : le voilier n’avance plus, calcul arrêté.`);
      const kmh = ls.alongKn * KM_PER_NM;
      const remain = haversine(cur, end);
      const stepKm = (kmh * dt) / HOUR;
      const used = stepKm >= remain ? (remain / kmh) * HOUR : dt;
      const hours = used / HOUR;
      acc.w += hours;
      acc.tws += w.twsKn * hours;
      acc.twa += twa * hours;
      acc.boat += ls.boatKn * hours;
      acc.along += ls.alongKn * hours;
      acc[ls.mode] += hours;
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
      twa,
      pointOfSail: pointOfSail(twa),
      boatKn: acc.boat / w,
      alongKn: acc.along / w,
      mode: acc.tack >= acc.gybe && acc.tack > acc.direct ? 'tack' : acc.gybe > acc.direct ? 'gybe' : 'direct'
    });
  }
  return { ok: true, etaMs: t, totalKm: travelled, legs, track };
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
