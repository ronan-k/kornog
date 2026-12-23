/**
 * Which model was closest to a station over the last hours: mean wind only, hour by hour.
 *
 * The past hours of the forecast service are the first hours of successive runs put end to end:
 * the latest forecasts for those hours, not what was announced the evening before.
 */
import { KN_PER_MS, windFromUV } from './units';
import { nearestStations, type NearStation, type Reading, type Station } from './observations';

type Values = (number | null)[];

export interface ModelHours {
  api: string;
  /** m/s, on the hours of `time`. */
  speed: Values;
  dir: Values;
}

export interface ModelError {
  api: string;
  /** Mean gap whatever its sign, m/s. */
  error: number;
  /** Forecast minus measured, m/s: above zero, too much wind. */
  bias: number;
  /** Degrees, above zero to the right; null when under 30° or not enough wind to tell. */
  turn: number | null;
}

export interface ModelCheck {
  /** Hours compared, the same for every model. */
  hours: number;
  models: ModelError[];
  /** The best, with those not clearly behind it; best first. */
  closest: string[];
}

export const WINDOW_H = 6;
export const MIN_HOURS = 4;
export const CLOSE_KM = 15;
/** Half an hour on each side of an hour: airports report twice an hour, or once. */
const HALF_S = 1800;
/** What the station is asked for: the window and the readings around its first hour. */
export const HISTORY_S = (WINDOW_H + 1) * 3600;

/**
 * A model is clearly behind the best when its error is larger by 1.5 kn and by half. Airports report
 * whole knots and one mast is not the whole mesh: over six hours, a knot between two models is
 * noise. And with errors of 8 and 10 kn, neither was right.
 */
const CLEAR_MS = 1.5 / KN_PER_MS;
const CLEAR_RATIO = 1.5;
const TURN_DEG = 30;
const TURN_MIN_MS = 8 / KN_PER_MS;

const known = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Mean direction, null when they cancel out. */
function meanAngle(degrees: number[]): number | null {
  if (!degrees.length) return null;
  const u = -mean(degrees.map((d) => Math.sin((d * Math.PI) / 180)));
  const v = -mean(degrees.map((d) => Math.cos((d * Math.PI) / 180)));
  return Math.hypot(u, v) < 0.1 ? null : windFromUV(u, v).direction;
}

/** What the station measured around each hour; null for an hour without a reading. */
export function hourlyMeans(readings: Reading[], hours: number[]): ({ speed: number; dir: number | null } | null)[] {
  return hours.map((t) => {
    const near = readings.filter((r) => Math.abs(r.time - t) <= HALF_S);
    return near.length ? { speed: mean(near.map((r) => r.speed)), dir: meanAngle(near.map((r) => r.direction).filter(known)) } : null;
  });
}

export function checkModels(o: { time: number[]; models: ModelHours[]; readings: Reading[]; now: number }): ModelCheck | null {
  const measured = hourlyMeans(o.readings, o.time);
  const past = o.time.flatMap((t, i) => (t <= o.now && t > o.now - WINDOW_H * 3600 && measured[i] ? [i] : []));
  const models = o.models.filter((m) => past.filter((i) => known(m.speed[i])).length >= MIN_HOURS);
  // The same hours for all, or a model would win for having missed the hard ones
  const hours = past.filter((i) => models.every((m) => known(m.speed[i])));
  if (!models.length || hours.length < MIN_HOURS) return null;

  const errors = models.map((m): ModelError => {
    const gaps = hours.map((i) => (m.speed[i] as number) - measured[i]!.speed);
    const turns = hours.flatMap((i) => {
      const { speed, dir } = measured[i]!;
      const d = m.dir[i];
      return speed >= TURN_MIN_MS && known(dir) && known(d) ? [d - dir] : [];
    });
    const angle = turns.length >= MIN_HOURS ? meanAngle(turns) : null;
    const turn = angle === null ? null : angle > 180 ? angle - 360 : angle;
    return { api: m.api, error: mean(gaps.map(Math.abs)), bias: mean(gaps), turn: turn !== null && Math.abs(turn) >= TURN_DEG ? turn : null };
  });
  const ranked = [...errors].sort((a, b) => a.error - b.error);
  const best = ranked[0].error;
  const behind = (m: ModelError) => m.error - best >= CLEAR_MS && m.error >= best * CLEAR_RATIO;
  return { hours: hours.length, models: errors, closest: ranked.filter((m) => !behind(m)).map((m) => m.api) };
}

/** The station worth comparing with: close, measured within half an hour, not up a hill. */
export function checkStation(stations: Station[], at: { lat: number; lon: number }, now: number): NearStation | null {
  return nearestStations(stations, at, now, stations.length).find((s) => s.km <= CLOSE_KM && !s.stale && !s.high) ?? null;
}
