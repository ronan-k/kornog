import { afterEach, describe, expect, it } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';
import { POLE_FADE, WEATHER_ANCHOR, prepareStyle, setPoleFade } from '../../src/map/basemap';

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
