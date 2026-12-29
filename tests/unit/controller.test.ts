import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SetUrl = (id: string, url: string, signal?: AbortSignal) => Promise<void>;
const h = vi.hoisted(() => ({ setUrl: vi.fn() as unknown as { (...a: Parameters<SetUrl>): ReturnType<SetUrl>; mockImplementation(f: SetUrl): void; mockReset(): void }, particles: [] as ({ count: number } | undefined)[], density: 1 }));

vi.mock('@openmeteo/weather-map-layer/gpu', () => ({
  WeatherGpuLayer: class {
    private id: string;
    constructor(opts: { id: string }) {
      this.id = opts.id;
    }
    setUrl(url: string, signal?: AbortSignal) {
      return h.setUrl(this.id, url, signal);
    }
    setFadeMs() {}
    setOpacity() {}
    setSettings() {}
    setParticles(config: { count: number } | undefined) {
      if (this.id === 'wx-field') h.particles.push(config);
    }
    setArrows() {}
    setContours() {}
  }
}));

import { WeatherController, type MapStatus } from '../../src/layers/controller';
import { getModel, MODELS } from '../../src/data/catalogue';
import { omFileUrl, RunResolver, storedRunsProvider } from '../../src/data/runs';
import { StepPrefetcher } from '../../src/layers/prefetch';
import { Connectivity } from '../../src/offline/connectivity';
import type { RegionManifest } from '../../src/offline/regions';
import { RegionStore } from '../../src/offline/store';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { LoadingTracker } from '../../src/ui/loading-bar';

const T0 = '2026-12-19T00:00:00Z';
const hourly = Array.from({ length: 49 }, (_, i) => new Date(Date.parse(T0) + i * 3_600_000).toISOString().slice(0, 16) + 'Z');
const doc = (variables: string[]) => ({ completed: true, reference_time: T0, valid_times: hourly, variables });
const ALL = ['temperature_2m', 'wind_speed_10m', 'wind_direction_10m', 'pressure_msl', 'precipitation'];

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

function fakeMap() {
  return {
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    getLayer: vi.fn(() => undefined),
    getSource: vi.fn(),
    triggerRepaint: vi.fn(),
    getCanvas: () => ({ clientWidth: 1280, clientHeight: 800 }),
    on: vi.fn(),
    off: vi.fn(),
    isMoving: () => false
  };
}

interface Harness {
  controller: WeatherController;
  map: ReturnType<typeof fakeMap>;
  store: Store;
  loading: { begin: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; fail: ReturnType<typeof vi.fn> };
  statuses: MapStatus[];
  notices: { show: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> };
  fetcher: { mode: (url: string) => Promise<Response> };
}

let current: Harness | null = null;

function build(opts: { fetcher: (url: string) => Promise<Response>; state?: Partial<typeof DEFAULT_STATE>; offline?: RegionStore; connectivity?: Connectivity }): Harness {
  const map = fakeMap();
  const store = new Store({ ...DEFAULT_STATE, time: '2026-12-19T06:00:00Z', ...opts.state });
  const real = new LoadingTracker();
  const loading = { begin: vi.fn((k: string) => real.begin(k)), end: vi.fn((k: string) => real.end(k)), fail: vi.fn((k: string) => real.fail(k)) };
  const notices = { show: vi.fn(), dismiss: vi.fn() };
  const fetcher = { mode: opts.fetcher };
  const ctx = {
    store,
    settings: { dark: () => false, reducedMotion: () => false, get: () => ({ particleDensity: h.density }), subscribe: () => () => undefined },
    runs: new RunResolver((u) => fetcher.mode(u), opts.offline && storedRunsProvider(opts.offline)),
    offline: opts.offline,
    connectivity: opts.connectivity,
    notices,
    loading,
    announce: () => undefined,
    playing: false
  };
  const controller = new WeatherController(ctx as never, map as never, undefined);
  const statuses: MapStatus[] = [];
  controller.subscribe((s) => statuses.push(s));
  const hn = { controller, map, store, loading, statuses, notices, fetcher };
  current = hn;
  return hn;
}

