/**
 * The coming night at anchor: its hours, the forecast wind over them, and how far the shore is
 * upwind. Pure logic, metres per second, metres and unix seconds; unknown is null, never calm.
 *
 * Limits chosen:
 * - A direction counts from 8 knots of mean wind. Under force 3 the air at an anchorage follows the
 *   land (breeze, valleys) and the modelled direction wanders.
 * - A shift is 45 degrees, one point of the eight a sailor names, held for two hours of such wind.
 * - Shelter is looked for 20 degrees each side of the wind, the spread of a forecast direction, and
 *   up to 5 miles: beyond, the sea has had room to rise and the shore is called open.
 * The coastline is the drawn one of the map: approximate, with no depths, rocks or drying ground.
 */
import { solarElevation } from '../timeline/sun';
import { sunEvents } from '../panels/day-summary';
import { destination, type LatLon } from './geo';
import { createGrid, LAND, mercX, mercY, stateAt, UNKNOWN, type LandGrid } from './routing/land-grid';
import { paintTile, type ReadTile, type TileId } from './routing/land-tiles';

const HOUR = 3600;
const KN = 1852 / 3600;
export const MIN_DIRECTION_MS = 8 * KN;
export const SHIFT_DEG = 45;
const SECTOR_DEG = 20;
const RAY_STEP_DEG = 5;
export const OPEN_M = 5 * 1852;
const END_HOUR = 9;
/** Before this hour of the morning, the night under way is the one asked about. */
const NIGHT_HOUR = 6;

export function nightWindow(now: number, lat: number, lon: number, zone: string): { from: number; to: number } {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  let from = now;
  const up = solarElevation(new Date(now * 1000), lat, lon) > -0.833;
  const hour = Number(clock.format(now * 1000).slice(0, 2));
  // By day the night starts at sunset, a dark winter morning included
  if (hour >= NIGHT_HOUR && (up || hour < 12)) from = sunEvents(now, 20, lat, lon).find((e) => e.kind === 'set')?.t ?? now;
  const target = `${String(END_HOUR).padStart(2, '0')}:00`;
  // Zones are a multiple of 15 min from UTC
  for (let t = (Math.floor(from / 900) + 1) * 900; ; t += 900) if (clock.format(t * 1000) === target) return { from, to: t };
}

type Values = (number | null)[];
export interface WindSeries {
  time: number[];
  speed: Values;
  dir: Values;
  gust: Values;
}
export interface Peak {
  ms: number;
  t: number;
}
export interface Phase {
  /** First hour, and its direction: where the wind comes from. */
  t: number;
  dir: number;
  /** Every direction of its hours of wind strong enough. */
  dirs: number[];
}
export interface NightWind {
  mean: Peak & { dir: number | null };
  gust: Peak | null;
  /** Every hour of the night has its mean, gust and direction. */
  complete: boolean;
  phases: Phase[];
}

export const turn = (a: number, b: number) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

export function nightWind(w: WindSeries | null, from: number, to: number): NightWind | null {
  if (!w) return null;
  const index = new Map(w.time.map((t, i) => [t, i]));
  let mean: NightWind['mean'] | null = null;
  let gust: Peak | null = null;
  let complete = true;
  const windy: { t: number; dir: number }[] = [];
  for (let t = Math.floor(from / HOUR) * HOUR; t <= Math.ceil(to / HOUR) * HOUR; t += HOUR) {
    const i = index.get(t) ?? -1;
    const speed = w.speed[i] ?? null;
    const g = w.gust[i] ?? null;
    const dir = w.dir[i] ?? null;
    if (speed === null || g === null || dir === null) complete = false;
    // A gust under the mean wind is a flaw of the data
    if (g !== null && (!gust || Math.max(g, speed ?? 0) > gust.ms)) gust = { ms: Math.max(g, speed ?? 0), t };
    if (speed === null) continue;
    if (!mean || speed > mean.ms) mean = { ms: speed, t, dir };
    if (dir !== null && speed >= MIN_DIRECTION_MS - 1e-6) windy.push({ t, dir });
  }
  if (!mean) return null;
  const phases: Phase[] = [];
  windy.forEach(({ t, dir }, i) => {
    const last = phases[phases.length - 1];
    const next = windy[i + 1];
    if (!last || (turn(dir, last.dir) >= SHIFT_DEG && (!next || turn(next.dir, last.dir) >= SHIFT_DEG))) phases.push({ t, dir, dirs: [dir] });
    else last.dirs.push(dir);
  });
  return { mean, gust, complete, phases };
}

