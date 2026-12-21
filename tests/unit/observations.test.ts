import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LoadingTracker } from '../../src/ui/loading-bar';
import {
  defaultSource,
  formatAge,
  gibsFrames,
  rainviewerFrames,
  rasterSpec,
  sourceById,
  sourcesAt,
  wmsFrames,
  type GibsSource,
  type RainViewerManifest,
  type WmsSource
} from '../../src/layers/observation-sources';

const fixture = (name: string) => readFileSync(resolve(__dirname, '../fixtures/observations', name), 'utf8');

const LYON = { lon: 4.84, lat: 45.76 };
const BERLIN = { lon: 13.4, lat: 52.52 };

describe('coverage', () => {
  it('a view centred on Lyon offers RainViewer and the EUMETSAT estimate, not the German radar', () => {
    const ids = sourcesAt('radar', LYON.lon, LYON.lat).map((s) => s.id);
    expect(ids).toEqual(['rainviewer', 'eumetsat-precip']);
    expect(defaultSource('radar', LYON.lon, LYON.lat)?.id).toBe('rainviewer');
  });

  it('a view centred on Berlin also offers DWD, chosen by default for its resolution', () => {
    const ids = sourcesAt('radar', BERLIN.lon, BERLIN.lat).map((s) => s.id);
    expect(ids).toEqual(['dwd', 'rainviewer', 'eumetsat-precip']);
    expect(defaultSource('radar', BERLIN.lon, BERLIN.lat)?.id).toBe('dwd');
  });

  it('satellite over Lyon comes from EUMETSAT; over Tokyo from Himawari, across the antimeridian wrap', () => {
    expect(sourcesAt('satellite', LYON.lon, LYON.lat).every((s) => s.id.startsWith('eumetsat'))).toBe(true);
    expect(defaultSource('satellite', 139.7, 35.7)?.id).toBe('gibs-himawari');
    expect(sourcesAt('satellite', -170, 20).map((s) => s.id)).toContain('gibs-goes-west');
  });
});

describe('RainViewer', () => {
  it('builds tile URLs from the manifest with the colour scheme, and caps tile zoom at 7', () => {
    const manifest = JSON.parse(fixture('rainviewer-weather-maps.json')) as RainViewerManifest;
    const frames = rainviewerFrames(manifest);
    const last = manifest.radar.past[manifest.radar.past.length - 1];
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.length).toBeLessThanOrEqual(12);
    expect(frames[frames.length - 1].time.getTime()).toBe(last.time * 1000);
    expect(frames[frames.length - 1].tiles[0]).toBe(`https://tilecache.rainviewer.com${last.path}/512/{z}/{x}/{y}/2/1_1.png`);
    const spec = rasterSpec(sourceById('rainviewer')!, frames[0]);
    expect(spec.maxzoom).toBe(7);
    expect(spec.tileSize).toBe(512);
    expect(spec.attribution).toContain('RainViewer');
  });
});

describe('WMS sources', () => {
  it('the EUMETSAT tile template carries the MapLibre bbox placeholder and the advertised ISO time', () => {
    const frames = wmsFrames(sourceById('eumetsat-precip') as WmsSource, fixture('eumetsat-h40b-wms-capabilities.xml'));
    const last = frames[frames.length - 1];
    expect(last.time.toISOString()).toBe('2026-12-19T15:00:00.000Z');
    const url = last.tiles[0];
    expect(url).toContain('bbox={bbox-epsg-3857}');
    expect(url).toContain('TIME=2026-12-19T15:00:00.000Z');
    expect(url).toContain('layers=mtg_fd:h40b');
    expect(url).toContain('srs=EPSG:3857');
    expect(frames.length).toBe(12);
    expect(frames[1].time.getTime() - frames[0].time.getTime()).toBe(10 * 60_000);
  });

  it('DWD frames end one hour into the nowcast and mark which frames are forecasts', () => {
    const frames = wmsFrames(sourceById('dwd') as WmsSource, fixture('dwd-niederschlagsradar-wms-capabilities.xml'));
    expect(frames.length).toBeLessThanOrEqual(12);
    const observed = frames.filter((f) => !f.forecast);
    expect(observed[observed.length - 1].time.toISOString()).toBe('2026-12-19T15:20:00.000Z');
    expect(frames[frames.length - 1].time.toISOString()).toBe('2026-12-19T16:20:00.000Z');
    expect(frames[frames.length - 1].forecast).toBe(true);
  });

  it('NOAA explicit time lists are thinned to about one frame every 10 minutes, newest kept', () => {
    const frames = wmsFrames(sourceById('noaa') as WmsSource, fixture('noaa-conus-bref-wms-capabilities.xml'));
    expect(frames[frames.length - 1].time.toISOString()).toBe('2026-12-19T15:25:51.000Z');
    expect(frames.length).toBeLessThanOrEqual(12);
    for (let i = 1; i < frames.length; i++) expect(frames[i].time.getTime() - frames[i - 1].time.getTime()).toBeGreaterThanOrEqual(9 * 60_000);
  });
});

