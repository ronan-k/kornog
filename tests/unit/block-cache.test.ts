import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_BYTES, omBlockCache } from '../../src/layers/block-cache';

/** A page with CacheStorage: fresh modules, so that the shared instance is built again. */
async function withCaches() {
  const match = vi.fn(async () => new Response(new Uint8Array([4]), { headers: { 'X-Om-File-Size': '42' } }));
  const open = vi.fn();
  vi.stubGlobal('caches', { match, open });
  vi.resetModules();
  const blockCache = await import('../../src/layers/block-cache');
  const pinned = await import('../../src/offline/pinned-blocks');
  return { ...blockCache, ...pinned, match, open };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('omBlockCache', () => {
  it('is one shared cache cut at the chosen block size', () => {
    const a = omBlockCache();
    expect(a.blockSize()).toBe(BLOCK_BYTES);
    expect(omBlockCache()).toBe(a);
  });

  it('reads files in blocks bigger than the library default of 64 KB', () => {
    expect(BLOCK_BYTES).toBeGreaterThan(64 * 1024);
  });

  it('stays the unwrapped in-memory cache without CacheStorage', () => {
    expect(omBlockCache().keyKind).toBe('bigint');
  });

  it('is the pinned wrapper from its first call, still one instance of 256 KB blocks', async () => {
    const page = await withCaches();
    const cache = page.omBlockCache();
    expect(cache).toBeInstanceOf(page.PinnedBlockCache);
    expect(page.omBlockCache()).toBe(cache);
    expect(cache.blockSize()).toBe(256 * 1024);
    expect(cache.keyKind).toBe('string');
  });

  it('pins what the store given later lists, and nothing before', async () => {
    const page = await withCaches();
    const cache = page.omBlockCache();
    if (!(cache instanceof page.PinnedBlockCache)) throw new Error('not wrapped');
    const file = 'https://example.test/a.om';
    const key = `${file}/block/0`;

    // No store: straight to the rolling cache, which opens its own cache and nothing else
    page.open.mockResolvedValue({ match: async () => undefined });
    expect(await cache.size(key)).toBeUndefined();
    expect(page.match).not.toHaveBeenCalled();
    expect(page.open.mock.calls).toEqual([['kornog-om-256k']]);

    page.setPinnedFileStore({ regionForFile: (url) => (url === file ? { id: 'r1' } : undefined) });
    expect(await cache.size(key)).toBe(42);
    expect(page.match).toHaveBeenCalledWith(page.blockCacheUrl(key), { cacheName: 'kornog-offline-r1' });
    page.setPinnedFileStore(null);
  });
});
