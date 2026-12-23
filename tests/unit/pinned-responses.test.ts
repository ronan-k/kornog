import { describe, expect, it, vi } from 'vitest';
import { MemoryCache } from '../../src/data/cache';
import { PointClient } from '../../src/data/point-client';
import { pin, PinnedResponseCache, SAVED_AT_HEADER, type PinnedCaches } from '../../src/offline/pinned-responses';
import { regionCacheName, type RegionManifest } from '../../src/offline/regions';
import { RegionStore } from '../../src/offline/store';

const URL_A = 'https://api.open-meteo.com/v1/forecast?latitude=48.38&longitude=-4.49';
const HOUR = 3_600_000;

class FakeCaches implements PinnedCaches {
  stores = new Map<string, Map<string, Response>>();
  open = vi.fn(async (name: string) => {
    const store = this.stores.get(name) ?? new Map<string, Response>();
    this.stores.set(name, store);
    return {
      put: async (key: RequestInfo | URL, response: Response) => {
        store.set(String(key), response);
      }
    };
  });
  match = vi.fn(async (url: string, { cacheName }: { cacheName: string }) => this.stores.get(cacheName)?.get(url)?.clone());
}

function manifest(id: string, extra: Partial<RegionManifest> = {}): RegionManifest {
  const none = { bytes: 0, done: 0, total: 0 };
  return {
    id,
    name: id,
    bbox: [-5, 48, -4, 49],
    createdAt: 1,
    savedAt: 1,
    windowHours: 48,
    layers: ['wind'],
    sources: [],
    places: [],
    progress: { basemap: none, weather: none, points: none },
    missing: [],
    complete: true,
    erased: false,
    persisted: true,
    ...extra
  };
}

function setup(regions: RegionManifest[] = [manifest('a')], now: () => number = () => HOUR) {
  const values = new Map<string, string>();
  const store = new RegionStore({ getItem: (k) => values.get(k) ?? null, setItem: (k, v) => void values.set(k, v) });
  for (const r of regions) store.save(r);
  const inner = new MemoryCache(now);
  const caches = new FakeCaches();
  return { inner, caches, cache: new PinnedResponseCache(inner, store, caches) };
}

describe('PinnedResponseCache', () => {
  it('returns a URL found only in a region cache, with its pinned save time', async () => {
    const { caches, cache } = setup();
    await pin(caches, regionCacheName('a'), URL_A, { v: 'pinned' }, 1234);
    expect(await cache.get(URL_A)).toEqual({ key: URL_A, savedAt: 1234, data: { v: 'pinned' } });
    expect(caches.stores.get(regionCacheName('a'))?.get(URL_A)?.headers.get(SAVED_AT_HEADER)).toBe('1234');
  });

  it('returns whichever of the inner and pinned entries is newer', async () => {
    const { inner, caches, cache } = setup([manifest('a')], () => 2 * HOUR);
    await inner.set(URL_A, { v: 'inner' });
    await pin(caches, regionCacheName('a'), URL_A, { v: 'pinned' }, HOUR);
    expect((await cache.get(URL_A))?.data).toEqual({ v: 'inner' });
    await pin(caches, regionCacheName('a'), URL_A, { v: 'pinned' }, 3 * HOUR);
    expect((await cache.get(URL_A))?.data).toEqual({ v: 'pinned' });
  });

  it('returns the newest of several regions', async () => {
    const { caches, cache } = setup([manifest('a'), manifest('b'), manifest('c')]);
    await pin(caches, regionCacheName('a'), URL_A, 'a', 10);
    await pin(caches, regionCacheName('b'), URL_A, 'b', 30);
    await pin(caches, regionCacheName('c'), URL_A, 'c', 20);
    expect((await cache.get(URL_A))?.data).toBe('b');
  });

  it('returns undefined for a URL held nowhere, without creating a cache', async () => {
    const { caches, cache } = setup();
    expect(await cache.get(URL_A)).toBeUndefined();
    expect(caches.open).not.toHaveBeenCalled();
  });

  it('does not touch the caches when the store has no region', async () => {
    const { caches, cache } = setup([]);
    expect(await cache.get(URL_A)).toBeUndefined();
    expect(caches.match).not.toHaveBeenCalled();
    expect(caches.open).not.toHaveBeenCalled();
  });

  it('skips erased regions', async () => {
    const { caches, cache } = setup([manifest('a', { erased: true })]);
    await pin(caches, regionCacheName('a'), URL_A, 'gone', 10);
    expect(await cache.get(URL_A)).toBeUndefined();
    expect(caches.match).not.toHaveBeenCalled();
  });

  it('writes to the inner cache only', async () => {
    const { inner, caches, cache } = setup();
    await cache.set(URL_A, { v: 1 });
    expect((await inner.get(URL_A))?.data).toEqual({ v: 1 });
    expect(caches.open).not.toHaveBeenCalled();
  });

  it.each([
    ['a corrupt body', new Response('{"v":', { headers: { [SAVED_AT_HEADER]: '10' } })],
    ['no save time', new Response('{}')],
    ['an empty save time', new Response('{}', { headers: { [SAVED_AT_HEADER]: '' } })],
    ['an invalid save time', new Response('{}', { headers: { [SAVED_AT_HEADER]: 'yesterday' } })],
    ['an error status', new Response('{}', { status: 500, headers: { [SAVED_AT_HEADER]: '10' } })]
  ])('treats a pinned response with %s as absent', async (_name, response) => {
    const { caches, cache } = setup();
    caches.stores.set(regionCacheName('a'), new Map([[URL_A, response]]));
    expect(await cache.get(URL_A)).toBeUndefined();
  });

  it('treats a Cache API error as absent and keeps the inner entry', async () => {
    const { inner, caches, cache } = setup();
    caches.match.mockRejectedValue(new DOMException('denied', 'SecurityError'));
    expect(await cache.get(URL_A)).toBeUndefined();
    await inner.set(URL_A, 'inner');
    expect((await cache.get(URL_A))?.data).toBe('inner');
  });

  it('lets pin report a write failure to its caller', async () => {
    const caches = new FakeCaches();
    caches.open.mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    await expect(pin(caches, regionCacheName('a'), URL_A, {}, 1)).rejects.toMatchObject({ name: 'QuotaExceededError' });
  });

  it('works without a Cache API', async () => {
    const store = { list: () => [manifest('a')] };
    expect(await new PinnedResponseCache(new MemoryCache(), store, undefined).get(URL_A)).toBeUndefined();
  });
});