describe('GIBS', () => {
  it('a capabilities document whose latest time is 3 h old gives a loop ending at that time, aged 3 h', () => {
    const frames = gibsFrames(sourceById('gibs-goes-east') as GibsSource, fixture('gibs-goes-east-ir-wmts-capabilities.xml'));
    const last = frames[frames.length - 1];
    expect(last.time.toISOString()).toBe('2026-12-19T14:50:00.000Z');
    expect(last.tiles[0]).toBe(
      'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_Band13_Clean_Infrared/default/2026-12-19T14:50:00Z/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png'
    );
    expect(frames.length).toBe(12);
    expect(formatAge(last.time, new Date('2026-12-19T17:50:00Z'))).toBe('il y a 3 h');
    expect(rasterSpec(sourceById('gibs-goes-east')!, last).maxzoom).toBe(6);
  });

  it('reads the same time dimension from the layer-specific domains document', () => {
    const frames = gibsFrames(sourceById('gibs-goes-east') as GibsSource, fixture('gibs-goes-east-ir-domains.xml'));
    expect(frames[frames.length - 1].time.toISOString()).toBe('2026-12-19T15:00:00.000Z');
  });

  it('ends the loop 20 min before the newest advertised time, at a time whose tiles GIBS serves', async () => {
    const { loadFrames } = await import('../../src/layers/observation-sources');
    const source = sourceById('gibs-goes-east') as GibsSource;
    const probed: string[] = [];
    const frames = await loadFrames(source, {
      fetchText: async () => fixture('gibs-goes-east-ir-domains.xml'),
      now: () => new Date('2026-12-19T15:30:00Z'),
      // 14:40 is advertised and settled, but its tiles are not served yet
      probe: async (url) => (probed.push(url), !/T14:40/.test(url))
    });
    expect(frames[frames.length - 1].time.toISOString()).toBe('2026-12-19T14:30:00.000Z');
    expect(frames.length).toBe(12);
    expect(probed[0]).toContain('/2026-12-19T14:40:00Z/GoogleMapsCompatible_Level6/0/0/0.png');
  });

  it('ages read in plain French', () => {
    const now = new Date('2026-12-19T15:30:00Z');
    expect(formatAge(new Date('2026-12-19T15:10:00Z'), now)).toBe('il y a 20 min');
    expect(formatAge(new Date('2026-12-19T15:29:40Z'), now)).toBe('à l’instant');
    expect(formatAge(new Date('2026-12-19T13:50:00Z'), now)).toBe('il y a 1 h 40');
    expect(formatAge(new Date('2026-12-19T16:00:00Z'), now)).toBe('prévu dans 30 min');
  });
});

