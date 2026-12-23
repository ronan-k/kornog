// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { BlockCache } from '@openmeteo/weather-map-layer';
import type { Resolution } from '../../src/data/availability';
import { getModel, type ModelInfo } from '../../src/data/catalogue';
import { UpstreamError, type Result } from '../../src/data/point-client';
import { omFileUrl, type RunMeta } from '../../src/data/runs';
import { forecastWindUrl } from '../../src/data/wind-request';
import { marineUrl } from '../../src/panels/marine';
import { Downloader, selectPlaces, type DownloaderDeps, type PlanRequest } from '../../src/offline/downloader';
import { PinnedBlockCache, blockCacheUrl } from '../../src/offline/pinned-blocks';
import { pin, PinnedResponseCache, type PinnedCaches } from '../../src/offline/pinned-responses';
import {
  BASEMAP_ASSETS,
  REGION_LIMITS,
  basemapZoomCeiling,
  rasterTiles,
  regionCacheName,
  regionState,
  regionTiles,
  type RegionBBox
} from '../../src/offline/regions';
import { MAX_ROUTE_TILES, routeTiles } from '../../src/offline/route-pack';
import { RegionStore } from '../../src/offline/store';
import { ScreenWakeLock } from '../../src/offline/wake-lock';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-22T06:00:00Z');
const HARBOUR: RegionBBox = [-4.501, 48.38, -4.5, 48.381];
const TILE_HOST = 'https://tiles.openfreemap.org';
const TILEJSON = `${TILE_HOST}/planet`;
const BLOCK_BYTES = 100;

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

const href = (url: string | URL | Request) => new URL(url instanceof Request ? url.url : url).href;

class FakeCache {
  entries = new Map<string, Response>();
  constructor(private world: FakeCaches) {}
  async match(url: string): Promise<Response | undefined> {
    return this.entries.get(href(url))?.clone();
  }
  async put(url: string, response: Response): Promise<void> {
    if (this.world.full(href(url))) throw new DOMException('full', 'QuotaExceededError');
    this.entries.set(href(url), response);
  }
  async delete(url: string): Promise<boolean> {
    return this.entries.delete(href(url));
  }
  async keys(): Promise<{ url: string }[]> {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
}

class FakeCaches {
  stores = new Map<string, FakeCache>();
  /** Writes of these URLs are refused for lack of room. */
  full: (url: string) => boolean = () => false;
  async open(name: string) {
    let cache = this.stores.get(name);
    if (!cache) this.stores.set(name, (cache = new FakeCache(this)));
    return cache;
  }
  async has(name: string) {
    return this.stores.has(name);
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
  async match(url: string, { cacheName }: { cacheName: string }) {
    return this.stores.get(cacheName)?.match(url);
  }
  urls(id: string): string[] {
    return [...(this.stores.get(regionCacheName(id))?.entries.keys() ?? [])];
  }
}

class Visibility {
  visibilityState = 'visible';
  private listeners = new Set<() => void>();
  addEventListener(_type: string, l: () => void) {
    this.listeners.add(l);
  }
  removeEventListener(_type: string, l: () => void) {
    this.listeners.delete(l);
  }
  set(state: 'visible' | 'hidden') {
    this.visibilityState = state;
    for (const l of [...this.listeners]) l();
  }
}

const style = {
  sprite: `${TILE_HOST}/sprites/v1/ofm`,
  glyphs: `${TILE_HOST}/fonts/{fontstack}/{range}.pbf`,
  sources: {
    ne2: { type: 'raster', tiles: [`${TILE_HOST}/natural_earth/ne2sr/{z}/{x}/{y}.png`] },
    openmaptiles: { type: 'vector', url: TILEJSON }
  }
};

const isVectorTile = (url: string) => url.endsWith('.pbf') && url.includes('/planet/');

function setup() {
  const world = {
    now: NOW,
    reference: new Date(NOW - 6 * HOUR),
    stepTimes: [new Date(NOW), new Date(NOW + 3 * HOUR)],
    offlineRuns: false,
    /** Every request made: tiles and HEADs by fetch, point forecasts by the client. */
    requests: [] as string[],
    blockFetches: [] as string[],
    inflight: 0,
    peak: 0,
    bytesFactor: 1,
    persisted: true,
    onFetch: (_url: string): void => {},
    respond: (_url: string): Response | undefined => undefined,
    blockFails: (_key: string): boolean => false,
    onWarm: (_url: string): void => {},
    pointAnswer: (_url: string): Partial<Result<unknown>> | Error => ({})
  };

  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    world.requests.push(`${init?.method ?? 'GET'} ${url}`);
    world.inflight++;
    world.peak = Math.max(world.peak, world.inflight);
    try {
      world.onFetch(url);
      await Promise.resolve();
      init?.signal?.throwIfAborted();
      const custom = world.respond(url);
      if (custom) return custom;
      if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-length': '40000000', 'last-modified': 'Tue, 22 Dec 2026 00:00:00 GMT' } });
      if (BASEMAP_ASSETS.styleUrls.some((s) => s === url)) return Response.json(style);
      if (url === TILEJSON) return Response.json({ tiles: [`${TILE_HOST}/planet/v1/{z}/{x}/{y}.pbf`], attribution: 'OpenFreeMap' });
      return new Response(new Uint8Array(10));
    } finally {
      world.inflight--;
    }
  });

