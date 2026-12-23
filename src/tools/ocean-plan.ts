/**
 * How long an ocean crossing takes, told as far as it is known: sailed hour by hour with the wind
 * while there is a forecast, then at a stated average speed, which gives a period and never an hour.
 * Nothing here supposes a wind where none is forecast.
 */
import { bearing, destination, haversine, KM_PER_NM, pathLength, samplePolyline, type LatLon, type PathSample } from './geo';
import { trueWindAngle } from '../panels/sailing';
import { adjustPolar, sailSpeed, type Polar, type SailSettings } from './polars';
import { timeAtDistance, type TrackPoint } from './routing/timestep';
import type { WindFn } from './routing/wind';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The forecast asked ends this long after now (the service gives 16 days, today included). */
export const FORECAST_MS = 15 * DAY;
/** Past this, a forecast is a trend. */
export const SURE_MS = 7 * DAY;
/** Places whose weather is asked: a coastal route asks up to a hundred. */
const MAX_PLACES = 25;
const STEP_MS = HOUR / 2;

/** Average speed along the route where no wind is known, knots: what is supposed, and the range around it. */
export interface Pace {
  lowKn: number;
  kn: number;
  highKn: number;
}

/** The wind of an ordinary day at sea, and the angles sailed: from close reach to broad reach. */
const ORDINARY_KN = 12;
const ANGLES = [60, 75, 90, 105, 120, 135, 150];
/** Calms, squalls, nights under short sail, repairs: what a crossing keeps of the polar. */
const KEPT = 0.8;
const SLOWER = 0.85;
const FASTER = 1.2;

/** From the polar of the boat, or from the speed the sailor typed (knots). */
export function oceanPace(boat: Polar | number, sail?: SailSettings): Pace {
  let kn: number;
  if (typeof boat === 'number') kn = boat;
  else {
    const polar = adjustPolar(boat, sail!.minTwa);
    kn = (ANGLES.reduce((sum, twa) => sum + sailSpeed(polar, twa, ORDINARY_KN, sail!).alongKn, 0) / ANGLES.length) * KEPT;
  }
  kn = Math.max(1, kn);
  return { lowKn: kn * SLOWER, kn, highKn: kn * FASTER };
}

/** How far along the route the boat may be when the forecast ends, km. */
export const reachKm = (nowMs: number, departureMs: number, pace: Pace): number => Math.max(0, (nowMs + FORECAST_MS - departureMs) / HOUR) * pace.highKn * 1.15 * KM_PER_NM;

/** The places to ask, close together at first, wider apart as the forecast itself loses its detail. */
export function oceanSamples(points: LatLon[], reach: number): PathSample[] {
  const total = pathLength(points);
  const end = Math.min(total, reach);
  const line = samplePolyline(points, 5);
  const out: PathSample[] = [];
  for (let k = 0; k < MAX_PLACES; k++) {
    const km = end * (k / (MAX_PLACES - 1)) ** 1.5;
    // A sample every 5 km of the line: the nearest is near enough for a weather model
    const s = line.reduce((a, b) => (Math.abs(b.distKm - km) < Math.abs(a.distKm - km) ? b : a));
    if (s.distKm > (out.at(-1)?.distKm ?? -1)) out.push(s);
  }
  return out;
}

export interface OceanSail {
  points: LatLon[];
  departureMs: number;
  /** No further than the forecast. */
  untilMs: number;
  /** No further than the last place asked, km. */
  toKm: number;
  /** Speed along the route at a wind angle and a wind, knots; 0 when the boat does not advance. */
  speed: (twa: number, twsKn: number) => number;
  wind: WindFn;
  gust?: (distKm: number, tMs: number) => number | null;
  wave?: (distKm: number, tMs: number) => number | null;
  /** The day a time belongs to, on the clock of the route. */
  dayOf: (ms: number) => string;
}

export interface OceanDay {
  startMs: number;
  km: number;
  maxWindKn: number;
  /** null when unknown all day. */
  maxGustKn: number | null;
  maxWaveM: number | null;
}

export interface OceanRun {
  track: TrackPoint[];
  days: OceanDay[];
  endMs: number;
  km: number;
  arrived: boolean;
  /** Hours without enough wind to advance. */
  calmH: number;
}

/** The way made with the forecast wind, until it ends or the boat arrives. */
export function sailOcean(input: OceanSail): OceanRun {
  const { points, departureMs, untilMs, toKm, wind } = input;
  const days: OceanDay[] = [];
  const track: TrackPoint[] = [{ distKm: 0, tMs: departureMs }];
  let day = '';
  let t = departureMs;
  let km = 0;
  let calmH = 0;
  let leg = 1;
  let cur = points[0];
  const most = (a: number | null, b: number | null | undefined) => (b === null || b === undefined ? a : Math.max(a ?? 0, b));
  while (leg < points.length && t < untilMs && km <= toKm + 1) {
    const end = points[leg];
    const left = haversine(cur, end);
    if (left < 1e-6) {
      cur = end;
      leg++;
      continue;
    }
    const w = wind(cur, t, km);
    if (!w) break;
    const name = input.dayOf(t);
    if (name !== day) {
      day = name;
      days.push({ startMs: t, km: 0, maxWindKn: 0, maxGustKn: null, maxWaveM: null });
    }
    const today = days[days.length - 1];
    today.maxWindKn = Math.max(today.maxWindKn, w.twsKn);
    today.maxGustKn = most(today.maxGustKn, input.gust?.(km, t));
    today.maxWaveM = most(today.maxWaveM, input.wave?.(km, t));
    const course = bearing(cur, end);
    const kmh = input.speed(trueWindAngle(course, w.twd), w.twsKn) * KM_PER_NM;
    const step = Math.min(STEP_MS, untilMs - t);
    if (kmh <= 0) {
      calmH += step / HOUR;
      t += step;
    } else {
      const made = Math.min(left, (kmh * step) / HOUR);
      cur = made >= left ? end : destination(cur, course, made);
      km += made;
      today.km += made;
      t += (made / kmh) * HOUR;
    }
    track.push({ distKm: km, tMs: t });
  }
  return { track, days, endMs: t, km, arrived: leg >= points.length, calmH };
}

/** A time with the period it may fall in. */
export interface Period {
  fromMs: number;
  ms: number;
  toMs: number;
}
export interface OceanEstimate {
  end: Period;
  /** When the boat may be at a distance along the route, km. */
  at: (km: number) => Period;
}

export function oceanEstimate({ totalKm, departureMs, run, sureUntilMs, pace }: { totalKm: number; departureMs: number; run: OceanRun | null; sureUntilMs: number; pace: Pace }): OceanEstimate {
  const at = (km: number): Period => {
    const sailed = run && km <= run.km + 1e-6 ? timeAtDistance(run.track, km) : (run?.endMs ?? departureMs);
    const rest = Math.max(0, km - (run?.km ?? 0)) / KM_PER_NM;
    // Sailed on a trend, the time is as loose as on the average
    const sure = Math.min(sailed, Math.max(departureMs, sureUntilMs));
    const loose = sailed - sure;
    const spread = (kn: number) => sure + (loose * pace.kn) / kn + (rest / kn) * HOUR;
    return { fromMs: spread(pace.highKn), ms: spread(pace.kn), toMs: spread(pace.lowKn) };
  };
  return { end: at(totalKm), at };
}