describe('Observations control', () => {
  it('adds obs- frame layers under the weather anchor when radar is on, and removes them when off', async () => {
    const { Observations } = await import('../../src/layers/observations');
    const { Store, DEFAULT_STATE } = await import('../../src/state/store');
    const manifest = fixture('rainviewer-weather-maps.json');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(manifest, { status: 200 })));
    const layers: { id: string; before?: string }[] = [{ id: 'kornog-weather-anchor' }];
    const sources: Record<string, unknown> = {};
    const paint: Record<string, number> = {};
    const map = {
      on: () => map,
      once: (_e: string, cb: () => void) => {
        cb();
        return map;
      },
      getCenter: () => ({ lng: LYON.lon, lat: LYON.lat }),
      getLayer: (id: string) => layers.find((l) => l.id === id),
      addSource: (id: string, spec: unknown) => (sources[id] = spec),
      addLayer: (l: { id: string; paint: Record<string, number> }, before?: string) => {
        layers.splice(before ? layers.findIndex((x) => x.id === before) : layers.length, 0, { id: l.id, before });
        paint[l.id] = l.paint['raster-opacity'];
      },
      setPaintProperty: (id: string, _k: string, v: number) => (paint[id] = v),
      getStyle: () => ({ layers: [...layers], sources: { ...sources } }),
      removeLayer: (id: string) => layers.splice(layers.findIndex((l) => l.id === id), 1),
      removeSource: (id: string) => delete sources[id]
    };
    const store = new Store({ ...DEFAULT_STATE, lat: LYON.lat, lon: LYON.lon });
    const loading = new LoadingTracker();
    const ctx = { store, map, loading, settings: { reducedMotion: () => true }, announce: () => {} } as unknown as import('../../src/app').AppContext;
    const obs = new Observations(ctx, 'kornog-weather-anchor');
    expect(obs.el.hidden).toBe(true);

    store.update({ obs: 'radar' });
    await vi.waitFor(() => expect(layers.length).toBeGreaterThan(1));
    expect(obs.el.hidden).toBe(false);
    expect(layers[layers.length - 1].id).toBe('kornog-weather-anchor');
    expect(layers.slice(0, -1).every((l) => l.id.startsWith('obs-rainviewer-'))).toBe(true);
    expect(Object.values(paint).filter((v) => v > 0)).toHaveLength(1);
    expect(obs.el.textContent).toContain('RainViewer : radar mondial');
    expect(obs.el.querySelector('select')!.textContent).toContain('EUMETSAT');
    // Reduced motion: no autoplay
    expect(obs.el.querySelector('button[aria-label="Lire l’animation"]')).not.toBeNull();

    (obs.el.querySelector('button[aria-label="Image précédente"]') as HTMLButtonElement).click();
    expect(obs.el.querySelector('[aria-live]')!.textContent).toMatch(/^Image de .+, il y a /);

    store.update({ obs: 'none' });
    await vi.waitFor(() => expect(obs.el.hidden).toBe(true));
    expect(layers.map((l) => l.id)).toEqual(['kornog-weather-anchor']);
    expect(Object.keys(sources)).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe('Observations refresh while open', () => {
  it('re-reads the frames every cache period, reloads on a newer frame keeping play state, and stays quiet when hidden or off', async () => {
    vi.useFakeTimers();
    // Earlier tests may have filled the module's frame cache: start past its lifetime
    vi.setSystemTime(Date.now() + 3_600_000);
    const { Observations, FRAME_CACHE_MS } = await import('../../src/layers/observations');
    const { Store, DEFAULT_STATE } = await import('../../src/state/store');
    const base = JSON.parse(fixture('rainviewer-weather-maps.json')) as RainViewerManifest;
    let manifest = base;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    const layers: { id: string }[] = [{ id: 'kornog-weather-anchor' }];
    const sources: Record<string, unknown> = {};
    const added: string[] = [];
    const map = {
      on: () => map,
      once: (_e: string, cb: () => void) => {
        cb();
        return map;
      },
      getCenter: () => ({ lng: LYON.lon, lat: LYON.lat }),
      getLayer: (id: string) => layers.find((l) => l.id === id),
      addSource: (id: string, spec: unknown) => (sources[id] = spec),
      addLayer: (l: { id: string }, before?: string) => {
        layers.splice(before ? layers.findIndex((x) => x.id === before) : layers.length, 0, { id: l.id });
        added.push(l.id);
      },
      setPaintProperty: () => {},
      getStyle: () => ({ layers: [...layers], sources: { ...sources } }),
      removeLayer: (id: string) => layers.splice(layers.findIndex((l) => l.id === id), 1),
      removeSource: (id: string) => delete sources[id]
    };
    const store = new Store({ ...DEFAULT_STATE, lat: LYON.lat, lon: LYON.lon });
    const ctx = { store, map, loading: new LoadingTracker(), settings: { reducedMotion: () => false }, announce: () => {} } as unknown as import('../../src/app').AppContext;
    const obs = new Observations(ctx, 'kornog-weather-anchor');
    const playLabel = 'Mettre l’animation en pause';
    const isPlaying = () => obs.el.querySelector(`button[aria-label="${playLabel}"]`) !== null;
    try {
      store.update({ obs: 'radar' });
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(layers.length).toBeGreaterThan(2);
      expect(isPlaying()).toBe(true);

      // Same newest frame: the list is asked again but nothing is reloaded
      added.length = 0;
      await vi.advanceTimersByTimeAsync(FRAME_CACHE_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(added).toHaveLength(0);

      // Newer frame while playing: layers rebuilt, still playing
      const last = base.radar.past[base.radar.past.length - 1];
      manifest = { ...base, radar: { ...base.radar, past: [...base.radar.past, { time: last.time + 600, path: last.path + 'x' }] } };
      await vi.advanceTimersByTimeAsync(FRAME_CACHE_MS);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(added.length).toBeGreaterThan(0);
      expect(isPlaying()).toBe(true);

      // Paused stays paused across a reload
      (obs.el.querySelector(`button[aria-label="${playLabel}"]`) as HTMLButtonElement).click();
      expect(isPlaying()).toBe(false);
      manifest = { ...manifest, radar: { ...manifest.radar, past: [...manifest.radar.past, { time: last.time + 1200, path: last.path + 'y' }] } };
      added.length = 0;
      await vi.advanceTimersByTimeAsync(FRAME_CACHE_MS);
      expect(added.length).toBeGreaterThan(0);
      expect(isPlaying()).toBe(false);

      // Hidden tab: no request; one refresh when it becomes visible again
      hidden = true;
      const before = fetchMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(FRAME_CACHE_MS * 2);
      expect(fetchMock.mock.calls.length).toBe(before);
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock.mock.calls.length).toBe(before + 1);

      // Observations off: the timer is gone
      store.update({ obs: 'none' });
      await vi.advanceTimersByTimeAsync(0);
      const off = fetchMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(FRAME_CACHE_MS * 3);
      expect(fetchMock.mock.calls.length).toBe(off);
    } finally {
      delete (document as unknown as { hidden?: boolean }).hidden;
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('observations frame cache and io timeouts', () => {
  it('re-reads availability after 5 minutes and shares it before', async () => {
    const { framesFor, FRAME_CACHE_MS } = await import('../../src/layers/observations');
    const source = { ...defaultSource('radar', LYON.lon, LYON.lat)!, id: 'frame-cache-test' };
    let now = 1_000;
    let loads = 0;
    const loader = async () => {
      loads++;
      return [];
    };
    await framesFor(source, loader, () => now);
    await framesFor(source, loader, () => now + FRAME_CACHE_MS - 1);
    expect(loads).toBe(1);
    await framesFor(source, loader, () => now + FRAME_CACHE_MS + 1);
    expect(loads).toBe(2);
    expect(FRAME_CACHE_MS).toBe(300_000);
  });

  it('gives up on a stalled availability document or probe after 10 s', async () => {
    vi.useFakeTimers();
    const hang = (_u: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    vi.stubGlobal('fetch', hang);
    try {
      const { frameIO } = await import('../../src/layers/observations');
      const text = frameIO.fetchText('https://x/caps.xml').catch((e) => e);
      const probe = frameIO.probe('https://x/tile.png');
      await vi.advanceTimersByTimeAsync(10_001);
      expect(await text).toBeTruthy();
      expect(await probe).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
