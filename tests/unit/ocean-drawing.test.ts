import { describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { boundsOf, densify, haversine, unrolled } from '../../src/tools/geo';
import { Waypoints } from '../../src/tools/measure';
import { RoutingOverlay } from '../../src/tools/routing/overlay';
import { buildGpx } from '../../src/tools/routing/plan';

const PANAMA = { lat: 7.1, lon: -79.9 };
const AUCKLAND = { lat: -36.84, lon: 174.78 };
const jumps = (coords: number[][]) => coords.slice(1).filter(([lon], i) => Math.abs(lon - coords[i][0]) > 180).length;

/** The part of a map the drawing uses. */
function fakeMap() {
  const data = new Map<string, GeoJSON.FeatureCollection>();
  const layers = new Set<string>();
  const map = {
    on: vi.fn(),
    off: vi.fn(),
    getCanvas: () => ({ style: {} }),
    getSource: (id: string) => (data.has(id) ? { setData: (d: GeoJSON.FeatureCollection) => data.set(id, d) } : undefined),
    addSource: (id: string, s: { data: GeoJSON.FeatureCollection }) => data.set(id, s.data),
    getLayer: (id: string) => layers.has(id),
    addLayer: (l: { id: string }) => layers.add(l.id),
    setPaintProperty: vi.fn()
  };
  const line = (id: string) => (data.get(id)!.features[0].geometry as GeoJSON.LineString).coordinates;
  return { map: map as unknown as MapLibreMap, line };
}

describe('a line across the 180th meridian', () => {
  it('goes on past it instead of coming back round the world', () => {
    expect(unrolled([{ lat: 0, lon: 170 }, { lat: 0, lon: -170 }, { lat: 0, lon: 175 }]).map((p) => p.lon)).toEqual([170, 190, 175]);
    expect(unrolled([PANAMA, AUCKLAND])[1].lon).toBeCloseTo(-185.22);
  });
  it('is drawn in one piece, close to the great circle', () => {
    const line = densify([PANAMA, AUCKLAND]);
    expect(jumps(line.map((p) => [p.lon, p.lat]))).toBe(0);
    expect(line[line.length - 1].lon).toBeCloseTo(-185.22);
    expect(Math.max(...line.slice(1).map((p, i) => haversine(line[i], p)))).toBeLessThan(110);
  });
  it('is framed on the side it crosses', () => {
    const [[west, south], [east, north]] = boundsOf([PANAMA, AUCKLAND]);
    expect([west, south, east, north].map((v) => Math.round(v))).toEqual([-185, -37, -80, 7]);
  });
  it('keeps its shape for the way round, the user’s legs and the optimised route', () => {
    const { map, line } = fakeMap();
    const wp = new Waypoints(map, 'route', () => {});
    wp.points = [PANAMA, AUCKLAND];
    wp.render();
    expect(jumps(line('tool-route-line'))).toBe(0);
    const overlay = new RoutingOverlay(map);
    overlay.setWay({ points: [PANAMA, { lat: -30, lon: -150 }, AUCKLAND], added: [] });
    overlay.set([PANAMA, AUCKLAND], [], PANAMA);
    overlay.highlight(PANAMA, AUCKLAND);
    for (const id of ['tool-route-way', 'tool-route-opt', 'tool-route-hl']) expect(jumps(line(id)), id).toBe(0);
  });
  it('is exported with longitudes every plotter reads', () => {
    const gpx = buildGpx({ name: 'r', points: [PANAMA, AUCKLAND] });
    expect(gpx).toContain('lon="174.78');
  });
});

describe('a short line', () => {
  it('is drawn as before', () => {
    const a = { lat: 47, lon: -3 };
    const b = { lat: 47.2, lon: -3.4 };
    expect(densify([a, b])).toHaveLength(33);
    expect(densify([a, b], 4)).toHaveLength(5);
  });
});
