/**
 * Wind data for routing: hourly series interpolated in time, a coarse grid of point forecasts
 * interpolated in space, and the along-the-route variant. Pure functions and plain data, so the
 * isochrone search can run in a Web Worker. A missing value is null, never a calm.
 */
import { haversine, rad, type LatLon } from '../geo';

export interface WindAt {
  /** True wind speed, knots. */
  twsKn: number;
  /** Where the wind comes from, degrees true. */
  twd: number;
}

/** Wind at a place and time; `distKm` (distance along a route) is passed by along-route callers. */
export type WindFn = (p: LatLon, tMs: number, distKm?: number) => WindAt | null;

export interface HourlySeries {
  /** Ascending hour times, ms since epoch. */
  timesMs: number[];
  speedKn: (number | null)[];
  /** Direction the wind comes from, degrees. */
  dir: (number | null)[];
  /** Gusts, knots; absent when they were not asked for. */
  gustKn?: (number | null)[];
}


interface Vec {
  u: number;
  v: number;
}
const toVec = (w: WindAt): Vec => ({ u: -w.twsKn * Math.sin(rad(w.twd)), v: -w.twsKn * Math.cos(rad(w.twd)) });
const fromVec = ({ u, v }: Vec): WindAt => ({ twsKn: Math.hypot(u, v), twd: ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360 });
const mix = (a: Vec, b: Vec, f: number): Vec => ({ u: a.u + (b.u - a.u) * f, v: a.v + (b.v - a.v) * f });

function sampleVec(s: HourlySeries, i: number): Vec | null {
  const sp = s.speedKn[i];
  const d = s.dir[i];
  if (typeof sp !== 'number' || typeof d !== 'number' || !Number.isFinite(sp) || !Number.isFinite(d)) return null;
  return toVec({ twsKn: sp, twd: d });
}

/** The hours either side of an instant and its place between them (f 0 = on `lo`); null outside the series. */
function hoursAround(t: number[], tMs: number): { lo: number; hi: number; f: number } | null {
  const n = t.length;
  if (n === 0 || tMs < t[0] || tMs > t[n - 1]) return null;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t[mid] <= tMs) lo = mid;
    else hi = mid;
  }
  return { lo, hi, f: hi > lo ? (tMs - t[lo]) / (t[hi] - t[lo]) : 0 };
}

function vecAt(s: HourlySeries, tMs: number): Vec | null {
  const at = hoursAround(s.timesMs, tMs);
  if (!at) return null;
  const a = sampleVec(s, at.lo);
  if (at.f === 0) return a;
  const b = sampleVec(s, at.hi);
  return a && b ? mix(a, b, at.f) : null;
}

function gustFromSeries(s: HourlySeries, tMs: number): number | null {
  const at = s.gustKn ? hoursAround(s.timesMs, tMs) : null;
  if (!at) return null;
  const a = s.gustKn![at.lo] ?? null;
  if (at.f === 0 || a === null) return a;
  const b = s.gustKn![at.hi] ?? null;
  return b === null ? null : a + (b - a) * at.f;
}

/** Wind at an instant: linear in time on the wind vector. Null outside the series or next to a missing hour. */
export function windFromSeries(s: HourlySeries, tMs: number): WindAt | null {
  const v = vecAt(s, tMs);
  return v ? fromVec(v) : null;
}

export interface HourlyBlockLike {
  time?: number[];
  wind_speed_10m?: (number | null)[];
  wind_direction_10m?: (number | null)[];
  wind_gusts_10m?: (number | null)[];
}

/** One location's API block (unix-seconds times) as a series; `speedFactor` converts the wind unit to knots. */
export function seriesFromBlock(block: HourlyBlockLike | undefined, speedFactor: number): HourlySeries | undefined {
  if (!block?.time?.length || !block.wind_speed_10m || !block.wind_direction_10m) return undefined;
  const speedKn = block.wind_speed_10m.map((v) => (typeof v === 'number' ? v * speedFactor : null));
  if (!speedKn.some((v) => v !== null)) return undefined;
  const gustKn = block.wind_gusts_10m?.map((v) => (typeof v === 'number' ? v * speedFactor : null));
  return { timesMs: block.time.map((t) => t * 1000), speedKn, dir: block.wind_direction_10m.map((d) => (typeof d === 'number' ? d : null)), ...(gustKn ? { gustKn } : {}) };
}

