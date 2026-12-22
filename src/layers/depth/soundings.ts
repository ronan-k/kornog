/** Which depths to write on the chart: in each patch of water the shallowest one, where it was given. */
import type { Box, DepthLevel, DepthStore } from './grid';

export interface Sounding {
  lat: number;
  lon: number;
  label: string;
}

/**
 * One sounding per patch of `cells` x `cells` points. Patches are fixed on the globe, so a figure
 * stays where it is while the map is moved. Rounded down: never deeper than the source says.
 */
export function pickSoundings(store: DepthStore, level: DepthLevel, box: Box, cells: number, isWater: (lat: number, lon: number) => boolean): Sounding[] {
  const best = new Map<string, { lat: number; lon: number; depth: number }>();
  for (const p of store.pointsIn(level, box)) {
    // Ground that dries is shown by its colour
    if (!(p.depth > 0)) continue;
    const key = `${Math.floor(p.col / cells)}/${Math.floor(p.row / cells)}`;
    const held = best.get(key);
    if (held && held.depth <= p.depth) continue;
    if (isWater(p.lat, p.lon)) best.set(key, p);
  }
  return [...best.values()].map((p) => ({ lat: p.lat, lon: p.lon, label: String(Math.floor(p.depth)) }));
}

/** Land this close on two opposite sides: about three points of the finest grid. */
const NARROWS_M = 350;
const AXES = [[0, 1], [1, 0], [Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]];

/**
 * Channels and rivers too narrow for the grid: its points there mix the bed with the banks, and can
 * give water over ground that dries. `isWater` answers undefined where the coast is not read yet.
 */
export function inNarrows(isWater: (lat: number, lon: number) => boolean | undefined, lat: number, lon: number): boolean {
  const perLat = 1 / 111_320;
  const perLon = perLat / Math.cos((lat * Math.PI) / 180);
  const landAlong = (n: number, e: number) => [1, 2, 3].some((k) => isWater(lat + (n * NARROWS_M * k * perLat) / 3, lon + (e * NARROWS_M * k * perLon) / 3) === false);
  return AXES.some(([n, e]) => landAlong(n, e) && landAlong(-n, -e));
}