const published = (variables = ALL) => (url: string) => (url.endsWith('latest.json') ? json(doc(variables)) : json({}, 404));
const settled = (hn: Harness, kind: MapStatus['kind']) => vi.waitFor(() => expect(hn.controller.status.kind).toBe(kind));
const removedCount = (hn: Harness, id: string) => hn.map.removeLayer.mock.calls.filter((c) => c[0] === id).length;

describe('WeatherController load states', () => {
  beforeEach(() => {
    h.setUrl.mockReset();
    h.setUrl.mockImplementation(() => Promise.resolve());
    vi.stubGlobal('navigator', { connection: { saveData: true }, hardwareConcurrency: 4 });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    current?.controller.dispose();
    current = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  describe('chart view', () => {
    const urls = () => (h.setUrl as unknown as { mock: { calls: Parameters<SetUrl>[] } }).mock.calls.map(([id, url]) => ({ id, url }));

    it('loads no weather at all while the wind arrows are off', async () => {
      const fetcher = vi.fn(published());
      const hn = build({ fetcher, state: { layer: 'chart', isolines: 'pressure' } });
      await settled(hn, 'ready');
      await new Promise((r) => setTimeout(r, 20));
      expect(urls()).toEqual([]);
      expect(fetcher).not.toHaveBeenCalled();
      expect(hn.controller.fieldUrl).toBeNull();
    });

    it('draws the wind as arrows only, never as a coloured field, and lets its value be read', async () => {
      const hn = build({ fetcher: published(), state: { layer: 'chart', arrows: true } });
      await vi.waitFor(() => expect(urls()).toHaveLength(1));
      await settled(hn, 'ready');
      expect(urls()[0].id).toBe('wx-flow');
      expect(urls()[0].url).toContain('wind_speed_10m');
      expect(hn.controller.fieldUrl).toBe(urls()[0].url);
    });

    it('takes the wind away when the arrows are switched off again', async () => {
      const hn = build({ fetcher: published(), state: { layer: 'chart', arrows: true } });
      await vi.waitFor(() => expect(hn.controller.fieldUrl).not.toBeNull());
      hn.store.update({ arrows: false });
      await vi.waitFor(() => expect(hn.controller.fieldUrl).toBeNull());
      expect(hn.controller.status.steps).toEqual([]);
    });

    it('drops the coloured field when the chart is opened and draws it again when it is left', async () => {
      const hn = build({ fetcher: published() });
      await settled(hn, 'ready');
      const before = removedCount(hn, 'wx-field');
      hn.store.update({ layer: 'chart' });
      await vi.waitFor(() => expect(hn.controller.status.layer.id).toBe('chart'));
      expect(removedCount(hn, 'wx-field')).toBeGreaterThan(before);
      hn.store.update({ layer: 'wind' });
      await vi.waitFor(() => expect(urls().filter((u) => u.id === 'wx-field')).toHaveLength(2));
    });
  });


  it('measures the map when it changes size, not at each hour shown', async () => {
    const hn = build({ fetcher: published(['wind_speed_10m', 'wind_direction_10m']), state: { layer: 'wind' } });
    await settled(hn, 'ready');
    const canvas = vi.spyOn(hn.map, 'getCanvas');
    hn.store.update({ time: '2026-12-19T07:00:00Z' });
    await vi.waitFor(() => expect(hn.controller.status.stepIndex).toBe(7));
    await settled(hn, 'ready');
    expect(canvas).not.toHaveBeenCalled();
    hn.map.on.mock.calls.filter(([event]) => event === 'resize').forEach(([, f]) => (f as () => void)());
    expect(canvas).toHaveBeenCalled();
  });

  it('reports ready when the field loads, and ends the loading key', async () => {
    const hn = build({ fetcher: published(), state: { layer: 'temp' } });
    await settled(hn, 'ready');
    expect(hn.controller.status.stepIndex).toBe(6);
    expect(hn.loading.fail).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(hn.loading.end).toHaveBeenCalledWith('map-a'));
  });

  it('unavailable with a "not published" reason when every domain answers 404', async () => {
    const hn = build({ fetcher: () => json({}, 404) });
    await settled(hn, 'unavailable');
    expect(hn.controller.status.reason).toContain('ne sont pas publiées');
    expect(hn.loading.fail).not.toHaveBeenCalled();
  });

  it('unavailable with a "no such variable" reason when the model publishes without it', async () => {
    const hn = build({ fetcher: published(['temperature_2m']), state: { layer: 'precip' } });
    await settled(hn, 'unavailable');
    expect(hn.controller.status.reason).toContain('ne fournit pas');
    expect(hn.controller.status.reason).not.toContain('publiées');
  });

  it('a connection failure is an error (retryable), not "unavailable", and retry() recovers', async () => {
    let up = false;
    const hn = build({ fetcher: (u) => (up ? published()(u) : Promise.reject(new TypeError('Failed to fetch'))), state: { layer: 'temp' } });
    await settled(hn, 'error');
    expect(hn.controller.status.reason).toContain('réessayez');
    await vi.waitFor(() => expect(hn.loading.fail).toHaveBeenCalledWith('map-a'));
    up = true;
    hn.controller.retry();
    await settled(hn, 'ready');
  });

  it('an error status and loading.fail when the field load rejects', async () => {
    h.setUrl.mockImplementation((id) => (id === 'wx-field' ? Promise.reject(new Error('boom')) : Promise.resolve()));
    const hn = build({ fetcher: published(), state: { layer: 'temp' } });
    await settled(hn, 'error');
    expect(hn.controller.status.reason).toContain('échoué');
    await vi.waitFor(() => expect(hn.loading.fail).toHaveBeenCalledWith('map-a'));
  });

  it('a superseded render is dropped: the older field finishing late does not report ready', async () => {
    const pending: { url: string; done: () => void }[] = [];
    h.setUrl.mockImplementation((id, url) => (id === 'wx-field' ? new Promise<void>((r) => pending.push({ url, done: r })) : Promise.resolve()));
    const hn = build({ fetcher: published(), state: { layer: 'temp' } });
    await vi.waitFor(() => expect(pending.length).toBe(1));
    hn.store.update({ time: '2026-12-19T12:00:00Z' });
    await vi.waitFor(() => expect(pending.length).toBe(2));
    pending[0].done();
    await Promise.resolve();
    await Promise.resolve();
    expect(hn.controller.status.kind).toBe('loading');
    pending[1].done();
    await settled(hn, 'ready');
    expect(hn.controller.status.stepIndex).toBe(12);
    expect(hn.statuses.filter((s) => s.kind === 'ready')).toHaveLength(1);
  });

  it('clears the wind overlay when the wind of a new step fails to load', async () => {
    const hn = build({ fetcher: published(), state: { layer: 'temp' } });
    await settled(hn, 'ready');
    await vi.waitFor(() => expect(hn.controller['flowSource' as keyof WeatherController]).not.toBeNull());
    const before = removedCount(hn, 'wx-flow');
    h.setUrl.mockImplementation((id) => (id === 'wx-flow' ? Promise.reject(new Error('wind file missing')) : Promise.resolve()));
    hn.store.update({ time: '2026-12-19T09:00:00Z' });
    await vi.waitFor(() => expect(hn.controller.status.stepIndex).toBe(9));
    await settled(hn, 'ready');
    await vi.waitFor(() => expect(removedCount(hn, 'wx-flow')).toBeGreaterThan(before));
    expect(hn.controller['flowSource' as keyof WeatherController]).toBeNull();
  });

  it('clears the isolines when the isolines of a new step fail to load', async () => {
    const hn = build({ fetcher: published(), state: { layer: 'temp', isolines: 'pressure' } });
    await settled(hn, 'ready');
    await vi.waitFor(() => expect(hn.controller['isoSource' as keyof WeatherController]).not.toBeNull());
    const before = removedCount(hn, 'wx-iso');
    h.setUrl.mockImplementation((id) => (id === 'wx-iso' ? Promise.reject(new Error('isoline file missing')) : Promise.resolve()));
    hn.store.update({ time: '2026-12-19T09:00:00Z' });
    await vi.waitFor(() => expect(removedCount(hn, 'wx-iso')).toBeGreaterThan(before));
    expect(hn.controller['isoSource' as keyof WeatherController]).toBeNull();
  });
});

const DOMAIN = getModel(DEFAULT_STATE.models.atmosphere)!.domains[0];
const at = (hour: number) => new Date(Date.parse(T0) + hour * 3_600_000);
const SAVED = Date.parse('2026-12-18T21:00:00Z');

/** A region holding the wind of the default model for hours 0 to 24. */
function regionStore(empty = false): RegionStore {
  const items = new Map<string, string>();
  const store = new RegionStore({ getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v) });
  if (empty) return store;
  const part = { bytes: 1, done: 1, total: 1 };
  const manifest: RegionManifest = {
    id: 'brest',
    name: 'Brest',
    bbox: [-6, 47, -3, 49],
    createdAt: SAVED,
    savedAt: SAVED,
    windowHours: 24,
    layers: ['wind'],
    sources: [
      {
        kind: 'atmosphere',
        modelId: DEFAULT_STATE.models.atmosphere,
        domain: DOMAIN,
        latest: { reference: T0, validTimes: hourly, variables: ALL, completed: true },
        files: Array.from({ length: 25 }, (_, i) => ({ url: omFileUrl(DOMAIN, at(0), at(i)), time: at(i).toISOString(), run: at(0).toISOString(), variables: ['wind_speed_10m'] }))
      }
    ],
    places: [],
    progress: { basemap: part, weather: part, points: part },
    missing: [],
    complete: true,
    erased: false,
    persisted: true
  };
  store.save(manifest);
  return store;
}