/* ------------------------------------------------------------------ grid */

/** The same meridian written as near as possible to `ref`: past 180 when the short way goes there. */
export const lonNear = (lon: number, ref: number): number => lon + 360 * Math.round((ref - lon) / 360);

/** The same meridian as the services want it, within 180 degrees. */
export const lonWithin180 = (lon: number): number => (Math.abs(lon) > 180 ? lonNear(lon, 0) : lon);

export interface WindGridData {
  /** Ascending latitudes then longitudes of the grid nodes; across the 180th meridian the longitudes run past it. */
  lats: number[];
  lons: number[];
  /** One series per node, row by row from the south: index = iLat × lons.length + iLon. */
  series: (HourlySeries | undefined)[];
}

export class WindGrid {
  constructor(private data: WindGridData) {}

  get bounds() {
    const { lats, lons } = this.data;
    return { south: lats[0], north: lats[lats.length - 1], west: lons[0], east: lons[lons.length - 1] };
  }

  /** About how far apart the places are, km, at the middle latitude. */
  get spacingKm(): number {
    const { lats, lons } = this.data;
    const mid = (lats[0] + lats[lats.length - 1]) / 2;
    return (haversine({ lat: lats[0], lon: lons[0] }, { lat: lats[1], lon: lons[0] }) + haversine({ lat: mid, lon: lons[0] }, { lat: mid, lon: lons[1] })) / 2;
  }

  /** The four series around a point and its place between them; null outside the grid. */
  private around(p: LatLon): { corners: (HourlySeries | undefined)[]; fx: number; fy: number } | null {
    const { lats, lons, series } = this.data;
    const nx = lons.length;
    const lon = lonNear(p.lon, (lons[0] + lons[nx - 1]) / 2);
    if (p.lat < lats[0] || p.lat > lats[lats.length - 1] || lon < lons[0] || lon > lons[nx - 1]) return null;
    const cell = (axis: number[], x: number) => {
      let i = 0;
      while (i < axis.length - 2 && axis[i + 1] < x) i++;
      return { i, f: (x - axis[i]) / (axis[i + 1] - axis[i]) };
    };
    const y = cell(lats, p.lat);
    const x = cell(lons, lon);
    const i = y.i * nx + x.i;
    return { corners: [series[i], series[i + 1], series[i + nx], series[i + nx + 1]], fx: x.f, fy: y.f };
  }

  /** Wind at a point and time: bilinear in space on the vector, linear in time; null outside or on a gap. */
  at(p: LatLon, tMs: number): WindAt | null {
    const a = this.around(p);
    if (!a) return null;
    const [sw, se, nw, ne] = a.corners.map((s) => (s ? vecAt(s, tMs) : null));
    // Corners with no weight in this cell need not exist, but a missing one anywhere in the cell is a gap
    if (!sw || !se || !nw || !ne) return null;
    return fromVec(mix(mix(sw, se, a.fx), mix(nw, ne, a.fx), a.fy));
  }

  /** Gust at a point and time, knots, interpolated the same way; null outside, on a gap, or when gusts were not asked for. */
  gustAt(p: LatLon, tMs: number): number | null {
    const a = this.around(p);
    if (!a) return null;
    const [sw, se, nw, ne] = a.corners.map((s) => (s ? gustFromSeries(s, tMs) : null));
    if (sw === null || se === null || nw === null || ne === null) return null;
    const south = sw + (se - sw) * a.fx;
    return south + (nw + (ne - nw) * a.fx - south) * a.fy;
  }
}

