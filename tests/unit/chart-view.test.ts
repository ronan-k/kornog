import { describe, expect, it } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';
import { CHART_DEPTHS, CHART_SOUNDINGS, LAND_VEIL, SEAMARKS_ANCHOR, WEATHER_ANCHOR, prepareStyle, restyle, veilOpacity } from '../../src/map/basemap';
import { seamarksShown, showChartForNavigation } from '../../src/map/chart-view';
import { insideWater, tileFor } from '../../src/map/water-tiles';
import { getLayer, isChart, LAYERS, CATEGORY_ORDER } from '../../src/layers/registry';
import { DEFAULT_STATE, Store, type AppState } from '../../src/state/store';
import { decodeState, encodeState } from '../../src/state/url';

const style = {
  version: 8,
  sources: { openmaptiles: { type: 'vector', url: 'x' } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#eee' } },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' },
    { id: 'building', type: 'fill', source: 'openmaptiles', 'source-layer': 'building' },
    { id: 'highway_major_inner', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', paint: { 'line-color': '#fff' } },
    { id: 'water_name_point_label', type: 'symbol', source: 'openmaptiles', 'source-layer': 'water_name' },
    { id: 'label_town', type: 'symbol', source: 'openmaptiles', 'source-layer': 'place' }
  ]
} as unknown as StyleSpecification;
const root = document.documentElement;
const prepared = (chart: boolean) => prepareStyle(structuredClone(style), false, { chart });
const layerOf = (s: StyleSpecification, id: string) => s.layers.find((l) => l.id === id)! as { paint: Record<string, unknown>; layout?: Record<string, unknown> };
const visible = (s: StyleSpecification, id: string) => layerOf(s, id).layout?.visibility !== 'none';

describe('chart basemap', () => {
  it('paints land and water from the chart colours', () => {
    root.style.setProperty('--chart-land', '#f1e2b6');
    root.style.setProperty('--chart-water', '#d2e1ea');
    const s = prepared(true);
    expect(layerOf(s, 'background').paint['background-color']).toBe('#f1e2b6');
    expect(layerOf(s, 'water').paint['fill-color']).toBe('#d2e1ea');
    root.removeAttribute('style');
  });

  it('shows depths and soundings on the chart, the land veil under the weather only', () => {
    const chart = prepared(true);
    const weather = prepared(false);
    for (const id of [CHART_DEPTHS, CHART_SOUNDINGS]) expect([visible(chart, id), visible(weather, id)]).toEqual([true, false]);
    expect([visible(chart, LAND_VEIL), visible(weather, LAND_VEIL)]).toEqual([false, true]);
    expect(visible(prepareStyle(structuredClone(style), false, { chart: true, depths: false }), CHART_DEPTHS)).toBe(false);
  });

  it('keeps the veil under the coastline and leaves the seamarks above every label', () => {
    const ids = prepared(false).layers.map((l) => l.id);
    expect(ids.indexOf(LAND_VEIL)).toBeLessThan(ids.indexOf(WEATHER_ANCHOR));
    expect(ids.indexOf(CHART_DEPTHS)).toBeGreaterThan(ids.indexOf('water'));
    expect(ids.at(-1)).toBe(SEAMARKS_ANCHOR);
  });

  it('veils the land at every zoom of the weather views, lightly on wide ones', () => {
    const veil = layerOf(prepared(false), LAND_VEIL) as unknown as { minzoom?: number; paint: Record<string, unknown> };
    expect(veil.minzoom).toBeUndefined();
    expect(veil.paint['raster-opacity']).toEqual(['interpolate', ['linear'], ['zoom'], 10, 0.6, 11.5, 0.86]);
  });

  it('veils rain and temperature less on wide views, as much close in', () => {
    expect(veilOpacity(true)).toEqual(['interpolate', ['linear'], ['zoom'], 10, 0.3, 11.5, 0.86]);
  });

  it('has the same layers in the same order in both views, so that a switch only repaints', () => {
    expect(prepared(true).layers.map((l) => l.id)).toEqual(prepared(false).layers.map((l) => l.id));
  });

  it('gives land another colour than the sea in the weather views too, before any field is drawn', () => {
    root.style.setProperty('--map-land', '#ece8dd');
    root.style.setProperty('--map-cap', '#c3d6e4');
    const bg = layerOf(prepared(false), 'background').paint['background-color'];
    // Far out the background is the polar cap of the globe; closer it is only ever seen as land
    expect(bg).toEqual(['interpolate', ['linear'], ['zoom'], 4, '#c3d6e4', 5, '#ece8dd']);
    root.removeAttribute('style');
  });

  it('drops the wood pattern of the dark style, which would hide the chart colour', () => {
    const s = structuredClone(style);
    s.layers.splice(1, 0, { id: 'landcover_wood', type: 'fill', source: 'openmaptiles', 'source-layer': 'landcover', paint: { 'fill-pattern': 'wood-pattern' } });
    const paint = layerOf(prepareStyle(s, true, { chart: true }), 'landcover_wood').paint;
    expect('fill-pattern' in paint).toBe(false);
  });

  it('switches a map in place, touching only what differs', () => {
    const from = prepared(false);
    const to = prepared(true);
    const calls: [string, string, unknown][] = [];
    const map = {
      getLayer: (id: string) => (id === 'label_town' ? undefined : {}),
      setPaintProperty: (id: string, k: string, v: unknown) => void calls.push([id, k, v]),
      setLayoutProperty: (id: string, k: string, v: unknown) => void calls.push([id, k, v]),
      setLayerZoomRange: () => undefined
    };
    restyle(map, from, to);
    expect(calls).toContainEqual([CHART_DEPTHS, 'visibility', 'visible']);
    expect(calls).toContainEqual([LAND_VEIL, 'visibility', 'none']);
    expect(calls.some(([id]) => id === 'label_town')).toBe(false);
    calls.length = 0;
    restyle(map, to, to);
    expect(calls).toEqual([]);
  });
});

describe('chart view in the layer list and the link', () => {
  it('comes first, and is not a weather layer', () => {
    expect(CATEGORY_ORDER[0]).toBe('chart');
    expect(LAYERS[0].id).toBe('chart');
    expect(isChart('chart')).toBe(true);
    expect(isChart('wind')).toBe(false);
    expect(getLayer('chart')!.label).toBe('Carte');
  });

  const roundTrip = (patch: Partial<AppState>) => decodeState(encodeState({ ...DEFAULT_STATE, ...patch }));
  it('survives a share, with its own seamark and depth choices', () => {
    const on = roundTrip({ layer: 'chart' });
    expect(on.invalid).toEqual([]);
    expect(on.state).toMatchObject({ layer: 'chart', chartSeamarks: true, depths: true });
    expect(roundTrip({ layer: 'chart', chartSeamarks: false, depths: false, arrows: true }).state).toMatchObject({ chartSeamarks: false, depths: false, arrows: true });
  });

  it('reads old links as before', () => {
    const { state, invalid } = decodeState('?couche=gust&modele=ecmwf_ifs&c=47.5,-3,9&balises=1');
    expect(invalid).toEqual([]);
    expect(state).toMatchObject({ layer: 'gust', seamarks: true });
    expect(decodeState('?couche=wind').state.seamarks).toBe(true);
  });

  it('shows seamarks by default in every view, each with its own switch', () => {
    expect(seamarksShown({ ...DEFAULT_STATE, layer: 'chart' })).toBe(true);
    expect(seamarksShown({ ...DEFAULT_STATE, layer: 'wind' })).toBe(true);
    expect(seamarksShown({ ...DEFAULT_STATE, layer: 'wind', seamarks: false })).toBe(false);
    expect(seamarksShown({ ...DEFAULT_STATE, layer: 'chart', chartSeamarks: false })).toBe(false);
  });
});

describe('chart during navigation', () => {
  it('opens the chart, then gives the former layer and level back', () => {
    const store = new Store({ ...DEFAULT_STATE, layer: 'temp', level: '850hPa' });
    const restore = showChartForNavigation({ store });
    expect(store.get().layer).toBe('chart');
    restore();
    expect(store.get()).toMatchObject({ layer: 'temp', level: '850hPa' });
  });
  it('leaves alone a layer the skipper chose meanwhile, and a chart that was already open', () => {
    const store = new Store({ ...DEFAULT_STATE, layer: 'wind' });
    const restore = showChartForNavigation({ store });
    store.update({ layer: 'waves' });
    restore();
    expect(store.get().layer).toBe('waves');
    const chart = new Store({ ...DEFAULT_STATE, layer: 'chart' });
    showChartForNavigation({ store: chart })();
    expect(chart.get().layer).toBe('chart');
  });
  it('restores once only', () => {
    const store = new Store({ ...DEFAULT_STATE, layer: 'wind' });
    const restore = showChartForNavigation({ store });
    restore();
    store.update({ layer: 'chart' });
    restore();
    expect(store.get().layer).toBe('chart');
  });
});

describe('water of a tile', () => {
  it('reads a deeper tile from the part of the deepest one that holds it', () => {
    expect(tileFor(12, 100, 200, 14)).toEqual({ z: 12, x: 100, y: 200, scale: 1, dx: 0, dy: 0 });
    // One level past the last: the south-east quarter of the parent, twice as large
    expect(tileFor(15, 201, 401, 14)).toEqual({ z: 14, x: 100, y: 200, scale: 2, dx: 1, dy: 1 });
  });
  it('knows a lake from the island in it', () => {
    const ring = (a: number, b: number) => new Float32Array([a, a, b, a, b, b, a, b]);
    const shapes = [[ring(0.1, 0.9), ring(0.4, 0.6)]];
    expect(insideWater(shapes, 0.2, 0.2)).toBe(true);
    expect(insideWater(shapes, 0.5, 0.5)).toBe(false);
    expect(insideWater(shapes, 0.95, 0.5)).toBe(false);
  });
});

describe('chart shared by navigation and racing', () => {
  it('gives the weather layer back only when the last of the two has left', () => {
    const store = new Store({ ...DEFAULT_STATE, layer: 'temp' });
    const leaveNav = showChartForNavigation({ store });
    const leaveRace = showChartForNavigation({ store });
    leaveNav();
    leaveNav();
    expect(store.get().layer).toBe('chart');
    leaveRace();
    expect(store.get().layer).toBe('temp');
  });
});
