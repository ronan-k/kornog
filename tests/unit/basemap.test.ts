import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';
import { COASTLINE, COAST_SOURCE, POLE_FADE, WEATHER_ANCHOR, loadBasemap, pinStyle, prepareStyle, setBasemapRegionProvider, setPoleFade } from '../../src/map/basemap';
import type { BasemapRecord } from '../../src/offline/regions';

const style = {
  version: 8,
  sources: { openmaptiles: { type: 'vector', url: 'x' } },
  layers: [
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' },
    { id: 'boundary_country', type: 'line', source: 'openmaptiles', 'source-layer': 'boundary' },
    { id: 'place_city', type: 'symbol', source: 'openmaptiles', 'source-layer': 'place' }
  ]
} as unknown as StyleSpecification;

const root = document.documentElement;
afterEach(() => {
  root.removeAttribute('style');
});

function paint(id: string, dark = false) {
  const out = prepareStyle(structuredClone(style), dark);
  return out.layers.find((l) => l.id === id)!.paint as Record<string, unknown>;
}

describe('basemap colours come from design tokens', () => {
  it('uses --map-coast for the coastline, --map-boundary for boundaries, --map-label and --map-halo for labels', () => {
    root.style.setProperty('--map-coast', 'rgb(1 2 3 / 0.5)');
    root.style.setProperty('--map-boundary', 'rgb(4 5 6 / 0.6)');
    root.style.setProperty('--map-label', '#123456');
    root.style.setProperty('--map-halo', 'rgb(9 9 9 / 0.8)');
    expect(paint('kornog-coastline')['line-color']).toBe('rgb(1 2 3 / 0.5)');
    expect(paint('boundary_country')['line-color']).toBe('rgb(4 5 6 / 0.6)');
    expect(paint('place_city')['text-color']).toBe('#123456');
    expect(paint('place_city')['text-halo-color']).toBe('rgb(9 9 9 / 0.8)');
  });

  it('does not depend on the dark flag: the tokens already switch with the theme', () => {
    root.style.setProperty('--map-coast', 'red');
    expect(paint('kornog-coastline', true)['line-color']).toBe(paint('kornog-coastline', false)['line-color']);
  });
});

describe('polar blend of the globe', () => {
  it('adds hidden cap-coloured rings above the weather anchor, rising toward the Mercator limit', () => {
    root.style.setProperty('--map-cap', '#c3d6e4');
    const out = prepareStyle(structuredClone(style));
    const ids = out.layers.map((l) => l.id);
    expect(ids.indexOf(POLE_FADE)).toBeGreaterThan(ids.indexOf(WEATHER_ANCHOR));
    const layer = out.layers.find((l) => l.id === POLE_FADE)!;
    expect(layer.layout?.visibility).toBe('none');
    expect((layer.paint as Record<string, unknown>)['fill-color']).toBe('#c3d6e4');
    const src = out.sources[POLE_FADE] as unknown as { data: { features: { properties: { a: number } }[] } };
    const a = src.data.features.map((f) => f.properties.a);
    expect([...a].sort((x, y) => x - y)).toEqual(a);
    expect(a[0]).toBeLessThan(0.05);
    expect(a[a.length - 1]).toBe(1);
  });

  it('is shown on the globe only', () => {
    const calls: string[] = [];
    const map = { getLayer: () => ({}), setLayoutProperty: (_id: string, _n: string, v: string) => calls.push(v) };
    setPoleFade(map, true);
    setPoleFade(map, false);
    expect(calls).toEqual(['visible', 'none']);
  });
});