/** The grid around a whole path, followed the short way from point to point. */
export function gridAround(path: LatLon[], maxLocations = 25): { lats: number[]; lons: number[] } {
  const lats = path.map((p) => p.lat);
  const lons: number[] = [];
  for (const p of path) lons.push(lonNear(p.lon, lons.at(-1) ?? p.lon));
  return planGrid({ lat: Math.min(...lats), lon: Math.min(...lons) }, { lat: Math.max(...lats), lon: Math.max(...lons) }, maxLocations);
}

/** Grid of locations covering a box, given by two corners, with a margin: at most `maxLocations` nodes. */
export function planGrid(a: LatLon, b: LatLon, maxLocations = 25): { lats: number[]; lons: number[] } {
  const midLat = (a.lat + b.lat) / 2;
  const cos = Math.max(0.2, Math.cos(rad(midLat)));
  const latSpan = Math.abs(a.lat - b.lat);
  const lonSpan = Math.abs(a.lon - b.lon);
  const extent = Math.max(latSpan, lonSpan * cos);
  const pad = Math.max(0.3, 0.3 * extent);
  const south = Math.min(a.lat, b.lat) - pad;
  const north = Math.max(a.lat, b.lat) + pad;
  const west = Math.min(a.lon, b.lon) - pad / cos;
  const east = Math.max(a.lon, b.lon) + pad / cos;
  const ns = north - south;
  const ew = (east - west) * cos;
  let best = { nx: 2, ny: 2, score: Infinity };
  for (let ny = 2; ny <= Math.floor(maxLocations / 2); ny++) {
    const nx = Math.floor(maxLocations / ny);
    if (nx < 2) continue;
    // Prefer square cells: equal spacing north-south and east-west
    const score = Math.abs(Math.log(ew / (nx - 1) / (ns / (ny - 1))));
    if (score < best.score) best = { nx, ny, score };
  }
  const axis = (lo: number, hi: number, n: number) => Array.from({ length: n }, (_, i) => Math.round((lo + ((hi - lo) * i) / (n - 1)) * 1e4) / 1e4);
  return { lats: axis(south, north, best.ny), lons: axis(west, east, best.nx) };
}

/* ------------------------------------------------------------------ along a route */

/** Gust on a route by the distance travelled, knots, from the same samples as the wind; null on a gap. */
export function alongRouteGust(samples: { distKm: number }[], series: (HourlySeries | undefined)[]): (distKm: number, tMs: number) => number | null {
  return (distKm, tMs) => {
    const at = (i: number) => (series[i] ? gustFromSeries(series[i]!, tMs) : null);
    if (samples.length < 2) return at(0);
    let i = 0;
    while (i < samples.length - 2 && samples[i + 1].distKm < distKm) i++;
    const span = samples[i + 1].distKm - samples[i].distKm;
    const f = span > 0 ? Math.min(1, Math.max(0, (distKm - samples[i].distKm) / span)) : 0;
    const a = f < 1 ? at(i) : 0;
    const b = f > 0 ? at(i + 1) : 0;
    return a === null || b === null ? null : a + (b - a) * f;
  };
}

/** Wind on a route: one series per sample, blended by the distance travelled along the route. */
export function alongRouteWind(samples: { distKm: number }[], series: (HourlySeries | undefined)[]): WindFn {
  return (_p, tMs, distKm = 0) => {
    const n = samples.length;
    if (n === 0) return null;
    let i = 0;
    while (i < n - 2 && samples[i + 1].distKm < distKm) i++;
    if (n === 1) {
      const s = series[0];
      return s ? windFromSeries(s, tMs) : null;
    }
    const span = samples[i + 1].distKm - samples[i].distKm;
    const f = span > 0 ? Math.min(1, Math.max(0, (distKm - samples[i].distKm) / span)) : 0;
    const sa = series[i];
    const sb = series[i + 1];
    // A sample that carries no weight can be absent; one that does cannot
    const a = f < 1 ? (sa ? vecAt(sa, tMs) : null) : null;
    const b = f > 0 ? (sb ? vecAt(sb, tMs) : null) : null;
    if (f === 0) return a ? fromVec(a) : null;
    if (f === 1) return b ? fromVec(b) : null;
    if (!a || !b) return null;
    return fromVec(mix(a, b, f));
  };
}
