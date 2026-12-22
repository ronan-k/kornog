// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import type { BasemapRegionProvider } from '../../src/map/basemap';

const registered = vi.hoisted(() => ({ provider: null as BasemapRegionProvider | null }));

vi.mock('../../src/map/basemap', async (original) => ({
  ...(await original<typeof import('../../src/map/basemap')>()),
  setBasemapRegionProvider: (provider: BasemapRegionProvider) => (registered.provider = provider)
}));

const basemap = { tileTemplate: 't/{z}/{x}/{y}.pbf', maxZoom: 12, rasterMaxZoom: 6, attribution: 'a' };

/** A saved region covering the whole world, so that it is under any view. */
const saved = {
  id: 'r1',
  name: 'Partout',
  bbox: [-180, -90, 180, 90],
  createdAt: 1,
  savedAt: 1,
  windowHours: 48,
  layers: ['wind'],
  basemap,
  sources: [],
  places: [],
  progress: { basemap: { bytes: 1, done: 1, total: 1 }, weather: { bytes: 0, done: 0, total: 0 }, points: { bytes: 0, done: 0, total: 0 } },
  missing: [],
  complete: true,
  erased: false,
  persisted: false
};

describe('basemap provider of the app', () => {
  it('keeps the live basemap after one failed request and pins it after two', async () => {
    const items = new Map([['kornog.offline.v1', JSON.stringify({ regions: [saved] })]]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k)
    });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
    // No WebGL: the app boots without a map
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    document.body.innerHTML = '<div id="app"></div>';
    await import('../../src/main');
    const app = () => (window as unknown as { __kornog?: AppContext }).__kornog;
    await vi.waitFor(() => expect(registered.provider).not.toBeNull());
    const connectivity = app()!.connectivity!;

    connectivity.reportFailure();
    expect(registered.provider!()).toBeNull();
    connectivity.reportFailure();
    expect(registered.provider!()).toEqual(basemap);
  });
});