  const caches = new FakeCaches();
  const storage = new MemStorage();
  const store = new RegionStore(storage);
  const inner: BlockCache<string> = {
    keyKind: 'string',
    blockSize: () => BLOCK_BYTES,
    size: async () => undefined,
    get: async () => new Uint8Array(),
    prefetch: async () => {},
    clear: () => {}
  };
  const blocks = new PinnedBlockCache(inner, () => undefined, caches as unknown as CacheStorage);
  const warm = vi.fn(async (url: string, variable: string, signal: AbortSignal) => {
    world.onWarm(url);
    signal.throwIfAborted();
    const first = variable === 'wind_gusts_10m' ? 10 : 0;
    for (const n of [first, first + 1]) {
      const key = `${url}/block/${n}`;
      await blocks.prefetch(
        key,
        async () => {
          world.blockFetches.push(key);
          if (world.blockFails(key)) throw new Error('cut');
          return new Uint8Array(BLOCK_BYTES);
        },
        1000,
        signal
      );
    }
    signal.throwIfAborted();
  });

  const client = {
    get: vi.fn(async (url: string) => {
      world.requests.push(`GET ${url}`);
      const answer = world.pointAnswer(url);
      if (answer instanceof Error) throw answer;
      return { data: { from: url, at: world.now }, stale: false, fetchedAt: world.now, ...answer };
    })
  };

  const runsFor = (model: ModelInfo): Resolution => {
    const domain = model.domains[0];
    const latest: RunMeta = {
      reference: world.reference,
      validTimes: world.stepTimes,
      variables: new Set(['wind_u_component_10m', 'wind_v_component_10m', 'wind_gusts_10m', 'wave_height']),
      completed: true
    };
    const runs = {
      domain,
      latest,
      steps: world.stepTimes.map((time) => ({ time, run: world.reference })),
      variables: latest.variables,
      ...(world.offlineRuns ? { offline: { savedAt: 1 } } : {})
    };
    return { ok: true, source: { domain, runs, variable: '' } };
  };

  const visibility = new Visibility();
  const lock = { requested: 0, released: 0 };
  const wakeLock = new ScreenWakeLock(
    {
      request: async () => {
        lock.requested++;
        return {
          release: async () => {
            lock.released++;
          }
        };
      }
    },
    visibility
  );

  let ids = 0;
  const deps: DownloaderDeps = {
    fetch,
    caches: caches as unknown as CacheStorage,
    store,
    warm,
    blocks: {
      beginCapture: (name, urls) => {
        const capture = blocks.beginCapture(name, urls);
        return { end: capture.end, report: () => ({ ...capture.report(), bytes: capture.report().bytes * world.bytesFactor }) };
      }
    },
    client: client as unknown as DownloaderDeps['client'],
    pin,
    resolveSource: async (model) => runsFor(model),
    storage: { estimate: async () => ({ quota: 10e9, usage: 0 }), persist: async () => world.persisted },
    now: () => world.now,
    visibility,
    wakeLock,
    newId: () => `r${++ids}`,
    marks: () => []
  };

  const request: PlanRequest = {
    name: 'Rade de Brest',
    bbox: HARBOUR,
    windowHours: 48,
    layers: ['wind'],
    atmosphereModel: getModel('ecmwf_ifs')!,
    waveModel: getModel('ecmwf_wam')!,
    waypoints: [{ name: 'Brest', lat: 48.3805, lon: -4.5005 }],
    favourites: []
  };

  const downloader = new Downloader(deps);
  const download = async (patch: Partial<PlanRequest> = {}) => downloader.start(await downloader.plan({ ...request, ...patch }));
  const files = (ref = world.reference, times = world.stepTimes) => times.map((t) => omFileUrl('ecmwf_ifs025', ref, t));
  return { world, fetch, caches, store, storage, client, warm, visibility, lock, deps, request, downloader, download, files };
}

