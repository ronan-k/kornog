import { describe, expect, it, vi } from 'vitest';
import type { BlockCache } from '@openmeteo/weather-map-layer';
import { PinnedBlockCache, blockCacheUrl, setPinnedFileStore, storedRegionCache } from '../../src/offline/pinned-blocks';

const FILE = 'https://openmeteo.s3.amazonaws.com/data_spatial/model/2026/12/22/0000Z/2026-12-22T0600.om';
const OTHER = 'https://openmeteo.s3.amazonaws.com/data_spatial/model/2026/12/22/0000Z/2026-12-22T0900.om';
const REGION = 'kornog-offline-r1';
const key = (n: number, file = FILE) => `${file}/block/${n}`;

class FakeCache {
  entries = new Map<string, Response>();
  failPut: Error | null = null;
  async match(url: string): Promise<Response | undefined> {
    return this.entries.get(url)?.clone();
  }
  async put(url: string, response: Response): Promise<void> {
    if (this.failPut) throw this.failPut;
    this.entries.set(url, response);
  }
}

class FakeCaches {
  stores = new Map<string, FakeCache>();
  open = vi.fn(async (name: string) => this.cache(name) as unknown as Cache);
  match = vi.fn(async (url: RequestInfo | URL, options?: MultiCacheQueryOptions) =>
    this.stores.get(options?.cacheName ?? '')?.match(String(url))
  );
  cache(name: string): FakeCache {
    let c = this.stores.get(name);
    if (!c) this.stores.set(name, (c = new FakeCache()));
    return c;
  }
  seed(name: string, k: string, bytes: number[], headers: Record<string, string> = {}): void {
    this.cache(name).entries.set(blockCacheUrl(k), new Response(new Uint8Array(bytes), { headers }));
  }
}

function fakeInner(): BlockCache<string> {
  return {
    keyKind: 'string',
    blockSize: () => 1024,
    size: vi.fn(async () => 77),
    get: vi.fn(async () => new Uint8Array([9])),
    prefetch: vi.fn(async () => {}),
    clear: vi.fn()
  };
}

function setup(pinnedFiles: string[] = []) {
  const inner = fakeInner();
  const caches = new FakeCaches();
  const blocks = new PinnedBlockCache(inner, (url) => (pinnedFiles.includes(url) ? REGION : undefined), caches);
  return { inner, caches, blocks };
}

const fetchOf = (...bytes: number[]) => vi.fn(async (_signal?: AbortSignal) => new Uint8Array(bytes));

describe('PinnedBlockCache reads', () => {
  it('uses the synthetic block URL of the library', () => {
    expect(blockCacheUrl(key(2))).toBe(`https://omfiles.local/cache/${encodeURIComponent(key(2))}`);
  });

  it('keeps the key kind and block size of the inner cache', () => {
    const { blocks } = setup();
    expect(blocks.keyKind).toBe('string');
    expect(blocks.blockSize()).toBe(1024);
  });

  it('returns a block of a pinned file from the region cache without fetching', async () => {
    const { blocks, caches, inner } = setup([FILE]);
    caches.seed(REGION, key(1), [1, 2, 3]);
    const fetchFn = fetchOf(0);
    expect(await blocks.get(key(1), fetchFn, 100)).toEqual(new Uint8Array([1, 2, 3]));
    await blocks.prefetch(key(1), fetchFn, 100);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(inner.get).not.toHaveBeenCalled();
    expect(inner.prefetch).not.toHaveBeenCalled();
    expect(caches.open).not.toHaveBeenCalled();
  });

  it('sends a block of an unpinned file to the inner cache without touching CacheStorage', async () => {
    const { blocks, caches, inner } = setup([OTHER]);
    const fetchFn = fetchOf(0);
    const signal = new AbortController().signal;
    expect(await blocks.get(key(1), fetchFn, 100, signal)).toEqual(new Uint8Array([9]));
    await blocks.prefetch(key(1), fetchFn, 100, signal);
    expect(await blocks.size(key(0))).toBe(77);
    expect(inner.get).toHaveBeenCalledWith(key(1), fetchFn, 100, signal);
    expect(inner.prefetch).toHaveBeenCalledWith(key(1), fetchFn, 100, signal);
    expect(caches.match).not.toHaveBeenCalled();
    expect(caches.open).not.toHaveBeenCalled();
  });

  it('falls through to the inner cache when the block of a pinned file is missing', async () => {
    const { blocks, caches, inner } = setup([FILE]);
    const fetchFn = fetchOf(0);
    expect(await blocks.get(key(1), fetchFn, 100)).toEqual(new Uint8Array([9]));
    await blocks.prefetch(key(1), fetchFn, 100);
    expect(await blocks.size(key(0))).toBe(77);
    expect(inner.get).toHaveBeenCalledTimes(1);
    expect(inner.prefetch).toHaveBeenCalledTimes(1);
    expect(caches.stores.has(REGION)).toBe(false);
  });

  it('falls through when CacheStorage fails', async () => {
    const { blocks, caches } = setup([FILE]);
    caches.match.mockRejectedValue(new Error('denied'));
    expect(await blocks.get(key(1), fetchOf(0))).toEqual(new Uint8Array([9]));
  });

  it('returns the stored file size of a pinned file', async () => {
    const { blocks, caches, inner } = setup([FILE]);
    caches.seed(REGION, key(0), [1], { 'X-Om-File-Size': '123456' });
    expect(await blocks.size(key(0))).toBe(123456);
    expect(inner.size).not.toHaveBeenCalled();
  });

  it('rejects get on an aborted signal for a pinned block', async () => {
    const { blocks, caches } = setup([FILE]);
    caches.seed(REGION, key(1), [1]);
    await expect(blocks.get(key(1), fetchOf(0), 100, AbortSignal.abort())).rejects.toThrow();
  });

  it('clears only the inner cache', async () => {
    const { blocks, caches, inner } = setup([FILE]);
    caches.seed(REGION, key(1), [1]);
    await blocks.clear();
    expect(inner.clear).toHaveBeenCalled();
    expect(caches.cache(REGION).entries.size).toBe(1);
  });
});

