import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SetUrl = (id: string, url: string, signal?: AbortSignal) => Promise<void>;
const h = vi.hoisted(() => ({ setUrl: vi.fn() as unknown as { (...a: Parameters<SetUrl>): ReturnType<SetUrl>; mockImplementation(f: SetUrl): void; mockReset(): void } }));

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
    setParticles() {}
    setArrows() {}
    setContours() {}
  }
}));

import { WeatherController, type MapStatus } from '../../src/layers/controller';
import { RunResolver } from '../../src/data/runs';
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

function build(opts: { fetcher: (url: string) => Promise<Response>; state?: Partial<typeof DEFAULT_STATE> }): Harness {
  const map = fakeMap();
  const store = new Store({ ...DEFAULT_STATE, time: '2026-12-19T06:00:00Z', ...opts.state });
  const real = new LoadingTracker();
  const loading = { begin: vi.fn((k: string) => real.begin(k)), end: vi.fn((k: string) => real.end(k)), fail: vi.fn((k: string) => real.fail(k)) };
  const notices = { show: vi.fn(), dismiss: vi.fn() };
  const fetcher = { mode: opts.fetcher };
  const ctx = {
    store,
    settings: { dark: () => false, reducedMotion: () => false, get: () => ({ particleDensity: 1 }), subscribe: () => () => undefined },
    runs: new RunResolver((u) => fetcher.mode(u)),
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