const tileTotal = regionTiles(HARBOUR, basemapZoomCeiling(HARBOUR)).length + rasterTiles(HARBOUR).length;
const gets = (requests: string[]) => requests.filter((r) => r.startsWith('GET ')).map((r) => r.slice(4));
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('plan', () => {
  it('estimates each part and reports the last covered time without downloading', async () => {
    const t = setup();
    const plan = await t.downloader.plan({ ...t.request, layers: ['wind', 'gust', 'waves'] });
    expect(plan.refusal).toBeNull();
    expect(plan.tiles).toBe(tileTotal);
    expect(plan.estimate.total).toBe(plan.estimate.basemap + plan.estimate.weather + plan.estimate.points);
    expect(plan.coverage.map((c) => [c.kind, c.end, c.shortened])).toEqual([
      ['atmosphere', t.world.stepTimes[1].toISOString(), true],
      ['waves', t.world.stepTimes[1].toISOString(), true]
    ]);
    expect(t.world.requests.every((r) => r.startsWith('HEAD '))).toBe(true);
    expect(t.caches.stores.size).toBe(0);
    expect(t.store.list()).toEqual([]);
  });

  it('refuses a wide area, offline runs, a full device and an unreachable file', async () => {
    const t = setup();
    expect((await t.downloader.plan({ ...t.request, bbox: [-8, 43, 1, 48] })).refusal).toBe('too-wide');
    t.world.offlineRuns = true;
    expect((await t.downloader.plan(t.request)).refusal).toBe('offline');
    t.world.offlineRuns = false;
    t.deps.storage = { estimate: async () => ({ quota: 1000, usage: 0 }) };
    expect((await t.downloader.plan(t.request)).refusal).toBe('storage-quota');
    t.world.respond = () => new Response(null, { status: 503 });
    const plan = await t.downloader.plan(t.request);
    expect(plan.refusal).toBe('network');
    expect(await t.downloader.start(plan)).toEqual({ status: 'refused', regionId: plan.manifest.id, refusal: 'network' });
  });

  it('takes the waypoints first, then the favourites nearest the centre, twelve at most', () => {
    const bbox: RegionBBox = [-6, 47, -2, 49];
    const waypoints = [1, 2, 3].map((i) => ({ name: `w${i}`, lat: 47.1, lon: -5.9 + i / 100 }));
    // Listed far to near: distance from the centre (48, -4) grows with the index
    const favourites = Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, lat: 48 + i / 100, lon: -4 })).reverse();
    const outside = { name: 'loin', lat: 10, lon: 10 };
    const names = selectPlaces(bbox, [...waypoints, outside], favourites).map((p) => p.name);
    expect(names).toEqual(['w1', 'w2', 'w3', 'f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8']);
  });
});