describe('basemap pinned to an offline region', () => {
  const region: BasemapRecord = {
    tileTemplate: 'https://tiles.example/planet/20261220/{z}/{x}/{y}.pbf',
    maxZoom: 11,
    rasterMaxZoom: 6,
    attribution: 'Recorded attribution'
  };
  const live = {
    version: 8,
    sources: {
      openmaptiles: { type: 'vector', url: 'https://tiles.example/planet' },
      shaded: { type: 'raster', tiles: ['https://tiles.example/ne/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 8 }
    },
    layers: style.layers
  } as unknown as StyleSpecification;
  const pinnedVector = { type: 'vector', tiles: [region.tileTemplate], maxzoom: 11, attribution: 'Recorded attribution' };
  const stubFetch = () => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(live))));

  afterEach(() => {
    setBasemapRegionProvider();
    vi.unstubAllGlobals();
  });

  it('gives the vector source the region template, zoom and attribution instead of its url', () => {
    const out = pinStyle(live, region);
    expect(out.sources.openmaptiles).toEqual(pinnedVector);
    expect(out.sources.openmaptiles).not.toHaveProperty('url');
  });

  it('caps the raster source at its stored zoom without raising a lower one', () => {
    expect(pinStyle(live, region).sources.shaded).toMatchObject({ maxzoom: 6 });
    expect(pinStyle(live, { ...region, rasterMaxZoom: 10 }).sources.shaded).toMatchObject({ maxzoom: 8 });
  });

  it('does not mutate its input', () => {
    const input = structuredClone(live);
    pinStyle(input, region);
    expect(input).toEqual(live);
  });

  it('keeps the coastline layers on the vector source once prepared', () => {
    const out = prepareStyle(pinStyle(live, region));
    for (const id of [COASTLINE, `${COASTLINE}-casing`]) {
      expect(out.layers.find((l) => l.id === id)).toMatchObject({ source: 'openmaptiles' });
    }
    expect(out.sources.openmaptiles).toEqual(pinnedVector);
  });

  it('loads the style unchanged with the default provider, pinned with a region, and leaves the cache unpinned', async () => {
    stubFetch();
    const before = await loadBasemap(false);
    expect(before.sources.openmaptiles).toMatchObject(live.sources.openmaptiles);
    expect(before.sources.shaded).toEqual(live.sources.shaded);

    setBasemapRegionProvider(() => region);
    const pinned = await loadBasemap(false);
    expect(pinned.sources.openmaptiles).toEqual(pinnedVector);
    expect(pinned.sources.shaded).toMatchObject({ maxzoom: 6 });

    setBasemapRegionProvider();
    const after = await loadBasemap(false);
    expect(after).toEqual(before);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('leaves the style unchanged when the provider has no region', async () => {
    stubFetch();
    setBasemapRegionProvider(() => null);
    const out = await loadBasemap(true);
    expect(out.sources.openmaptiles).toMatchObject(live.sources.openmaptiles);
    expect(out.sources.shaded).toEqual(live.sources.shaded);
  });
});

describe('the basemap speaks French', () => {
  const symbols = { ...style, layers: [...style.layers, { id: 'label_road', type: 'symbol', source: 'openmaptiles', layout: { 'text-field': ['to-string', ['get', 'ref']] } }, { id: 'label_country', type: 'symbol', source: 'openmaptiles', layout: { 'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name']] } }] } as unknown as StyleSpecification;
  const field = (id: string) => JSON.stringify((prepareStyle(structuredClone(symbols)).layers.find((l) => l.id === id)!.layout as Record<string, unknown>)['text-field']);
  it('asks for French place names first, and leaves road numbers alone', () => {
    expect(field('label_country')).toMatch(/^\["coalesce",\["get","name:fr"\]/);
    expect(field('label_road')).toContain('"ref"');
  });
  it('credits the map data in French, but keeps the credits of a saved region', () => {
    const credits = (s: StyleSpecification) => (prepareStyle(s).sources.openmaptiles as { attribution?: string }).attribution!;
    expect(credits(structuredClone(style))).toMatch(/OpenFreeMap.*OpenMapTiles.*données.*OpenStreetMap/);
    const saved = structuredClone(style);
    (saved.sources.openmaptiles as { attribution?: string }).attribution = 'X';
    expect(credits(saved)).toBe('X');
  });
});

describe('the coast around zoom 6', () => {
  // The service cuts the sea in two along the middle of about twenty tiles of zoom 6 (a line off Bilbao, no shore there)
  const at = (l: { paint?: unknown }, z: number) => {
    const [, , before, from, inside, to, after] = (l.paint as { 'line-opacity': [string, unknown, number, number, number, number, number] })['line-opacity'];
    return z < from ? before : z < to ? inside : after;
  };
  it('is drawn from the tiles above, that have no such cut', () => {
    const out = prepareStyle(structuredClone(style));
    expect(out.sources[COAST_SOURCE]).toEqual({ ...(out.sources.openmaptiles as object), maxzoom: 5 });
    for (const id of [COASTLINE, `${COASTLINE}-casing`]) {
      const own = out.layers.find((l) => l.id === id)!;
      expect([5.9, 6, 6.9, 7].map((z) => at(own, z))).toEqual([1, 0, 0, 1]);
      expect(out.layers.find((l) => l.id === `${id}-6`)).toMatchObject({ source: COAST_SOURCE, minzoom: 6, maxzoom: 7 });
    }
  });
  it('stays on the tiles of a saved area that does not hold the ones above', () => {
    const saved = structuredClone(style);
    Object.assign(saved.sources.openmaptiles, { minzoom: 6 });
    const out = prepareStyle(saved);
    expect(out.sources[COAST_SOURCE]).toBeUndefined();
    expect(out.layers.filter((l) => l.id.endsWith('-6'))).toEqual([]);
    expect((out.layers.find((l) => l.id === COASTLINE)!.paint as Record<string, unknown>)['line-opacity']).toBeUndefined();
  });
});
