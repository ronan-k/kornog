/**
 * Surface current for routing: one multi-location marine call over the same coarse grid as the
 * wind (hourly current speed in knots and the direction it flows TO), interpolated in space and
 * time. Currents are optional: a node with no value (land, outside the ocean model) or an hour past
 * the end of the forecast is « no current », never a gap that stops the routing.
 */
import { API, buildUrl, estimateCost, type PointClient } from '../../data/point-client';
import { destination, KM_PER_NM, rad, type LatLon } from '../geo';
import { lonNear, lonWithin180 } from './wind';

export interface CurrentAt {
  /** Current speed, knots. */
  kn: number;
  /** Where the current flows to, degrees true. */
  to: number;
}

/** Current at a place and time; null means no current known there (treated as slack water). */
export type CurrentFn = (p: LatLon, tMs: number) => CurrentAt | null;

export interface CurrentSeries {
  timesMs: number[];
  speedKn: (number | null)[];
  /** Direction the current flows to, degrees. */
  to: (number | null)[];
}

export interface CurrentGridData {
  lats: number[];
  lons: number[];
  /** Row by row from the south: index = iLat × lons.length + iLon; undefined = no current there. */
  series: (CurrentSeries | undefined)[];
}

interface Vec {
  u: number;
  v: number;
}
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MAX_FORECAST_DAYS = 16;
const MAX_PAST_DAYS = 92;
const HOURLY = ['ocean_current_velocity', 'ocean_current_direction'] as const;

// A current that flows TO `to`: east component sin, north component cos
const toVec = (kn: number, to: number): Vec => ({ u: kn * Math.sin(rad(to)), v: kn * Math.cos(rad(to)) });
const fromVec = ({ u, v }: Vec): CurrentAt => ({ kn: Math.hypot(u, v), to: ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360 });

function sample(s: CurrentSeries, i: number): Vec | null {
  const sp = s.speedKn[i];
  const d = s.to[i];
  if (typeof sp !== 'number' || typeof d !== 'number' || !Number.isFinite(sp) || !Number.isFinite(d)) return null;
  return toVec(sp, d);
}

function vecAt(s: CurrentSeries, tMs: number): Vec | null {
  const t = s.timesMs;
  const n = t.length;
  if (n === 0 || tMs < t[0] || tMs > t[n - 1]) return null;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t[mid] <= tMs) lo = mid;
    else hi = mid;
  }
  if (tMs === t[lo] || n === 1) return sample(s, lo);
  const a = sample(s, lo);
  const b = sample(s, hi);
  if (!a || !b) return a ?? b;
  const f = (tMs - t[lo]) / (t[hi] - t[lo]);
  return { u: a.u + (b.u - a.u) * f, v: a.v + (b.v - a.v) * f };
}

export class CurrentGrid {
  constructor(private data: CurrentGridData) {}

  /** True when at least one node carries a current value. */
  get hasData(): boolean {
    return this.data.series.some((s) => s !== undefined);
  }

  /** Last hour covered by any node, ms; null without data. */
  get endMs(): number | null {
    let end: number | null = null;
    for (const s of this.data.series) if (s?.timesMs.length) end = Math.max(end ?? -Infinity, s.timesMs[s.timesMs.length - 1]);
    return end;
  }

  /**
   * Current at a point and time: bilinear in space, a corner without data counting as slack water,
   * linear in time; null outside the grid, past the forecast or with no corner carrying data.
   */
  at(p: LatLon, tMs: number): CurrentAt | null {
    const { lats, lons, series } = this.data;
    const nx = lons.length;
    if (lats.length < 2 || nx < 2) return null;
    const lon = lonNear(p.lon, (lons[0] + lons[nx - 1]) / 2);
    if (p.lat < lats[0] || p.lat > lats[lats.length - 1] || lon < lons[0] || lon > lons[nx - 1]) return null;
    const cell = (axis: number[], x: number) => {
      let i = 0;
      while (i < axis.length - 2 && axis[i + 1] < x) i++;
      return { i, f: (x - axis[i]) / (axis[i + 1] - axis[i]) };
    };
    const y = cell(lats, p.lat);
    const x = cell(lons, lon);
    let u = 0;
    let v = 0;
    let w = 0;
    for (const [dy, dx, wt] of [
      [0, 0, (1 - y.f) * (1 - x.f)],
      [0, 1, (1 - y.f) * x.f],
      [1, 0, y.f * (1 - x.f)],
      [1, 1, y.f * x.f]
    ] as const) {
      if (wt <= 0) continue;
      const s = series[(y.i + dy) * nx + x.i + dx];
      const vec = s ? vecAt(s, tMs) : null;
      if (!vec) continue;
      u += vec.u * wt;
      v += vec.v * wt;
      w += wt;
    }
    // Next to land the current fades out rather than staying at full strength from the sea corners
    if (w <= 0) return null;
    return fromVec({ u, v });
  }
}

