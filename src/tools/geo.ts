/** Great-circle helpers on a spherical Earth (mean radius). Pure functions, no DOM. */
import { L, LOCALE } from '../i18n';

export interface LatLon {
  lat: number;
  lon: number;
}

export interface PathSample extends LatLon {
  /** Distance from the start along the path, km. */
  distKm: number;
  /** Course over ground at this point (degrees true): the bearing of the leg it lies on. */
  heading?: number;
}

/** Mean Earth radius (IUGG), km. */
export const EARTH_RADIUS_KM = 6371.0088;

export const rad = (d: number) => (d * Math.PI) / 180;
export const deg = (r: number) => (r * 180) / Math.PI;

/** Great-circle distance in km (haversine formula). */
export function haversine(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, degrees clockwise from true north in [0, 360). */
export function bearing(a: LatLon, b: LatLon): number {
  const φ1 = rad(a.lat);
  const φ2 = rad(b.lat);
  const Δλ = rad(b.lon - a.lon);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point reached from `a` after `distKm` along the great circle leaving on `bearingDeg`. */
export function destination(a: LatLon, bearingDeg: number, distKm: number): LatLon {
  const δ = distKm / EARTH_RADIUS_KM;
  const θ = rad(bearingDeg);
  const φ1 = rad(a.lat);
  const λ1 = rad(a.lon);
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: deg(φ2), lon: ((deg(λ2) + 540) % 360) - 180 };
}

/** Total great-circle length of a polyline, km. */
export function pathLength(points: LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversine(points[i - 1], points[i]);
  return total;
}

/**
 * Points every `stepKm` along a polyline (great-circle segments), starting at the first point
 * and always ending on the last one.
 */
export function samplePolyline(points: LatLon[], stepKm: number): PathSample[] {
  if (points.length === 0) return [];
  const first: PathSample = { lat: points[0].lat, lon: points[0].lon, distKm: 0 };
  if (points.length === 1 || !(stepKm > 0)) return [first];
  first.heading = bearing(points[0], points[1]);
  const out: PathSample[] = [first];
  let segStart = 0; // distance at the start of the current segment
  let k = 1;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = haversine(a, b);
    const brg = bearing(a, b);
    // Small epsilon so a sample landing on the end of the path is not duplicated by float noise
    while (k * stepKm < segStart + len - 1e-9) {
      const d = k * stepKm;
      const p = destination(a, brg, d - segStart);
      // On a great circle the course changes along the leg: take it where the sample lies
      out.push({ ...p, distKm: d, heading: bearing(p, b) });
      k++;
    }
    segStart += len;
  }
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  // Course on arrival: the reverse of the bearing from the end back to the previous point
  out.push({ lat: last.lat, lon: last.lon, distKm: segStart, heading: (bearing(last, prev) + 180) % 360 });
  return out;
}

/**
 * The same points with each longitude written as near as possible to the one before, past 180 if need
 * be: what a flat map needs to draw a line across that meridian in one piece.
 */
export function unrolled<T extends LatLon>(points: readonly T[]): T[] {
  let lon = points[0]?.lon ?? 0;
  return points.map((p) => {
    const next = p.lon + 360 * Math.round((lon - p.lon) / 360);
    lon = next;
    return next === p.lon ? p : { ...p, lon: next };
  });
}

/** South-west and north-east corners of a path, [lon, lat]; the longitudes run past 180 when it crosses that meridian. */
export function boundsOf(points: readonly LatLon[]): [[number, number], [number, number]] {
  const all = unrolled(points);
  const lats = all.map((p) => p.lat);
  const lons = all.map((p) => p.lon);
  return [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
}

/** A long segment gets a point at least this often, km. */
const DENSE_KM = 100;

/** Points spread along a polyline so it draws as great circles on a flat map, in one piece across the 180th meridian. */
export function densify(points: LatLon[], perSegment = 32): LatLon[] {
  if (points.length < 2) return points.slice();
  const out: LatLon[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = haversine(a, b);
    const brg = bearing(a, b);
    const n = len < 1 ? 1 : Math.max(perSegment, Math.ceil(len / DENSE_KM));
    for (let k = 1; k < n; k++) out.push(destination(a, brg, (len * k) / n));
    out.push(b);
  }
  return unrolled(out);
}

const formats = new Map<number, Intl.NumberFormat>();
function fmt(decimals: number): Intl.NumberFormat {
  let f = formats.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    formats.set(decimals, f);
  }
  return f;
}

export const KM_PER_MILE = 1.609344;
/** International nautical mile, km. */
export const KM_PER_NM = 1.852;

/** "12,5 NM": nautical miles, French number formatting, precision adapted to the size. */
export function formatNauticalMiles(km: number): string {
  const v = km / KM_PER_NM;
  const d = v < 10 ? 2 : v < 100 ? 1 : 0;
  return `${fmt(d).format(v)} NM`;
}

/** "392 km" or "243 mi", French number formatting, precision adapted to the size. */
export function formatDistance(km: number, imperial: boolean): string {
  const v = imperial ? km / KM_PER_MILE : km;
  const d = v < 10 ? 2 : v < 100 ? 1 : 0;
  return `${fmt(d).format(v)} ${imperial ? 'mi' : 'km'}`;
}

const minutes = new Intl.NumberFormat(LOCALE, { minimumIntegerDigits: 2, minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Degrees and minutes; rounded before they are parted, so that sixty minutes are a degree. */
function degMin(v: number): string {
  const hundredths = Math.round(Math.abs(v) * 6000);
  return `${Math.floor(hundredths / 6000)}°${minutes.format((hundredths % 6000) / 100)}′`;
}

/** « 45°45,84′ N, 4°50,14′ E », as on a chart (O for west in French). A hundredth of a minute is 18 m.
 * Broken between the two on a narrow screen, never before the letter. */
export function formatLatLon(lat: number, lon: number): string {
  return `${degMin(lat)}\u00a0${lat < 0 ? 'S' : 'N'}, ${degMin(lon)}\u00a0${lon < 0 ? L('O', 'W') : 'E'}`;
}
