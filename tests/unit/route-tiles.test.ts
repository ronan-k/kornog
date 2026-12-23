// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MAX_ROUTE_TILES, routeBox, routeKey, routePlaces, routeTiles } from '../../src/offline/route-pack';
import { planMask } from '../../src/tools/routing/land-tiles';
import type { LatLon } from '../../src/tools/geo';

const BREST: LatLon = { lat: 48.38, lon: -4.49 };
const CAMARET: LatLon = { lat: 48.28, lon: -4.6 };
const SCILLY: LatLon = { lat: 49.9, lon: -6.3 };
const PORTO: LatLon = { lat: 41.15, lon: -8.8 };
const name = (t: { z: number; x: number; y: number }) => `${t.z}/${t.x}/${t.y}`;
const under = (p: LatLon, z: number) => {
  const n = 2 ** z;
  const y = ((1 - Math.asinh(Math.tan((p.lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  return `${z}/${Math.floor(((p.lon + 180) / 360) * n)}/${Math.floor(y)}`;
};

describe('the tiles around a route', () => {
  it('holds the deepest zoom all along a day’s passage, and what the check of the coast reads', () => {
    const track = [BREST, { lat: 48.32, lon: -4.62 }, CAMARET];
    const { tiles, maxZoom } = routeTiles(track);
    const held = new Set(tiles.map(name));
    expect(maxZoom).toBe(14);
    for (const p of track) for (let z = 0; z <= 14; z++) expect(held).toContain(under(p, z));
    for (const t of planMask(track, 14).tiles) expect(held).toContain(name(t));
    expect(held.size).toBe(tiles.length);
    expect(tiles.length).toBeLessThan(400);
  });

  it('goes less deep on a long passage, never over the bound', () => {
    const channel = routeTiles([BREST, SCILLY]);
    expect(channel.tiles.length).toBeLessThanOrEqual(MAX_ROUTE_TILES);
    expect(channel.maxZoom).toBeGreaterThanOrEqual(12);
    const biscay = routeTiles([BREST, PORTO]);
    expect(biscay.tiles.length).toBeLessThanOrEqual(MAX_ROUTE_TILES);
    expect(biscay.maxZoom).toBeLessThan(channel.maxZoom);
    expect(biscay.maxZoom).toBeGreaterThanOrEqual(9);
    // Whole at the depth it claims
    expect(biscay.tiles.map(name)).toContain(under({ lat: PORTO.lat, lon: PORTO.lon }, biscay.maxZoom));
  });

  it('knows a route by its points, whatever object holds them', () => {
    expect(routeKey([BREST, CAMARET])).toBe(routeKey([{ ...BREST }, { lat: 48.28000001, lon: -4.6 }]));
    expect(routeKey([BREST, CAMARET])).not.toBe(routeKey([CAMARET, BREST]));
    expect(routeKey([BREST, CAMARET])).toMatch(/^route-[\w-]+$/);
    const [w, s, e, n] = routeBox([BREST, CAMARET]);
    expect(w < CAMARET.lon && s < CAMARET.lat && e > BREST.lon && n > BREST.lat).toBe(true);
  });

  it('takes the forecast of twelve places at most, from one end to the other', () => {
    const places = routePlaces([BREST, { lat: 49, lon: -5.5 }, SCILLY]);
    expect(places.length).toBe(12);
    expect(places[0]).toMatchObject({ lat: 48.4, lon: -4.5 });
    expect(places[11]).toMatchObject({ lat: 49.9, lon: -6.3 });
    expect(routePlaces([BREST, CAMARET]).length).toBeLessThan(6);
  });
});
