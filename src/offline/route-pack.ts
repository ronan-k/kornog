/**
 * What a route takes along to be sailed without a network, pure core: the chart tiles around its
 * track and the places whose forecast goes with it. The pack is a region like the others (same
 * caches, same index, same downloader), cut along a line instead of a rectangle.
 */
import { pathLength, samplePolyline, type LatLon } from '../tools/geo';
import { planMask, tilesAlong } from '../tools/routing/land-tiles';
import { quantisePlace } from '../ui/cockpit-data';
import { rasterTiles, REGION_LIMITS, regionTiles, type RegionBBox, type Tile } from './regions';

/**
 * Tiles of one route, relief pictures included: a third of what the tile service allows for an
 * offline download (REGION_LIMITS.maxTiles), 5 to 20 MB. A day's coastal passage takes 150 to 400.
 */
export const MAX_ROUTE_TILES = 1_000;
/**
 * Older routes are removed when a new one is kept. Five: the legs of a long weekend, or out and back
 * with a plan B. A coastal passage weighs 5 to 8 MB and the heaviest route 20, so 25 to 100 MB in
 * all, of the 500 the regions may take (REGION_LIMITS.maxAllRegionsBytes).
 */
export const KEPT_ROUTES = 5;
/** Everything in the box of the route up to this zoom: what is around, seen from far. */
const OVERVIEW_ZOOM = 8;
/** Water kept on each side of the track, km, by zoom: a detour at sea, then the marks passed close to. */
const MARGIN_KM: Record<number, number> = { 9: 15, 10: 10, 11: 6, 12: 4, 13: 2, 14: 1 };
const BOX_MARGIN_DEG = 0.1;

/** One forecast request of the plan, and what it costs of the free quota. */
export interface Answer {
  url: string;
  cost: number;
}

export function routeBox(track: readonly LatLon[]): RegionBBox {
  const lats = track.map((p) => p.lat);
  const lons = track.map((p) => p.lon);
  return [Math.min(...lons) - BOX_MARGIN_DEG, Math.min(...lats) - BOX_MARGIN_DEG, Math.max(...lons) + BOX_MARGIN_DEG, Math.max(...lats) + BOX_MARGIN_DEG];
}

/** The vector tiles, coarse to fine, and the deepest zoom held all along the track. */
export function routeTiles(track: readonly LatLon[]): { tiles: Tile[]; maxZoom: number } {
  const path = [...track];
  const box = routeBox(path);
  const held = new Map<string, Tile>();
  const add = (list: readonly Tile[]) => list.forEach((t) => held.set(`${t.z}/${t.x}/${t.y}`, t));
  add(regionTiles(box, OVERVIEW_ZOOM));
  // What the route tool reads to check the coast again, once at sea
  add(planMask(path, REGION_LIMITS.maxZoom).tiles);
  const room = MAX_ROUTE_TILES - rasterTiles(box, OVERVIEW_ZOOM).length;
  let maxZoom = OVERVIEW_ZOOM;
  for (let z = OVERVIEW_ZOOM + 1; z <= REGION_LIMITS.maxZoom; z++) {
    const more = tilesAlong(path, z, MARGIN_KM[z]).filter((t) => !held.has(`${t.z}/${t.x}/${t.y}`));
    if (held.size + more.length > room) break;
    add(more);
    maxZoom = z;
  }
  return { tiles: [...held.values()].filter((t) => t.z <= maxZoom).sort((a, b) => a.z - b.z), maxZoom };
}

/** The places of the boat's forecast under way, evenly along the track, on the grid the navigation asks. */
export function routePlaces(track: readonly LatLon[]): { name: string; lat: number; lon: number }[] {
  const line = samplePolyline([...track], pathLength([...track]) / (REGION_LIMITS.maxPlaces - 1));
  const chosen = new Map<string, { name: string; lat: number; lon: number }>();
  for (const p of line.slice(0, REGION_LIMITS.maxPlaces)) {
    const q = quantisePlace(p.lat, p.lon);
    chosen.set(`${q.lat},${q.lon}`, { name: '', ...q });
  }
  return [...chosen.values()];
}

/** The same route gives the same name to its cache: kept again, it is renewed rather than doubled. */
export function routeKey(track: readonly LatLon[]): string {
  let hash = 0xcbf29ce484222325n;
  for (const c of track.map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';')) hash = BigInt.asUintN(64, (hash ^ BigInt(c.charCodeAt(0))) * 0x100000001b3n);
  return `route-${hash.toString(36)}`;
}
