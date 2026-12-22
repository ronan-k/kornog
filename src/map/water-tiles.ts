/**
 * The water polygons under a map tile, read from the basemap's own vector tiles, so that what is
 * painted "on water" or "on land" stops exactly at the coastline drawn on the map.
 */
import { findTileSource, tileReader, type TileSource, type WaterShapes } from '../tools/routing/land-tiles';

type TileMap = Parameters<typeof findTileSource>[0];

export interface WaterTile {
  shapes: WaterShapes;
  /** The wanted tile is the part of the read one starting at (dx, dy), `scale` times larger. */
  scale: number;
  dx: number;
  dy: number;
}

let map: TileMap = null;
/** The map whose vector source is read: its copy works offline over a saved region. */
export function setWaterMap(m: TileMap): void {
  map = m;
}

/** Tile to read for a wanted one: itself, or the deepest ancestor there is. */
export function tileFor(z: number, x: number, y: number, maxZoom: number) {
  const up = Math.max(0, z - maxZoom);
  const scale = 2 ** up;
  return { z: z - up, x: Math.floor(x / scale), y: Math.floor(y / scale), scale, dx: x % scale, dy: y % scale };
}

/** null when the tile cannot be read. */
export async function readWater(z: number, x: number, y: number, signal?: AbortSignal): Promise<WaterTile | null> {
  const source: TileSource = await findTileSource(map, signal);
  const t = tileFor(z, x, y, source.maxZoom);
  const shapes = await tileReader(source)(t.z, t.x, t.y, signal);
  return shapes && { shapes, scale: t.scale, dx: t.dx, dy: t.dy };
}

/** Whether a place of a tile (0 to 1 both ways) is in one of its water bodies, islands excluded. */
export function insideWater(shapes: WaterShapes, x: number, y: number): boolean {
  return shapes.some((rings) => {
    let inside = false;
    for (const r of rings)
      for (let i = 0, k = r.length - 2; i < r.length; k = i, i += 2) {
        if (r[i + 1] > y !== r[k + 1] > y && x < ((r[k] - r[i]) * (y - r[i + 1])) / (r[k + 1] - r[i + 1]) + r[i]) inside = !inside;
      }
    return inside;
  });
}

/** Whether a place is on water; false when the coast there cannot be read. */
export async function isOverWater(lat: number, lon: number): Promise<boolean> {
  const z = 13;
  const s = Math.sin((lat * Math.PI) / 180);
  const x = ((lon + 180) / 360) * 2 ** z;
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z;
  const t = await readWater(z, Math.floor(x), Math.floor(y));
  return t !== null && insideWater(t.shapes, ((x % 1) + t.dx) / t.scale, ((y % 1) + t.dy) / t.scale);
}