function network(onLine: boolean) {
  const nav = { onLine };
  const handlers: Partial<Record<'online' | 'offline', () => void>> = {};
  const connectivity = new Connectivity(nav, { addEventListener: (type, fn) => void (handlers[type] = fn) });
  return {
    connectivity,
    set(up: boolean) {
      nav.onLine = up;
      handlers[up ? 'online' : 'offline']!();
    }
  };
}

const unreachable = () => Promise.reject(new TypeError('Failed to fetch'));

describe('WeatherController offline', () => {
  beforeEach(() => {
    h.setUrl.mockReset();
    h.setUrl.mockImplementation(() => Promise.resolve());
    vi.stubGlobal('navigator', { connection: { saveData: true }, hardwareConcurrency: 4 });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(6));
  });
  afterEach(() => {
    current?.controller.dispose();
    current = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const offline = (state: Partial<typeof DEFAULT_STATE> = {}) =>
    build({ fetcher: unreachable, offline: regionStore(), connectivity: network(false).connectivity, state: { layer: 'wind', ...state } });
  const loaded = () => (h.setUrl as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === 'wx-field').length;

  it('a stored step is ready and carries the download time and the stored steps', async () => {
    const hn = offline();
    await settled(hn, 'ready');
    expect(hn.controller.status.offline?.savedAt).toBe(SAVED);
    expect(hn.controller.status.offline?.steps).toEqual(Array.from({ length: 25 }, (_, i) => at(i).getTime()));
  });

  it('a step outside the stored window is "not downloaded", clears the field and loads nothing', async () => {
    const hn = offline();
    await settled(hn, 'ready');
    const loads = loaded();
    const cleared = removedCount(hn, 'wx-field');
    hn.store.update({ time: at(27).toISOString() });
    await settled(hn, 'unavailable');
    expect(hn.controller.status.reason).toBe('Hors ligne : ce pas de temps n’a pas été téléchargé');
    expect(loaded()).toBe(loads);
    expect(removedCount(hn, 'wx-field')).toBeGreaterThan(cleared);
    expect(hn.controller.status.steps).toHaveLength(49);
    expect(hn.controller.status.offline?.steps).toHaveLength(25);
  });

  it('a layer that is not stored says so, without error or request', async () => {
    const hn = offline({ layer: 'temp' });
    await settled(hn, 'unavailable');
    expect(hn.controller.status.reason).toBe('Hors ligne : cette couche n’a pas été téléchargée');
    expect(hn.controller.status.offline).toBeUndefined();
    expect(h.setUrl).not.toHaveBeenCalled();
    expect(hn.loading.fail).not.toHaveBeenCalled();
  });

  it('a model that is not stored says so without asking for its runs', async () => {
    const asked: string[] = [];
    const other = MODELS.find((m) => m.kind === 'atmosphere' && !m.domains.includes(DOMAIN))!;
    const hn = build({
      fetcher: (u) => {
        asked.push(u);
        return unreachable();
      },
      offline: regionStore(),
      connectivity: network(false).connectivity,
      state: { layer: 'wind', models: { ...DEFAULT_STATE.models, atmosphere: other.id } }
    });
    await settled(hn, 'unavailable');
    expect(hn.controller.status.reason).toBe('Hors ligne : ce modèle n’a pas été téléchargé');
    expect(asked).toEqual([]);
  });

  it('« maintenant » well past the last stored step says the forecast ended; scrubbing back shows it', async () => {
    vi.setSystemTime(at(36));
    const hn = offline({ time: null });
    await settled(hn, 'unavailable');
    expect(hn.controller.status.reason).toContain('La prévision téléchargée s’arrête le ');
    expect(h.setUrl).not.toHaveBeenCalled();
    hn.store.update({ time: at(12).toISOString() });
    await settled(hn, 'ready');
    expect(hn.controller.status.offline?.savedAt).toBe(SAVED);
  });

  it('« maintenant » 2 h past the last stored step draws that step', async () => {
    vi.setSystemTime(at(26));
    const hn = offline({ time: null });
    await settled(hn, 'ready');
    expect(hn.controller.status.stepIndex).toBe(24);
  });

  it('online, a step outside the window of a region loads from the network', async () => {
    const hn = build({ fetcher: published(), offline: regionStore(), connectivity: network(true).connectivity, state: { layer: 'wind', time: at(30).toISOString() } });
    await settled(hn, 'ready');
    expect(hn.controller.status.stepIndex).toBe(30);
    expect(hn.controller.status.offline).toBeUndefined();
  });

  it('after a reported failure only, the load is attempted and "not downloaded" replaces its failure', async () => {
    const net = network(true);
    net.connectivity.reportFailure();
    h.setUrl.mockImplementation(() => Promise.reject(new Error('no signal')));
    const hn = build({ fetcher: published(), offline: regionStore(), connectivity: net.connectivity, state: { layer: 'wind', time: at(30).toISOString() } });
    await settled(hn, 'unavailable');
    expect(hn.controller.status.reason).toBe('Hors ligne : ce pas de temps n’a pas été téléchargé');
    expect(loaded()).toBe(1);
  });

  it('after a reported failure and with no region, a step loads from the network as before', async () => {
    const net = network(true);
    net.connectivity.reportFailure();
    const hn = build({ fetcher: published(), offline: regionStore(true), connectivity: net.connectivity, state: { layer: 'wind' } });
    await settled(hn, 'ready');
    expect(hn.controller.status.offline).toBeUndefined();
  });

  it('runs resolved online, then offline: the stored step carries the download time', async () => {
    const net = network(true);
    const hn = build({ fetcher: published(), offline: regionStore(), connectivity: net.connectivity, state: { layer: 'wind' } });
    await settled(hn, 'ready');
    net.set(false);
    expect(hn.controller.status.offline?.savedAt).toBe(SAVED);
    hn.store.update({ time: at(9).toISOString() });
    await vi.waitFor(() => expect(hn.controller.status.stepIndex).toBe(9));
    await settled(hn, 'ready');
    expect(hn.controller.status.offline?.savedAt).toBe(SAVED);
  });

  it('no prefetch runs while offline', async () => {
    const run = vi.spyOn(StepPrefetcher.prototype, 'run').mockResolvedValue(undefined);
    const hn = offline();
    await settled(hn, 'ready');
    await new Promise((r) => setTimeout(r, 0));
    expect(run).not.toHaveBeenCalled();
  });

  it('going online drops the stored runs and the offline field', async () => {
    const net = network(false);
    const hn = build({ fetcher: unreachable, offline: regionStore(), connectivity: net.connectivity, state: { layer: 'wind' } });
    await settled(hn, 'ready');
    expect(hn.controller.status.source?.runs.offline?.savedAt).toBe(SAVED);
    hn.fetcher.mode = published();
    net.set(true);
    await vi.waitFor(() => expect(hn.controller.status.source?.runs.offline).toBeUndefined());
    await settled(hn, 'ready');
    expect(hn.controller.status.offline).toBeUndefined();
  });

  /** A run published after the region was saved: no region holds its files. */
  const newer = (url: string) =>
    url.endsWith('latest.json') ? json({ ...doc(ALL), reference_time: at(3).toISOString(), valid_times: hourly.slice(3) }) : json({}, 404);

  it('a newer run resolved in port gives way to the saved one once the network is gone', async () => {
    const net = network(true);
    const hn = build({ fetcher: newer, offline: regionStore(), connectivity: net.connectivity, state: { layer: 'wind' } });
    await settled(hn, 'ready');
    net.set(false);
    hn.store.update({ time: at(9).toISOString() });
    await vi.waitFor(() => expect(hn.controller.status.source?.runs.offline?.savedAt).toBe(SAVED));
    await settled(hn, 'ready');
    expect(hn.controller.status.offline?.savedAt).toBe(SAVED);
  });

  it('after a reported failure, a newer run whose field does not load gives way to the saved one', async () => {
    const net = network(true);
    net.connectivity.reportFailure();
    h.setUrl.mockImplementation((_id, url) => (url.includes('/0300Z/') ? Promise.reject(new Error('no signal')) : Promise.resolve()));
    const hn = build({ fetcher: newer, offline: regionStore(), connectivity: net.connectivity, state: { layer: 'wind' } });
    await settled(hn, 'ready');
    expect(hn.controller.status.source?.runs.offline?.savedAt).toBe(SAVED);
  });

  it('online, saved runs shown after a server error are dated and asked for again at the next render', async () => {
    const hn = build({ fetcher: () => json({}, 503), offline: regionStore(), connectivity: network(true).connectivity, state: { layer: 'wind' } });
    await settled(hn, 'ready');
    expect(hn.controller.status.offline?.savedAt).toBe(SAVED);
    hn.fetcher.mode = published();
    hn.store.update({ time: at(9).toISOString() });
    await vi.waitFor(() => expect(hn.controller.status.stepIndex).toBe(9));
    await settled(hn, 'ready');
    expect(hn.controller.status.source?.runs.offline).toBeUndefined();
    expect(hn.controller.status.offline).toBeUndefined();
  });

  it('back on screen after the saved forecast ended, « maintenant » is no longer drawn', async () => {
    let onVisibility = () => {};
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (_type: string, fn: () => void) => void (onVisibility = fn), removeEventListener: () => undefined });
    const hn = offline({ time: null });
    await settled(hn, 'ready');
    const cleared = removedCount(hn, 'wx-field');
    vi.setSystemTime(at(30));
    onVisibility();
    await settled(hn, 'unavailable');
    expect(hn.controller.status.reason).toContain('La prévision téléchargée s’arrête le');
    expect(removedCount(hn, 'wx-field')).toBeGreaterThan(cleared);
  });
});

describe('number of particles', () => {
  beforeEach(() => {
    h.setUrl.mockReset();
    h.setUrl.mockImplementation(() => Promise.resolve());
    vi.stubGlobal('navigator', { connection: { saveData: true }, hardwareConcurrency: 4 });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
  });
  afterEach(() => {
    current?.controller.dispose();
    current = null;
    h.density = 1;
    vi.unstubAllGlobals();
  });

  it('follows the choice of the user on a small screen too', async () => {
    const count = async (density: number) => {
      h.density = density;
      h.particles.length = 0;
      const hn = build({ fetcher: published(), state: { layer: 'wind' } });
      await settled(hn, 'ready');
      const last = h.particles.filter(Boolean).at(-1)!.count;
      hn.controller.dispose();
      return last;
    };
    const usual = await count(1);
    expect(await count(0.5)).toBe(usual / 2);
    expect(await count(2)).toBe(usual * 2);
  });
});
