import { afterEach, describe, expect, it } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';
import { prepareStyle } from '../../src/map/basemap';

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
