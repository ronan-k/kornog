import { describe, expect, it, vi } from 'vitest';
import { COAST_SOURCE } from '../../src/map/basemap';
import { watchBasemapTiles } from '../../src/map/tile-fallback';

function fakeMap(withUpdate = true) {
  const listeners: ((event: unknown) => void)[] = [];
  const update = vi.fn();
  const map = {
    on: (_type: never, listener: never) => listeners.push(listener),
    getSource: (id: string) => (id === 'openmaptiles' || id === COAST_SOURCE ? { type: 'vector' } : id === 'kornog-depth' ? { type: 'raster' } : undefined),
    ...(withUpdate ? { _update: update } : {})
  };
  const tile = (state: string, sourceId = 'openmaptiles') => ({ sourceId, tile: { state, tileID: { canonical: { z: 10, x: 502, y: 358 } } } });
  // Both listeners get every event, as on a map
  return { map, update, fire: (event: unknown) => listeners.forEach((l) => l(event)), tile };
}

describe('watchBasemapTiles', () => {
  it('has the sources looked at again when a basemap tile fails, so that its parent is asked for', () => {
    const { map, update, fire, tile } = fakeMap();
    const watch = watchBasemapTiles(map);
    fire(tile('errored'));
    // Raised as an error and, for a tile the server does not have, as data too
    expect(update).toHaveBeenCalled();
    expect(update.mock.contexts[0]).toBe(map);
    expect(watch.feed.failures()).toEqual([{ z: 10, x: 502, y: 358 }]);
    expect(watch.sourceId()).toBe('openmaptiles');
  });

  it('leaves alone the errors without a tile, and the tiles painted in the browser', () => {
    const { map, update, fire, tile } = fakeMap();
    const watch = watchBasemapTiles(map);
    fire({ error: new Error('style') });
    fire(null);
    fire(tile('errored', 'kornog-depth'));
    fire(tile('errored', 'gone'));
    expect(update).not.toHaveBeenCalled();
    expect(watch.feed.empty).toBe(true);
  });

  it('never takes the shallow copy that draws the coast around zoom 6 for the basemap', () => {
    const { map, fire, tile } = fakeMap();
    const watch = watchBasemapTiles(map);
    fire(tile('loaded'));
    fire(tile('loaded', COAST_SOURCE));
    expect(watch.sourceId()).toBe('openmaptiles');
  });

  it('tells its listeners once per change, and a load clears a failure', () => {
    const { map, fire, tile } = fakeMap();
    const watch = watchBasemapTiles(map);
    const told = vi.fn();
    const stop = watch.subscribe(told);
    fire(tile('errored'));
    const afterFailure = told.mock.calls.length;
    expect(afterFailure).toBeGreaterThan(0);
    fire(tile('loading'));
    expect(told).toHaveBeenCalledTimes(afterFailure);
    fire(tile('loaded'));
    expect(told.mock.calls.length).toBeGreaterThan(afterFailure);
    expect(watch.feed.hasFailures).toBe(false);
    stop();
    fire(tile('errored'));
    expect(told.mock.calls.length).toBe(afterFailure + 1);
  });

  it('gives the same watch for the same map, and works on a map without the update method', () => {
    const { map, fire, tile } = fakeMap(false);
    const watch = watchBasemapTiles(map);
    expect(watchBasemapTiles(map)).toBe(watch);
    expect(() => fire(tile('errored'))).not.toThrow();
    expect(watch.feed.hasFailures).toBe(true);
  });
});
