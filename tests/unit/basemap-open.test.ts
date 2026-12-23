import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';

// The map opens without waiting for the basemap service: a plain style of our own first, the real one when it comes.

const STYLE = { version: 8, sources: { openmaptiles: { type: 'vector', url: 'x' } }, layers: [{ id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' }, { id: 'label_city', type: 'symbol', source: 'openmaptiles', 'source-layer': 'place' }] };
const after = (ms: number) => (_url: string, o?: RequestInit) =>
  new Promise<Response>((yes, no) => {
    const t = setTimeout(() => yes(new Response(JSON.stringify(STYLE))), ms);
    o?.signal?.addEventListener('abort', () => (clearTimeout(t), no(o.signal!.reason)));
  });
const never = after(1e9);
const ids = (s: StyleSpecification) => s.layers.map((l) => l.id);

describe('opening the map on a slow or absent basemap', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const load = () => import('../../src/map/basemap');

  it('is the real style when it answers at once', async () => {
    vi.stubGlobal('fetch', vi.fn(after(200)));
    const opened = (await load()).openBasemap(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(ids((await opened).style)).toContain('label_city');
    expect((await opened).late).toBeNull();
  });

  it('is a plain style of our own past a short wait: the water of the tiles, its coastline, every anchor, and no name to wait for', async () => {
    vi.stubGlobal('fetch', vi.fn(never));
    const { openBasemap, COASTLINE, OPEN_WAIT_MS, SEAMARKS_ANCHOR, WEATHER_ANCHOR } = await load();
    expect(OPEN_WAIT_MS).toBeLessThanOrEqual(1500);
    const opened = openBasemap(false);
    await vi.advanceTimersByTimeAsync(OPEN_WAIT_MS);
    const { style, late } = await opened;
    expect(late).not.toBeNull();
    expect(ids(style)).toEqual(expect.arrayContaining(['water', WEATHER_ANCHOR, COASTLINE, SEAMARKS_ANCHOR]));
    // Names need glyphs from the same service: a tile that waits for them draws no coast
    expect(style.layers.filter((l) => l.type === 'symbol' && l.source === 'openmaptiles')).toEqual([]);
  });

  it('takes the real style as late as it comes, thirty seconds here', async () => {
    const fetch = vi.fn(after(30_000));
    vi.stubGlobal('fetch', fetch);
    const { openBasemap, loadBasemap } = await load();
    const opened = openBasemap(false);
    await vi.advanceTimersByTimeAsync(2000);
    const came = vi.fn();
    void (await opened).late!.then(came);
    await vi.advanceTimersByTimeAsync(27_000);
    expect(came).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(came).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(ids(await loadBasemap(false))).toContain('label_city');
  });

  it('opens at once on a refusal, asks again with longer and longer waits, and as soon as the network is back', async () => {
    const fetch = vi.fn((): Promise<Response> => Promise.reject(new TypeError('Failed to fetch')));
    vi.stubGlobal('fetch', fetch);
    const { openBasemap } = await load();
    const opened = openBasemap(false);
    await vi.advanceTimersByTimeAsync(0);
    const { late } = await opened;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const asked = fetch.mock.calls.length;
    expect(asked).toBeGreaterThan(5);
    expect(asked).toBeLessThan(20);
    const came = vi.fn();
    void late!.then(came);
    fetch.mockImplementation(async () => new Response(JSON.stringify(STYLE)));
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(came).toHaveBeenCalled();
    expect(fetch.mock.calls.length).toBeGreaterThan(asked);
  });

  it('draws from the tiles of a saved region', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('no'))));
    const { openBasemap, setBasemapRegionProvider } = await load();
    setBasemapRegionProvider(() => ({ tileTemplate: 'https://t/{z}/{x}/{y}.pbf', maxZoom: 12, rasterMaxZoom: 6, attribution: 'x' }));
    const { style } = await openBasemap(false);
    expect(style.sources.openmaptiles).toMatchObject({ tiles: ['https://t/{z}/{x}/{y}.pbf'], maxzoom: 12 });
  });

  it('goes from the weather to the chart and back while the plain style is on screen', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('no'))));
    const { openBasemap, setBasemapView, CHART_DEPTHS } = await load();
    await openBasemap(false);
    const setLayoutProperty = vi.fn();
    setBasemapView({ getLayer: () => ({}), setPaintProperty: vi.fn(), setLayoutProperty, setLayerZoomRange: vi.fn() }, false, {}, { chart: true });
    expect(setLayoutProperty).toHaveBeenCalledWith(CHART_DEPTHS, 'visibility', 'visible');
  });
});