describe('PinnedBlockCache capture', () => {
  it('writes a fetched block to the region cache only, with the library headers', async () => {
    const { blocks, caches, inner } = setup();
    const capture = blocks.beginCapture(REGION, [FILE]);
    expect(await blocks.get(key(0), fetchOf(1, 2, 3), 5000)).toEqual(new Uint8Array([1, 2, 3]));
    await blocks.prefetch(key(1), fetchOf(4, 5), 5000);
    const stored = caches.cache(REGION).entries.get(blockCacheUrl(key(0)))!;
    expect(stored.status).toBe(200);
    expect(stored.headers.get('X-Om-File-Size')).toBe('5000');
    expect(Number(stored.headers.get('X-Om-Created-At'))).toBeGreaterThan(0);
    expect(stored.headers.get('Content-Length')).toBe('3');
    expect(stored.headers.get('X-Om-Block-Key')).toBe(key(0));
    expect(new Uint8Array(await stored.clone().arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect([...caches.stores.keys()]).toEqual([REGION]);
    expect(inner.get).not.toHaveBeenCalled();
    expect(inner.prefetch).not.toHaveBeenCalled();
    expect(capture.report()).toEqual({ blocks: 2, bytes: 5, failures: 0, quotaExceeded: false });
    expect(await blocks.size(key(0))).toBe(5000);
  });

  it('leaves files outside the capture alone and stops at end()', async () => {
    const { blocks, inner } = setup();
    const capture = blocks.beginCapture(REGION, [FILE]);
    await blocks.get(key(0, OTHER), fetchOf(1));
    capture.end();
    await blocks.get(key(0), fetchOf(1));
    expect(inner.get).toHaveBeenCalledTimes(2);
    expect(capture.report().blocks).toBe(0);
  });

  it('counts a failing fetch and lets prefetch resolve', async () => {
    const { blocks, caches } = setup();
    const capture = blocks.beginCapture(REGION, [FILE]);
    const failing = async () => Promise.reject(new Error('offline'));
    await expect(blocks.prefetch(key(1), failing, 100)).resolves.toBeUndefined();
    await expect(blocks.get(key(2), failing, 100)).rejects.toThrow('offline');
    expect(capture.report()).toEqual({ blocks: 0, bytes: 0, failures: 2, quotaExceeded: false });
    expect(caches.cache(REGION).entries.size).toBe(0);
  });

  it('counts a failed write and reports a full quota', async () => {
    const { blocks, caches } = setup();
    caches.cache(REGION).failPut = new DOMException('full', 'QuotaExceededError');
    const capture = blocks.beginCapture(REGION, [FILE]);
    expect(await blocks.get(key(1), fetchOf(1), 100)).toEqual(new Uint8Array([1]));
    expect(capture.report()).toEqual({ blocks: 0, bytes: 0, failures: 1, quotaExceeded: true });
  });

  it('does not fetch a block already in the region cache', async () => {
    const { blocks, caches } = setup();
    caches.seed(REGION, key(1), [7, 7]);
    const capture = blocks.beginCapture(REGION, [FILE]);
    const fetchFn = fetchOf(0);
    await blocks.prefetch(key(1), fetchFn, 100);
    expect(await blocks.get(key(1), fetchFn, 100)).toEqual(new Uint8Array([7, 7]));
    expect(fetchFn).not.toHaveBeenCalled();
    expect(capture.report()).toEqual({ blocks: 0, bytes: 0, failures: 0, quotaExceeded: false });
  });

  it('fetches a block once when it is asked for twice at the same time', async () => {
    const { blocks } = setup();
    const capture = blocks.beginCapture(REGION, [FILE]);
    const fetchFn = fetchOf(1, 2);
    await Promise.all([blocks.get(key(1), fetchFn, 100), blocks.prefetch(key(1), fetchFn, 100)]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(capture.report().bytes).toBe(2);
  });

  it('counts the failure of a fetch joined from an earlier capture in the one now waiting', async () => {
    const { blocks } = setup();
    const first = blocks.beginCapture(REGION, [FILE]);
    let fail = () => {};
    const slow = vi.fn(() => new Promise<Uint8Array>((_resolve, reject) => (fail = () => reject(new Error('cut')))));
    const stale = blocks.prefetch(key(1), slow, 100);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    first.end();
    const retry = blocks.beginCapture(REGION, [FILE]);
    const joined = blocks.prefetch(key(1), slow, 100);
    await new Promise((r) => setTimeout(r, 0));
    fail();
    await Promise.all([stale, joined]);
    expect(slow).toHaveBeenCalledTimes(1);
    expect(retry.report().failures).toBe(1);
  });

  it('runs no more than 6 capture fetches at once', async () => {
    const { blocks } = setup();
    const capture = blocks.beginCapture(REGION, [FILE]);
    let running = 0;
    let peak = 0;
    const fetchFn = async () => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 2));
      running--;
      return new Uint8Array([1]);
    };
    await Promise.all(Array.from({ length: 20 }, (_, n) => blocks.prefetch(key(n), fetchFn, 100)));
    expect(peak).toBe(6);
    expect(capture.report().blocks).toBe(20);
  });

  it('rejects get on abort and leaves no entry, then works again', async () => {
    const { blocks, caches } = setup();
    const capture = blocks.beginCapture(REGION, [FILE]);
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    let finish = () => {};
    // Ignores its signal and answers late: nothing may be written even then
    const slow = vi.fn(
      (signal?: AbortSignal) =>
        new Promise<Uint8Array>((resolve) => {
          seen = signal;
          finish = () => resolve(new Uint8Array([1]));
        })
    );
    const pending = blocks.get(key(1), slow, 100, controller.signal);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(seen?.aborted).toBe(true);
    finish();
    await new Promise((r) => setTimeout(r, 5));
    expect(caches.cache(REGION).entries.size).toBe(0);
    expect(capture.report()).toEqual({ blocks: 0, bytes: 0, failures: 0, quotaExceeded: false });
    expect(await blocks.get(key(1), fetchOf(3), 100)).toEqual(new Uint8Array([3]));
  });

  it('keeps a shared fetch alive while another caller still waits', async () => {
    const { blocks, caches } = setup();
    blocks.beginCapture(REGION, [FILE]);
    const controller = new AbortController();
    let finish = () => {};
    const slow = vi.fn(() => new Promise<Uint8Array>((resolve) => (finish = () => resolve(new Uint8Array([1])))));
    const first = blocks.get(key(1), slow, 100, controller.signal);
    const second = blocks.get(key(1), slow, 100);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    controller.abort();
    await expect(first).rejects.toThrow();
    finish();
    expect(await second).toEqual(new Uint8Array([1]));
    expect(caches.cache(REGION).entries.size).toBe(1);
  });

  it('does not start the fetch of a caller aborted while waiting for a slot', async () => {
    const { blocks } = setup();
    blocks.beginCapture(REGION, [FILE]);
    const releases: (() => void)[] = [];
    const held = () => new Promise<Uint8Array>((resolve) => releases.push(() => resolve(new Uint8Array([1]))));
    const busy = Array.from({ length: 6 }, (_, n) => blocks.prefetch(key(n), held, 100));
    await vi.waitFor(() => expect(releases).toHaveLength(6));
    const controller = new AbortController();
    const late = fetchOf(1);
    const queued = blocks.get(key(6), late, 100, controller.signal);
    controller.abort();
    await expect(queued).rejects.toThrow();
    releases.forEach((r) => r());
    await Promise.all(busy);
    await blocks.prefetch(key(7), fetchOf(1), 100);
    expect(late).not.toHaveBeenCalled();
  });
});

describe('overlapping regions', () => {
  it('tries each region listing the file in order', async () => {
    const caches = new FakeCaches();
    const inner = fakeInner();
    const blocks = new PinnedBlockCache(inner, storedRegionCache, caches);
    setPinnedFileStore({ regionForFile: () => ({ id: 'a' }), regionsForFile: () => [{ id: 'a' }, { id: 'b' }] });
    caches.cache('kornog-offline-a');
    caches.seed('kornog-offline-b', key(0), [1, 2], { 'X-Om-File-Size': '42' });
    const fetchFn = fetchOf(9);

    expect([...(await blocks.get(key(0), fetchFn))]).toEqual([1, 2]);
    expect(await blocks.size(key(0))).toBe(42);
    await blocks.prefetch(key(0), fetchFn);
    expect(inner.get).not.toHaveBeenCalled();
    expect(inner.prefetch).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
    setPinnedFileStore(null);
  });
});
