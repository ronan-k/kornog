import { describe, expect, it } from 'vitest';
import { bearing, destination, haversine, type LatLon } from '../../src/tools/geo';
import { mercX, mercY } from '../../src/tools/routing/land-grid';
import { routeByWater } from '../../src/tools/routing/land-tiles';

const source = { template: 'x/{z}/{x}/{y}', maxZoom: 14 };

/** Open sea everywhere, with an islet drawn only from a zoom up; every tile asked for is noted. */
function sea(reads: Set<string>, islet?: { at: LatLon; half: number; minZ: number }) {
  return async (z: number, x: number, y: number) => {
    reads.add(`${z}/${x}/${y}`);
    const n = 2 ** z;
    const rings = [Float32Array.from([-0.1, -0.1, 1.1, -0.1, 1.1, 1.1, -0.1, 1.1])];
    if (islet && z >= islet.minZ) {
      const { at, half } = islet;
      const corners = [[-half, -half], [half, -half], [half, half], [-half, half]];
      rings.push(Float32Array.from(corners.flatMap(([dLat, dLon]) => [mercX(at.lon + dLon, n) - x, mercY(at.lat + dLat, n) - y])));
    }
    return [rings];
  };
}

const legs = Array.from({ length: 6 }, (_, k) => ({ a: { lat: 46 + k * 0.05, lon: -7 }, b: { lat: 47.5 + k * 0.09, lon: -4 + k * 0.02 } }));

/** Longest stretch of the leg in tiles never read: its middle, or null. */
function unreadMiddle(a: LatLon, b: LatLon, z: number, reads: Set<string>): LatLon | null {
  const d = haversine(a, b);
  const brg = bearing(a, b);
  const runs = new Map<string, LatLon[]>();
  for (let km = 0; km <= d; km += 0.05) {
    const p = destination(a, brg, km);
    const key = `${z}/${Math.floor(mercX(p.lon, 2 ** z))}/${Math.floor(mercY(p.lat, 2 ** z))}`;
    if (!reads.has(key)) runs.set(key, [...(runs.get(key) ?? []), p]);
  }
  const longest = [...runs.values()].sort((p, q) => q.length - p.length)[0];
  return longest ? longest[longest.length >> 1] : null;
}

describe('coast tiles along a path', () => {
  it('reads every fine tile the path crosses, clipped corners included', async () => {
    for (const { a, b } of legs) {
      const reads = new Set<string>();
      const r = await routeByWater([a, b], source, { readTile: sea(reads) });
      if (!r.ok) throw new Error('no route over open sea');
      expect(unreadMiddle(a, b, r.fineZoom, reads)).toBeNull();
    }
  }, 30_000);

  it('goes round an islet that only the fine tiles show', async () => {
    const [{ a, b }] = legs;
    const at = destination(a, bearing(a, b), haversine(a, b) * 0.37);
    const half = 0.0012;
    const r = await routeByWater([a, b], source, { readTile: sea(new Set(), { at, half, minZ: 12 }) });
    if (!r.ok) throw new Error('no route round an islet');
    expect(r.path.length).toBeGreaterThan(2);
  }, 30_000);
});