/* ------------------------------------------------------------------ the shore */

export interface Shelter {
  /** Nearest and farthest first land among the rays, metres; Infinity: none within OPEN_M. */
  near: number;
  far: number;
}

const rays = (dirs: number[]) => {
  const out = new Set<number>();
  for (const d of dirs) for (let a = -SECTOR_DEG; a <= SECTOR_DEG; a += RAY_STEP_DEG) out.add(Math.round((((d + a) % 360) + 360) % 360));
  return [...out];
};

/** Metres to the first land along a bearing; null when an unread place comes first. */
function toLand(g: LandGrid, from: LatLon, bearing: number): number | null {
  for (let m = 15; m <= OPEN_M; m += 15) {
    const s = stateAt(g, destination(from, bearing, m / 1000));
    if (s === UNKNOWN) return null;
    if (s === LAND) return m;
  }
  return Infinity;
}

export function shelter(g: LandGrid, at: LatLon, dirs: number[]): Shelter | null {
  let near = Infinity;
  let far = 0;
  for (const bearing of rays(dirs)) {
    const m = toLand(g, at, bearing);
    if (m === null) return null;
    near = Math.min(near, m);
    far = Math.max(far, m);
  }
  return { near, far };
}

export type Coast = { state: 'ok'; grid: LandGrid } | { state: 'on-land' | 'unreadable' };

/** Cells of about 26 m in Brittany. */
const WORLD = 2 ** 20;
/** The finest tiles near the boat, coarser ones (which lose islets: the shore then looks more open) farther. */
const NEAR_Z = 14;
const FAR_Z = 12;
const NEAR_M = 1500;

function tilesOn(at: LatLon, bearings: number[], z: number, upToM: number): TileId[] {
  const n = 2 ** z;
  const out = new Map<string, TileId>();
  const add = (p: LatLon) => {
    const x = ((Math.floor(mercX(p.lon, n)) % n) + n) % n;
    const y = Math.floor(mercY(p.lat, n));
    out.set(`${x}/${y}`, { z, x, y });
  };
  add(at);
  for (const b of bearings) for (let m = 50; m < upToM + 50; m += 50) add(destination(at, b, Math.min(m, upToM) / 1000));
  return [...out.values()];
}

/** The coastline upwind of the boat for these wind directions. */
export async function loadCoast(at: LatLon, dirs: number[], readTile: ReadTile): Promise<Coast> {
  const bearings = rays(dirs);
  const corners = [0, 90, 180, 270].map((b) => destination(at, b, (OPEN_M + 500) / 1000));
  const grid = createGrid({ north: corners[0].lat, east: corners[1].lon, south: corners[2].lat, west: corners[3].lon }, WORLD);
  const read = (tiles: TileId[]) => Promise.all(tiles.map(async (t) => ({ t, shapes: await readTile(t.z, t.x, t.y).catch(() => null) })));
  const [far, near] = await Promise.all([read(tilesOn(at, bearings, FAR_Z, OPEN_M)), read(tilesOn(at, bearings, NEAR_Z, NEAR_M))]);
  // Without the fine tiles the coast is too coarse to say how far it is
  if (near.some((r) => !r.shapes)) return { state: 'unreadable' };
  for (const { t, shapes } of [...far, ...near]) if (shapes) paintTile(grid, t.z, t.x, t.y, shapes);
  const here = stateAt(grid, at);
  return here === LAND ? { state: 'on-land' } : here === UNKNOWN ? { state: 'unreadable' } : { state: 'ok', grid };
}

/* ------------------------------------------------------------------ swell */

export interface SwellSeries {
  time: number[];
  height: Values;
  period: Values;
  dir: Values;
}
export interface Swell {
  m: number;
  t: number;
  period: number | null;
  dir: number | null;
  /** Some hours of the night have none: it may be higher then. */
  gap?: boolean;
}

/** The highest swell of the night, with what goes with it at that hour. */
export function nightSwell(s: SwellSeries | null, from: number, to: number): Swell | null {
  let best: Swell | null = null;
  const [first, last] = [Math.floor(from / HOUR), Math.ceil(to / HOUR)];
  let known = 0;
  for (const [i, t] of (s?.time ?? []).entries()) {
    const m = s!.height[i] ?? null;
    if (t < first * HOUR || t > last * HOUR || m === null) continue;
    known++;
    if (!best || m > best.m) best = { m, t, period: s!.period[i] ?? null, dir: s!.dir[i] ?? null };
  }
  return best && { ...best, gap: known < last - first + 1 };
}