describe('download', () => {
  it('stores the sea marks of the area, and says when one is missing', async () => {
    const MARKS = 'https://app.test/seamarks/48_-5.json';
    const t = setup();
    t.deps.marks = (bbox) => (bbox[0] === HARBOUR[0] ? [MARKS] : []);
    expect((await t.download()).status).toBe('complete');
    expect(t.caches.urls('r1')).toContain(MARKS);
    t.world.respond = (url) => (url === MARKS ? new Response('', { status: 503 }) : undefined);
    expect(await t.download()).toMatchObject({ status: 'incomplete', stopReason: 'missing-items' });
    expect(t.store.get('r2')!.missing).toEqual([MARKS]);
  });

  it('stores tiles, steps and points, and counts what it stored', async () => {
    const t = setup();
    const states: string[] = [];
    t.downloader.subscribe((s) => states.push(`${s.phase}:${s.status}`));
    const result = await t.download();
    expect(result).toEqual({ status: 'complete', regionId: 'r1' });
    const region = t.store.get('r1')!;
    expect(regionState(region, new Date(NOW))).toBe('complete');
    expect(region.basemap).toEqual({ tileTemplate: `${TILE_HOST}/planet/v1/{z}/{x}/{y}.pbf`, maxZoom: 14, rasterMaxZoom: 6, attribution: 'OpenFreeMap' });
    const urls = t.caches.urls('r1');
    expect(urls.filter(isVectorTile)).toHaveLength(regionTiles(HARBOUR, 14).length);
    expect(urls.filter((u) => u.includes('/natural_earth/'))).toHaveLength(rasterTiles(HARBOUR).length);
    expect(urls).toContain(`${TILE_HOST}/sprites/v1/ofm@2x.png`);
    expect(urls).toContain(`${TILE_HOST}/fonts/Noto%20Sans%20Italic/8192-8447.pbf`);
    const assets = BASEMAP_ASSETS.styleUrls.length + 1 + 4 + 9;
    expect(region.progress.basemap.done).toBe(assets + tileTotal);
    expect(region.progress.basemap.total).toBe(assets + tileTotal);
    const stored = await Promise.all(urls.filter((u) => u.startsWith(TILE_HOST)).map(async (u) => (await t.caches.match(u, { cacheName: regionCacheName('r1') }))!.arrayBuffer()));
    expect(region.progress.basemap.bytes).toBe(stored.reduce((n, b) => n + b.byteLength, 0));

    expect(region.sources[0].files.map((f) => [f.url, f.variables])).toEqual(t.files().map((url) => [url, ['wind_speed_10m']]));
    expect(region.progress.weather).toEqual({ bytes: 4 * BLOCK_BYTES, done: 2, total: 2 });
    for (const file of t.files()) {
      expect((await t.caches.match(file, { cacheName: regionCacheName('r1') }))!.headers.get('X-Kornog-File-Size')).toBe('40000000');
      expect(urls.indexOf(file)).toBeLessThan(urls.indexOf(blockCacheUrl(`${file}/block/0`)));
    }

    const pinned = urls.filter((u) => u.includes('api.open-meteo.com'));
    expect(pinned).toHaveLength(3);
    expect(region.places[0].urls).toHaveLength(3);
    expect(region.progress.points.done).toBe(3);
    const bodies = await Promise.all(pinned.map(async (u) => (await t.caches.match(u, { cacheName: regionCacheName('r1') }))!.text()));
    expect(region.progress.points.bytes).toBe(bodies.reduce((n, b) => n + b.length, 0));

    expect(region.persisted).toBe(true);
    expect(t.lock).toEqual({ requested: 1, released: 1 });
    expect(states.at(-1)).toBe('points:complete');
    expect(states.findIndex((s) => s.startsWith('weather'))).toBeGreaterThan(states.lastIndexOf('basemap:downloading'));
  });

  it('downloads step by step in time order, wind first', async () => {
    const t = setup();
    await t.download({ layers: ['wind', 'gust', 'waves'] });
    const calls = t.warm.mock.calls.map(([url, variable]) => `${url.split('/')[4]} ${url.slice(-7)} ${variable}`);
    expect(calls).toEqual([
      'ecmwf_ifs025 0600.om wind_speed_10m',
      'ecmwf_ifs025 0600.om wind_gusts_10m',
      'ecmwf_wam025 0600.om wave_height',
      'ecmwf_ifs025 0900.om wind_speed_10m',
      'ecmwf_ifs025 0900.om wind_gusts_10m',
      'ecmwf_wam025 0900.om wave_height'
    ]);
    expect(t.store.get('r1')!.sources.map((s) => s.files[0].variables)).toEqual([['wind_speed_10m', 'wind_gusts_10m'], ['wave_height']]);
  });

  it('keeps at most four basemap requests in flight', async () => {
    const t = setup();
    await t.download();
    expect(t.world.peak).toBe(REGION_LIMITS.maxParallelBasemapRequests);
  });

  it('stores neither an opaque nor a failed tile, and lists both as missing', async () => {
    const t = setup();
    const notFound = `${TILE_HOST}/planet/v1/0/0/0.pbf`;
    let opaque = '';
    t.world.respond = (url) => {
      if (url === notFound) return new Response(null, { status: 404 });
      if (isVectorTile(url) && url.includes('/planet/v1/14/')) {
        opaque ||= url;
        if (url === opaque) return Object.defineProperty(new Response(new Uint8Array(1)), 'type', { value: 'opaque' });
      }
      return undefined;
    };
    const result = await t.download();
    expect(result).toEqual({ status: 'incomplete', regionId: 'r1', stopReason: 'missing-items' });
    const region = t.store.get('r1')!;
    expect([...region.missing].sort()).toEqual([notFound, opaque].sort());
    expect(regionState(region, new Date(NOW))).toBe('incomplete');
    expect(t.caches.urls('r1')).not.toContain(notFound);
    expect(t.caches.urls('r1')).not.toContain(opaque);
    // The rest went through
    expect(region.progress.weather.done).toBe(2);
  });

  it('retries a failed step once, then records it missing and goes on', async () => {
    const t = setup();
    const [first, second] = t.files();
    let failures = 0;
    t.world.blockFails = (key) => key === `${first}/block/0` && ++failures > 0;
    const result = await t.download();
    expect(result.status).toBe('incomplete');
    expect(failures).toBe(2);
    const region = t.store.get('r1')!;
    expect(region.sources[0].files.map((f) => f.variables)).toEqual([[], ['wind_speed_10m']]);
    expect(region.missing).toEqual([first]);
    expect(t.caches.urls('r1')).toContain(blockCacheUrl(`${second}/block/0`));
  });

  it('keeps a step that succeeds on the second attempt', async () => {
    const t = setup();
    let failed = false;
    t.world.blockFails = () => !failed && (failed = true);
    expect((await t.download()).status).toBe('complete');
  });

  it('cancels within the current file, keeps what is stored and resumes only what is missing', async () => {
    const t = setup();
    const [first, second] = t.files();
    t.world.onWarm = (url) => {
      if (url === second) t.downloader.cancel();
    };
    expect(await t.download()).toEqual({ status: 'incomplete', regionId: 'r1', stopReason: 'cancelled' });
    const cancelled = t.store.get('r1')!;
    expect(cancelled.complete).toBe(false);
    expect(cancelled.stopReason).toBe('cancelled');
    expect(cancelled.sources[0].files.map((f) => f.variables)).toEqual([['wind_speed_10m'], []]);
    expect(t.client.get).not.toHaveBeenCalled();
    expect(t.caches.urls('r1')).toContain(blockCacheUrl(`${first}/block/0`));

    const before = gets(t.world.requests);
    const counted = cancelled.progress.weather.bytes;
    t.world.requests.length = 0;
    t.world.blockFetches.length = 0;
    t.world.onWarm = () => {};
    const weather: number[] = [];
    t.downloader.subscribe((s) => weather.push(s.progress.weather.bytes));
    expect(await t.downloader.resume('r1')).toEqual({ status: 'complete', regionId: 'r1' });
    expect(gets(t.world.requests).filter((u) => before.includes(u))).toEqual([]);
    expect(t.world.requests.filter((r) => r.startsWith('HEAD '))).not.toContain(`HEAD ${first}`);
    expect(t.world.blockFetches).toEqual([`${second}/block/0`, `${second}/block/1`]);
    expect(Math.min(...weather)).toBe(counted);
    expect(t.store.get('r1')!.progress.weather.bytes).toBe(4 * BLOCK_BYTES);
  });

  it('resumes a tile download without asking again for what is stored', async () => {
    const t = setup();
    let tiles = 0;
    t.world.onFetch = (url) => {
      if (isVectorTile(url) && ++tiles === 5) t.downloader.cancel();
    };
    expect((await t.download()).status).toBe('incomplete');
    const held = new Set(t.caches.urls('r1'));
    expect(held.size).toBeGreaterThan(0);
    t.world.requests.length = 0;
    t.world.onFetch = () => {};
    expect((await t.downloader.resume('r1')).status).toBe('complete');
    expect(gets(t.world.requests).filter((u) => held.has(href(u)))).toEqual([]);
  });

  it('downloads everything again when the browser erased the cache', async () => {
    const t = setup();
    await t.download();
    await t.caches.delete(regionCacheName('r1'));
    await t.store.reconcile(t.caches);
    expect((await t.downloader.resume('r1')).status).toBe('complete');
    expect(t.store.get('r1')!.erased).toBe(false);
    expect(t.caches.urls('r1').filter(isVectorTile)).toHaveLength(regionTiles(HARBOUR, 14).length);
    expect(t.store.get('r1')!.progress.weather.bytes).toBe(4 * BLOCK_BYTES);
  });

  it('has the cache ready before the first manifest is saved', async () => {
    const t = setup();
    const seen: boolean[] = [];
    t.store.subscribe((list) => seen.push(list.every((r) => !r.erased && t.caches.stores.has(regionCacheName(r.id)))));
    await t.download();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
  });

  it('stops at the weather budget and names it', async () => {
    const t = setup();
    t.world.bytesFactor = REGION_LIMITS.maxWeatherBytes / BLOCK_BYTES;
    expect(await t.download()).toEqual({ status: 'incomplete', regionId: 'r1', stopReason: 'weather-budget' });
    expect(t.warm).toHaveBeenCalledTimes(1);
    expect(t.store.get('r1')).toMatchObject({ complete: false, stopReason: 'weather-budget' });
  });

  it('adds no further step when a download stopped by the weather budget is resumed', async () => {
    const t = setup();
    t.world.bytesFactor = REGION_LIMITS.maxWeatherBytes / BLOCK_BYTES;
    await t.download();
    t.warm.mockClear();
    expect(await t.downloader.resume('r1')).toMatchObject({ status: 'incomplete', stopReason: 'weather-budget' });
    expect(t.warm).not.toHaveBeenCalled();
  });

  it.each([
    ['a tile', isVectorTile],
    ['a weather block', (url: string) => url.startsWith('https://omfiles.local/')],
    ['a point forecast', (url: string) => url.includes('api.open-meteo.com')]
  ])('stops with a storage reason when %s does not fit', async (_what, full) => {
    const t = setup();
    t.caches.full = full;
    expect(await t.download()).toEqual({ status: 'incomplete', regionId: 'r1', stopReason: 'storage-full' });
    expect(t.store.get('r1')).toMatchObject({ complete: false, stopReason: 'storage-full' });
    expect(t.lock.released).toBe(1);
  });

  it('pauses while hidden and resumes when visible, releasing and asking for the wake lock again', async () => {
    const t = setup();
    let tiles = 0;
    t.world.onFetch = (url) => {
      if (isVectorTile(url) && ++tiles === 3) t.visibility.set('hidden');
    };
    const done = t.download();
    await tick();
    const paused = t.fetch.mock.calls.length;
    await tick();
    expect(t.fetch.mock.calls.length).toBe(paused);
    expect(t.downloader.state?.status).toBe('paused');
    expect(t.lock).toEqual({ requested: 1, released: 1 });
    t.visibility.set('visible');
    expect((await done).status).toBe('complete');
    expect(t.lock).toEqual({ requested: 2, released: 2 });
  });

  it('asks again for a tile cut by a switch to another app', async () => {
    const t = setup();
    let cut = false;
    t.world.respond = (url) => {
      if (cut || !isVectorTile(url)) return undefined;
      cut = true;
      t.visibility.set('hidden');
      setTimeout(() => t.visibility.set('visible'), 2);
      throw new TypeError('Load failed');
    };
    expect((await t.download()).status).toBe('complete');
  });

  it('records a refused persistence request', async () => {
    const t = setup();
    t.world.persisted = false;
    await t.download();
    expect(t.store.get('r1')!.persisted).toBe(false);
  });

  it('pins the two forecasts of an inland place whose marine request is refused', async () => {
    const t = setup();
    const marine = marineUrl(48.3805, -4.5005);
    t.world.pointAnswer = (url) => (url === marine ? new UpstreamError(400, 'No data') : {});
    expect((await t.download()).status).toBe('complete');
    const region = t.store.get('r1')!;
    expect(region.places[0].urls).toHaveLength(2);
    expect(region.places[0].urls).not.toContain(marine);
    expect(t.caches.urls('r1')).not.toContain(href(marine));
    expect(region.missing).toEqual([]);
  });

  it('does not pin a stale answer', async () => {
    const t = setup();
    const wind = forecastWindUrl(48.3805, -4.5005);
    t.world.pointAnswer = (url) => (url === wind ? { stale: true, fetchedAt: NOW - 2 * HOUR } : {});
    expect((await t.download()).status).toBe('incomplete');
    expect(t.caches.urls('r1')).not.toContain(href(wind));
    expect(t.store.get('r1')!.missing).toEqual([wind]);
  });

  it('keeps a recent answer flagged stale only because the connection reads offline', async () => {
    const t = setup();
    t.world.pointAnswer = () => ({ stale: true, fetchedAt: NOW - 60_000 });
    expect((await t.download()).status).toBe('complete');
    expect(t.store.get('r1')!.missing).toEqual([]);
    expect(t.caches.urls('r1').filter((u) => u.includes('api.open-meteo.com'))).toHaveLength(3);
  });

  it.each([
    ['the basemap', (url: string) => isVectorTile(url), false],
    ['the last point forecast', (url: string) => url.includes('marine-api'), false],
    ['an update', (url: string) => url.endsWith('.om'), true]
  ])('stops without bringing back a region deleted from another tab during %s', async (_when, at, updating) => {
    const t = setup();
    if (updating) {
      await t.download();
      t.world.now = NOW + 12 * HOUR;
      t.world.reference = new Date(NOW + 6 * HOUR);
      t.world.stepTimes = [new Date(NOW + 12 * HOUR)];
    }
    let deleted = false;
    const elsewhere = (url: string) => {
      if (deleted || !at(url)) return;
      deleted = true;
      void t.caches.delete(regionCacheName('r1'));
      new RegionStore(t.storage).remove('r1');
    };
    t.world.onFetch = elsewhere;
    t.world.onWarm = elsewhere;
    t.world.pointAnswer = (url) => (elsewhere(url), {});
    const result = updating ? await t.downloader.update('r1') : await t.download();
    expect(deleted).toBe(true);
    expect(result).toEqual({ status: 'incomplete', regionId: 'r1', stopReason: 'cancelled' });
    expect(new RegionStore(t.storage).list()).toEqual([]);
    expect(t.caches.stores.has(regionCacheName('r1'))).toBe(false);
  });

  it('runs one download at a time', async () => {
    const t = setup();
    const plan = await t.downloader.plan(t.request);
    const other = await t.downloader.plan(t.request);
    const first = t.downloader.start(plan);
    expect(t.downloader.activeRegionId).toBe('r1');
    expect(await t.downloader.start(other)).toEqual({ status: 'refused', regionId: 'r2', refusal: 'busy' });
    await first;
    expect(t.downloader.activeRegionId).toBeNull();
  });
});