/** Where a drift of `cur` for `ms` milliseconds takes `p`. */
export function driftDestination(p: LatLon, cur: CurrentAt | null, ms: number): LatLon {
  if (!cur || cur.kn <= 0 || ms <= 0) return p;
  return destination(p, cur.to, (cur.kn * KM_PER_NM * ms) / HOUR);
}

/**
 * Speed made good over the ground along a fixed track `heading`, for a boat doing `alongKn` through
 * the water along it, in a current: the helmsman points up into the cross component to stay on
 * the line, then the along component adds or subtracts. Never negative: 0 when the boat is set back
 * or cannot hold the line against the cross set.
 */
export function groundAlongKn(alongKn: number, heading: number, cur: CurrentAt | null): number {
  if (!cur || cur.kn <= 0) return alongKn;
  const rel = rad(cur.to - heading);
  const along = cur.kn * Math.cos(rel);
  const cross = cur.kn * Math.sin(rel);
  const through = alongKn * alongKn - cross * cross;
  // A cross set stronger than the boat: it cannot hold the line at all
  if (through <= 0) return 0;
  return Math.max(0, Math.sqrt(through) + along);
}

/** The marine request on the routing grid; days follow the wind request. */
export function currentGridRequest(grid: { lats: number[]; lons: number[] }, fromMs: number, toMs: number, nowMs: number): { url: string; cost: number } {
  const lat: string[] = [];
  const lon: string[] = [];
  for (const la of grid.lats)
    for (const lo of grid.lons) {
      lat.push(la.toFixed(4));
      lon.push(lonWithin180(lo).toFixed(4));
    }
  const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
  const today = dayStart(nowMs);
  const pastDays = Math.min(MAX_PAST_DAYS, Math.max(0, Math.round((today - dayStart(fromMs)) / DAY)));
  const forecastDays = Math.min(MAX_FORECAST_DAYS, Math.max(1, Math.round((dayStart(toMs) - today) / DAY) + 1));
  const url = buildUrl(API.marine, {
    latitude: lat,
    longitude: lon,
    hourly: [...HOURLY],
    // Currents come back in the wind speed unit
    wind_speed_unit: 'kn',
    timeformat: 'unixtime',
    forecast_days: forecastDays,
    past_days: pastDays > 0 ? pastDays : undefined
  });
  return { url, cost: estimateCost({ locations: lat.length, variables: HOURLY.length, days: forecastDays + pastDays }) };
}

interface MarineBlockLike {
  time?: number[];
  ocean_current_velocity?: (number | null)[];
  ocean_current_direction?: (number | null)[];
}

/** One location's marine block as a series; undefined when it carries no current at all (land). */
export function currentSeriesFromBlock(block: MarineBlockLike | undefined): CurrentSeries | undefined {
  if (!block?.time?.length || !block.ocean_current_velocity || !block.ocean_current_direction) return undefined;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const speed = block.ocean_current_velocity;
  const dir = block.ocean_current_direction;
  // The ocean model stops days before the 16-day timeline: the trailing nulls are dropped, so the
  // series ends with the last hour that has a value (the end of the current forecast)
  let last = Math.min(block.time.length, speed.length, dir.length) - 1;
  while (last >= 0 && !(ok(speed[last]) && ok(dir[last]))) last--;
  if (last < 0) return undefined;
  const n = last + 1;
  return { timesMs: block.time.slice(0, n).map((t) => t * 1000), speedKn: speed.slice(0, n).map((v) => (ok(v) ? v : null)), to: dir.slice(0, n).map((d) => (ok(d) ? d : null)) };
}

/**
 * The current grid, or null when it cannot be had (network, quota, inland everywhere): the
 * routing then goes on without current and says so. Aborts still throw.
 */
export async function fetchCurrentGrid(client: PointClient, grid: { lats: number[]; lons: number[] }, fromMs: number, toMs: number, nowMs: number, signal?: AbortSignal): Promise<CurrentGridData | null> {
  const { url, cost } = currentGridRequest(grid, fromMs, toMs, nowMs);
  try {
    const res = await client.get<{ hourly?: MarineBlockLike } | { hourly?: MarineBlockLike }[]>(url, { cost, signal });
    const list = Array.isArray(res.data) ? res.data : [res.data];
    if (list.length !== grid.lats.length * grid.lons.length) return null;
    const series = list.map((l) => currentSeriesFromBlock(l?.hourly));
    if (!series.some((s) => s !== undefined)) return null;
    return { lats: grid.lats, lons: grid.lons, series };
  } catch (e) {
    if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
    return null;
  }
}