describe('PinnedResponseCache under PointClient', () => {
  const now = () => 100 * HOUR;

  it('serves the pinned entry as stale when the network fails', async () => {
    const { caches, cache } = setup([manifest('a')], now);
    await pin(caches, regionCacheName('a'), URL_A, { v: 'pinned' }, HOUR);
    const fetcher = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const client = new PointClient({ cache, fetcher, now });
    expect(await client.get(URL_A, { cost: 1 })).toEqual({ data: { v: 'pinned' }, stale: true, fetchedAt: HOUR });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('prefers the network once the TTL has expired and writes to the inner cache only', async () => {
    const { inner, caches, cache } = setup([manifest('a')], now);
    await pin(caches, regionCacheName('a'), URL_A, { v: 'pinned' }, HOUR);
    caches.open.mockClear();
    const client = new PointClient({ cache, fetcher: async () => new Response('{"v":"live"}'), now });
    expect(await client.get(URL_A, { cost: 1 })).toEqual({ data: { v: 'live' }, stale: false, fetchedAt: now() });
    expect((await inner.get(URL_A))?.data).toEqual({ v: 'live' });
    expect(caches.open).not.toHaveBeenCalled();
    expect(await caches.stores.get(regionCacheName('a'))?.get(URL_A)?.clone().json()).toEqual({ v: 'pinned' });
    expect((await cache.get(URL_A))?.data).toEqual({ v: 'live' });
  });
});

describe('a kept answer that is not the very one asked', () => {
  const now = () => 100 * HOUR;
  const plan = (days: string) => `https://api.open-meteo.com/v1/forecast?latitude=48.3800,48.2800&longitude=-4.4900,-4.6000&hourly=wind_speed_10m&${days}`;
  const place = (lat: string, lon: string) => `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=wind_speed_10m&forecast_days=16`;
  const KEPT = place('48.4000', '-4.5000');
  const region = manifest('a', { route: { track: [], answers: [{ url: plan('forecast_days=3'), cost: 1 }] }, places: [{ name: '', lat: 48.4, lon: -4.5, urls: [KEPT] }] });
  const cut = async () => {
    throw new TypeError('Failed to fetch');
  };

  it('is the same request made on another day: found without network, as a copy with its date', async () => {
    const { caches, cache } = setup([region], now);
    await pin(caches, regionCacheName('a'), plan('forecast_days=3'), { v: 'kept' }, 99.9 * HOUR);
    const client = new PointClient({ cache, fetcher: cut, now });
    expect(await client.get(plan('forecast_days=2&past_days=1'), { cost: 1 })).toEqual({ data: { v: 'kept' }, stale: true, fetchedAt: 99.9 * HOUR });
    await expect(client.get(plan('forecast_days=2').replace('48.3800', '48.3900'), { cost: 1 })).rejects.toThrow();
  });

  it('is the same request made before its zone was asked: a route kept by an older Kornog still opens at sea', async () => {
    const { caches, cache } = setup([region], now);
    await pin(caches, regionCacheName('a'), plan('forecast_days=3'), { v: 'kept' }, 99.9 * HOUR);
    const client = new PointClient({ cache, fetcher: cut, now });
    expect((await client.get(plan('timezone=auto&forecast_days=3'), { cost: 1 })).data).toEqual({ v: 'kept' });
  });

  it('never stands in for an answer the network can give', async () => {
    const { caches, cache } = setup([region], now);
    await pin(caches, regionCacheName('a'), plan('forecast_days=3'), { v: 'kept' }, 99.9 * HOUR);
    const client = new PointClient({ cache, fetcher: async () => new Response('{"v":"live"}'), now });
    expect((await client.get(plan('forecast_days=2'), { cost: 1 })).data).toEqual({ v: 'live' });
  });

  it('is that of a place nearby only for whom accepts it, with the distance', async () => {
    const { caches, cache } = setup([region], now);
    await pin(caches, regionCacheName('a'), KEPT, { v: 'near' }, HOUR);
    const client = new PointClient({ cache, fetcher: cut, now });
    const asked = place('48.4500', '-4.5000');
    await expect(client.get(asked, { cost: 1 })).rejects.toThrow();
    const r = await client.get(asked, { cost: 1, nearKm: 10 });
    expect(r).toMatchObject({ data: { v: 'near' }, stale: true, fetchedAt: HOUR });
    expect(r.awayKm).toBeCloseTo(5.6, 0);
    await expect(client.get(place('48.6000', '-4.5000'), { cost: 1, nearKm: 10 })).rejects.toThrow();
  });
});