describe('update', () => {
  const newerRun = (t: ReturnType<typeof setup>) => {
    t.world.now = NOW + 12 * HOUR;
    t.world.reference = new Date(NOW + 6 * HOUR);
    t.world.stepTimes = [new Date(NOW + 12 * HOUR), new Date(NOW + 15 * HOUR)];
  };

  it('deletes the old files only once the new run is complete, and keeps the tiles', async () => {
    const t = setup();
    await t.download();
    const old = t.files();
    newerRun(t);
    const fresh = t.files();
    const oldHeldMidway: boolean[] = [];
    t.world.onWarm = () => oldHeldMidway.push(t.caches.urls('r1').includes(blockCacheUrl(`${old[0]}/block/0`)));
    t.world.requests.length = 0;
    expect(await t.downloader.update('r1')).toEqual({ status: 'complete', regionId: 'r1' });
    expect(oldHeldMidway).toEqual([true, true]);
    expect(gets(t.world.requests).filter((u) => u.startsWith(TILE_HOST))).toEqual([]);
    const region = t.store.get('r1')!;
    expect(region.sources[0].files.map((f) => f.url)).toEqual(fresh);
    expect(region.nextSources).toBeUndefined();
    expect(region.update).toBeUndefined();
    expect(region.savedAt).toBe(t.world.now);
    expect(region.progress.weather.bytes).toBe(4 * BLOCK_BYTES);
    const urls = t.caches.urls('r1');
    for (const url of old) {
      expect(urls).not.toContain(url);
      expect(urls).not.toContain(blockCacheUrl(`${url}/block/0`));
    }
    expect(urls).toContain(fresh[0]);
    expect(urls.filter(isVectorTile)).toHaveLength(regionTiles(HARBOUR, 14).length);
    // The points are asked again
    expect(gets(t.world.requests).filter((u) => u.includes('api.open-meteo.com'))).toHaveLength(3);
  });

  it('leaves the old forecast readable when it fails, and finishes on resume', async () => {
    const t = setup();
    await t.download();
    const old = t.files();
    const savedAt = t.store.get('r1')!.savedAt;
    newerRun(t);
    const fresh = t.files();
    t.world.blockFails = (key) => key.startsWith(fresh[1]);
    expect(await t.downloader.update('r1')).toEqual({ status: 'incomplete', regionId: 'r1', stopReason: 'missing-items' });
    let region = t.store.get('r1')!;
    expect(region.sources[0].files.map((f) => [f.url, f.variables.length])).toEqual(old.map((u) => [u, 1]));
    expect(region.complete).toBe(true);
    expect(region.missing).toEqual([]);
    expect(region.savedAt).toBe(savedAt);
    expect(region.nextSources![0].files.map((f) => f.variables.length)).toEqual([1, 0]);
    expect(t.caches.urls('r1')).toContain(blockCacheUrl(`${old[0]}/block/0`));

    t.world.blockFails = () => false;
    t.world.blockFetches.length = 0;
    expect((await t.downloader.resume('r1')).status).toBe('complete');
    expect(t.world.blockFetches).toEqual([`${fresh[1]}/block/0`, `${fresh[1]}/block/1`]);
    region = t.store.get('r1')!;
    expect(region.sources[0].files.map((f) => f.url)).toEqual(fresh);
    expect(t.caches.urls('r1')).not.toContain(old[0]);
  });

  it('never stores an incomplete region as complete while its update is running', async () => {
    const t = setup();
    const lost = `${TILE_HOST}/planet/v1/0/0/0.pbf`;
    t.world.respond = (url) => (url === lost ? new Response(null, { status: 404 }) : undefined);
    await t.download();
    newerRun(t);
    // What a tab closed at any of these moments would leave behind
    const stored: string[] = [];
    const look = () => stored.push(regionState(new RegionStore(t.storage).get('r1')!, new Date(NOW)));
    t.world.onFetch = (url) => {
      if (url === lost) look();
    };
    t.world.onWarm = look;
    await t.downloader.update('r1');
    expect(stored).toEqual(['incomplete', 'incomplete', 'incomplete']);
  });

  it.each([0, 4 * HOUR])('fetches no block again and deletes nothing when no newer run is out (%i ms later)', async (later) => {
    const t = setup();
    await t.download();
    const before = t.caches.urls('r1').sort();
    t.world.now += later;
    t.world.blockFetches.length = 0;
    expect((await t.downloader.update('r1')).status).toBe('complete');
    expect(t.world.blockFetches).toEqual([]);
    expect(t.caches.urls('r1').sort()).toEqual(before);
    const region = t.store.get('r1')!;
    expect(region.sources[0].files.map((f) => [f.url, f.variables])).toEqual(t.files().map((u) => [u, ['wind_speed_10m']]));
    expect(regionState(region, new Date(NOW))).toBe('complete');
  });

  it('no longer claims complete when the cache is gone and the update stops', async () => {
    const t = setup();
    await t.download();
    await t.caches.delete(regionCacheName('r1'));
    newerRun(t);
    t.world.blockFails = () => true;
    expect((await t.downloader.update('r1')).status).toBe('incomplete');
    expect(t.store.get('r1')!.complete).toBe(false);
  });

  it('refuses to update a region that no longer exists', async () => {
    const t = setup();
    expect(await t.downloader.update('nope')).toEqual({ status: 'refused', regionId: 'nope', refusal: 'unknown-region' });
  });
});

