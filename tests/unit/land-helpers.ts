import type { LatLon } from '../../src/tools/geo';
import { createGrid, LAND, pointOf, WATER, type LandGrid } from '../../src/tools/routing/land-grid';

/** A synthetic mask: `isLand` is asked at the centre of every cell. About 100 m a cell by default. */
export function syntheticGrid(bbox: { south: number; west: number; north: number; east: number }, isLand: (p: LatLon) => boolean, world = 2 ** 18): LandGrid {
  const g = createGrid(bbox, world);
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) g.cells[y * g.w + x] = isLand(pointOf(g, x + 0.5, y + 0.5)) ? LAND : WATER;
  return g;
}

export const BOX = { south: 47, west: -4, north: 47.4, east: -3.4 };
export const box = (s: number, w: number, n: number, e: number) => (p: LatLon) => p.lat > s && p.lat < n && p.lon > w && p.lon < e;
/** A cape hanging from the north edge down to 47.1. */
export const headland = box(47.1, -3.72, 48, -3.68);
/** A pocket open to the west: a boat inside it that aims east is trapped. */
export const bayTrap = (p: LatLon) => box(47.1, -3.72, 47.3, -3.7)(p) || box(47.28, -3.9, 47.3, -3.7)(p) || box(47.1, -3.9, 47.12, -3.7)(p);
export const island = box(47.15, -3.75, 47.25, -3.65);
/** A wall right across, with one gap about 400 m wide. */
export const strait = (p: LatLon) => box(0, -3.71, 90, -3.69)(p) && !box(47.3, -4, 47.3036, 0)(p);
