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