describe('remove', () => {
  it('deletes the cache and the manifest, also when the region was erased', async () => {
    const t = setup();
    await t.download();
    await t.download();
    await t.downloader.remove('r1');
    expect(t.caches.stores.has(regionCacheName('r1'))).toBe(false);
    expect(t.store.get('r1')).toBeUndefined();

    await t.caches.delete(regionCacheName('r2'));
    await t.store.reconcile(t.caches);
    expect(t.store.get('r2')!.erased).toBe(true);
    await t.downloader.remove('r2');
    expect(t.store.list()).toEqual([]);
  });

  it('stops a download in progress first', async () => {
    const t = setup();
    const done = t.download();
    await tick();
    await t.downloader.remove('r1');
    await done;
    expect(t.caches.stores.size).toBe(0);
    expect(t.store.list()).toEqual([]);
  });
});

describe('a route kept for the sea', () => {
  const TRACK = [{ lat: 48.38, lon: -4.5 }, { lat: 48.33, lon: -4.6 }, { lat: 48.28, lon: -4.6 }];
  const ALONG = 'https://api.open-meteo.com/v1/forecast?latitude=48.3800,48.2800&longitude=-4.5000,-4.6000&hourly=wind_speed_10m&forecast_days=2';
  const route = { name: 'Brest – Camaret', track: TRACK, answers: [{ url: ALONG, cost: 2 }] };

  it('keeps the chart around the track, the forecast along it and that of places on it, without any field of the map', async () => {
    const t = setup();
    const MARKS = 'https://app.test/seamarks/48_-5.json';
    t.deps.marks = () => [MARKS];
    const plan = await t.downloader.planRoute(route);
    expect(plan.refusal).toBeNull();
    expect(plan.tiles).toBeLessThanOrEqual(MAX_ROUTE_TILES);
    expect(t.world.requests).toEqual([]);
    expect(await t.downloader.start(plan)).toEqual({ status: 'complete', regionId: plan.manifest.id });
    const kept = t.store.get(plan.manifest.id)!;
    expect(kept.route!.answers).toEqual(route.answers);
    expect(kept.basemap!.maxZoom).toBe(14);
    expect(kept.sources).toEqual([]);
    expect(kept.places.length).toBeGreaterThan(1);
    expect(kept.places.length).toBeLessThanOrEqual(REGION_LIMITS.maxPlaces);
    const urls = t.caches.urls(kept.id);
    expect(urls.filter(isVectorTile).length).toBe(routeTiles(TRACK).tiles.length);
    for (const url of [ALONG, MARKS, forecastWindUrl(kept.places[0].lat, kept.places[0].lon)]) expect(urls).toContain(new URL(url).href);
    expect(t.world.peak).toBeLessThanOrEqual(REGION_LIMITS.maxParallelBasemapRequests);
    // The stored index is read back whole
    expect(new RegionStore(t.storage).get(kept.id)?.route?.track.length).toBe(TRACK.length);
  });

  it('kept again, renews the forecast and asks no tile twice', async () => {
    const t = setup();
    await t.downloader.start(await t.downloader.planRoute(route));
    t.world.requests.length = 0;
    t.world.now += 6 * HOUR;
    const plan = await t.downloader.planRoute(route);
    expect((await t.downloader.start(plan)).status).toBe('complete');
    expect(gets(t.world.requests).filter(isVectorTile)).toEqual([]);
    expect(gets(t.world.requests)).toContain(ALONG);
    expect(t.caches.urls(plan.manifest.id)).toContain(new URL(ALONG).href);
    expect(t.store.list().length).toBe(1);
    expect(t.store.get(plan.manifest.id)!.savedAt).toBe(t.world.now);
  });

  it('renewed without network, leaves the forecast kept before', async () => {
    const t = setup();
    const plan = await t.downloader.planRoute(route);
    await t.downloader.start(plan);
    t.world.now += 6 * HOUR;
    t.world.pointAnswer = () => new Error('cut');
    expect((await t.downloader.start(await t.downloader.planRoute(route))).status).toBe('incomplete');
    const kept = t.store.get(plan.manifest.id)!;
    expect(kept.savedAt).toBe(NOW);
    expect(t.caches.urls(kept.id)).toContain(new URL(ALONG).href);
  });

  // Asked another day, the plan has other addresses: more days of forecast
  const LATER = ALONG.replace(/forecast_days=\d+/, 'forecast_days=9');
  const reader = (t: ReturnType<typeof setup>) => new PinnedResponseCache({ get: async () => undefined, set: async () => {} }, t.store, t.caches as unknown as PinnedCaches);

  it('renewed another day and cut, still gives the forecast kept before, then only the new one', async () => {
    expect(LATER).not.toBe(ALONG);
    const t = setup();
    const plan = await t.downloader.planRoute(route);
    await t.downloader.start(plan);
    const { lat, lon } = t.store.get(plan.manifest.id)!.places[0];
    const found = async () => Promise.all([reader(t).near(LATER), reader(t).near(forecastWindUrl(lat + 0.01, lon), 5)]).then((l) => l.map((e) => e?.savedAt));
    expect(await found()).toEqual([NOW, NOW]);

    t.world.now += 24 * HOUR;
    t.world.pointAnswer = () => new Error('cut');
    const later = { ...route, answers: [{ url: LATER, cost: 2 }] };
    // Twice: a second failure must not lose what the first one kept
    for (let i = 0; i < 2; i++) expect((await t.downloader.start(await t.downloader.planRoute(later))).status).toBe('incomplete');
    expect(await found()).toEqual([NOW, NOW]);
    // And after the app is opened again
    expect(new RegionStore(t.storage).get(plan.manifest.id)?.previousUrls).toContain(ALONG);

    t.world.pointAnswer = () => ({});
    expect((await t.downloader.start(await t.downloader.planRoute(later))).status).toBe('complete');
    expect(await found()).toEqual([t.world.now, t.world.now]);
    expect(t.caches.urls(plan.manifest.id)).not.toContain(new URL(ALONG).href);
    expect(t.store.get(plan.manifest.id)!.previousUrls).toBeUndefined();
  });

  it('keeps the last five routes and the one being sailed, and names those it removes', async () => {
    const t = setup();
    await t.download();
    const ids: string[] = [];
    const gone: string[][] = [];
    for (let i = 0; i < 7; i++) {
      t.world.now += HOUR;
      const plan = await t.downloader.planRoute({ ...route, name: `Route ${i}`, track: TRACK.map((p) => ({ ...p, lon: p.lon - i / 100 })) });
      ids.push(plan.manifest.id);
      await t.downloader.start(plan);
      gone.push(await t.downloader.pruneRoutes([ids[0]]));
    }
    expect(t.store.list().map((r) => r.id)).toEqual(['r1', ids[0], ...ids.slice(2)]);
    expect(gone).toEqual([[], [], [], [], [], [], ['Route 1']]);
    expect(t.caches.stores.has(regionCacheName(ids[1]))).toBe(false);
  });
});
