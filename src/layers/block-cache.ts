/**
 * Block cache for the .om files. The library default reads a file in 64 KB blocks, one range
 * request each (about 25 per wind field, each paying a full round trip to S3). The data a view
 * needs is one contiguous stretch of the file, so bigger blocks turn those requests into a few
 * (256 KB: about 8 requests; 1 MB would make 4 but fetches twice the bytes, which hurts on a slow link):
 * blocks are numbered from the end of the file, so the block size is part of every cache key and
 * of the cache name (changing it must never mix with blocks cut at another size).
 *
 * The Cache API keeps the blocks across reloads (run files never change once published), within a
 * size budget; without it (insecure context, private mode) an in-memory LRU of the same blocks is
 * used.
 *
 * The persistent cache is wrapped so that the blocks of offline regions are read from, and
 * downloaded into, their own caches (see offline/pinned-blocks.ts).
 */
import { BrowserBlockCache, LruBlockCache } from '@openmeteo/weather-map-layer';
import { PinnedBlockCache, storedRegionCache } from '../offline/pinned-blocks';

export const BLOCK_BYTES = 256 * 1024;
const PERSISTENT_BUDGET = 400 * 1024 * 1024;
/** S3 speaks HTTP/1.1: browsers open ~6 connections per host, more queued requests only wait. */
const MAX_PARALLEL = 6;

type OmBlockCache = PinnedBlockCache | LruBlockCache;
let shared: OmBlockCache | null = null;

/** One cache for the whole page: the protocol instance that reads the files is shared too. */
export function omBlockCache(): OmBlockCache {
  if (shared) return shared;
  try {
    if (typeof caches !== 'undefined') {
      const rolling = new BrowserBlockCache({
        blockSize: BLOCK_BYTES,
        cacheName: `kornog-om-${BLOCK_BYTES / 1024}k`,
        maxBytes: PERSISTENT_BUDGET,
        maxConcurrentFetches: MAX_PARALLEL,
        // A decoded block is read once, right after it lands: keep it in memory only briefly
        memCacheTtlMs: 4000
      });
      shared = new PinnedBlockCache(rolling, storedRegionCache, caches);
      return shared;
    }
  } catch {
    // fall through to memory
  }
  shared = new LruBlockCache(BLOCK_BYTES, 48);
  return shared;
}
