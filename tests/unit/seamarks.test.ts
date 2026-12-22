import { describe, expect, it } from 'vitest';
import { SEAMARKS_LAYER, SEAMARKS_SOURCE, SEAMARKS_TILES, SeamarksOverlay, seamarkLayer, seamarkSource } from '../../src/layers/seamarks';

/** A map reduced to the calls the overlay makes, remembering what is on it and in which order. */
function fakeMap(anchor = true) {
  const sources = new Map<string, unknown>();
  const layers: { id: string; before?: string }[] = [];
  const map = {
    getSource: (id: string) => sources.get(id),
    getLayer: (id: string) => (id === 'anchor' ? (anchor ? {} : undefined) : layers.find((l) => l.id === id)),
    addSource: (id: string, spec: unknown) => void sources.set(id, spec),
    addLayer: (spec: { id: string }, before?: string) => void layers.push({ id: spec.id, before }),
    removeLayer: (id: string) => void layers.splice(layers.findIndex((l) => l.id === id), 1),
    removeSource: (id: string) => void sources.delete(id),
    moveLayer: (id: string, before?: string) => {
      const i = layers.findIndex((l) => l.id === id);
      const [l] = layers.splice(i, 1);
      layers.push({ ...l, before });
    }
  };
  return { map: map as unknown as ConstructorParameters<typeof SeamarksOverlay>[0], sources, layers };
}

describe('OpenSeaMap seamarks specs', () => {
  it('uses the OpenSeaMap seamark tiles, capped at zoom 18, with attribution', () => {
    const s = seamarkSource();
    expect(s.type).toBe('raster');
    // Drawn here, over a pale edge that keeps black marks readable on dark water
    expect(s.tiles).toEqual(['kornog-seamarks://light/{z}/{x}/{y}']);
    expect(seamarkSource(true).tiles).toEqual(['kornog-seamarks://dark/{z}/{x}/{y}']);
    expect(SEAMARKS_TILES).toBe('https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png');
    expect(s.maxzoom).toBe(18);
    expect(s.attribution).toContain('OpenSeaMap contributors');
  });

  it('shows the layer from zoom 9 only', () => {
    const l = seamarkLayer();
    expect(l).toMatchObject({ id: SEAMARKS_LAYER, type: 'raster', source: SEAMARKS_SOURCE, minzoom: 9 });
  });
});

describe('SeamarksOverlay', () => {
  it('adds the source and layer below the anchor when switched on, and removes both when off', () => {
    const { map, sources, layers } = fakeMap();
    const o = new SeamarksOverlay(map, 'anchor');
    o.set(true);
    expect(sources.has(SEAMARKS_SOURCE)).toBe(true);
    expect(layers).toEqual([{ id: SEAMARKS_LAYER, before: 'anchor' }]);
    o.set(false);
    expect(sources.size).toBe(0);
    expect(layers).toEqual([]);
  });

  it('does not add twice', () => {
    const { map, layers } = fakeMap();
    const o = new SeamarksOverlay(map, 'anchor');
    o.set(true);
    o.set(true);
    expect(layers).toHaveLength(1);
  });

  it('puts the overlay back on top of the weather after a basemap swap dropped it', () => {
    const { map, sources, layers } = fakeMap();
    const o = new SeamarksOverlay(map, 'anchor');
    o.set(true);
    // setStyle() wipes everything the old style held
    sources.clear();
    layers.length = 0;
    o.rebuild();
    expect(sources.has(SEAMARKS_SOURCE)).toBe(true);
    expect(layers).toEqual([{ id: SEAMARKS_LAYER, before: 'anchor' }]);
  });

  it('rebuild does nothing while the overlay is off', () => {
    const { map, layers } = fakeMap();
    const o = new SeamarksOverlay(map, 'anchor');
    o.rebuild();
    expect(layers).toEqual([]);
  });

  it('keeps the overlay below the anchor when weather layers were added after it', () => {
    const { map, layers } = fakeMap();
    const o = new SeamarksOverlay(map, 'anchor');
    o.set(true);
    o.rebuild();
    expect(layers.at(-1)).toEqual({ id: SEAMARKS_LAYER, before: 'anchor' });
  });
});
