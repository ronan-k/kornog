/**
 * Block cache that keeps the .om blocks of offline regions out of the rolling cache: a file listed
 * in a region is read from that region's cache, everything else goes to the inner cache. During a
 * download ("capture") the blocks of the planned files are fetched here and written to the region
 * cache only, because the library's prefetch swallows every error.
 */
import type { BlockCache } from '@openmeteo/weather-map-layer';
import { regionCacheName } from './regions';
import type { RegionStore } from './store';

/** S3 speaks HTTP/1.1: browsers open ~6 connections per host. */
const MAX_CAPTURE_FETCHES = 6;

type BlockFetch = Parameters<BlockCache<string>['get']>[1];

/** The part of CacheStorage used here. `match` never creates a cache, unlike `open`. */
export type BlockStorage = Pick<CacheStorage, 'open' | 'match'>;

/** Name, or names in the order to try them, of the region caches listing this `.om` file. */
export type PinnedLookup = (fileUrl: string) => string | readonly string[] | undefined;

type PinnedRegion = Pick<NonNullable<ReturnType<RegionStore['regionForFile']>>, 'id'>;

export interface PinnedFileStore {
  regionForFile(url: string): PinnedRegion | undefined;
  /** Every region listing the file, best first; without it only the best one is read. */
  regionsForFile?(url: string): readonly PinnedRegion[];
}

let pinnedStore: PinnedFileStore | null = null;

/** Give the page's region store to the shared block cache; until then nothing is pinned. */
export function setPinnedFileStore(store: PinnedFileStore | null): void {
  pinnedStore = store;
}

export const storedRegionCache: PinnedLookup = (fileUrl) => {
  if (pinnedStore?.regionsForFile) return pinnedStore.regionsForFile(fileUrl).map((r) => regionCacheName(r.id));
  const region = pinnedStore?.regionForFile(fileUrl);
  return region && regionCacheName(region.id);
};

/** Cache API URL of a block, identical to the one the library builds. */
export const blockCacheUrl = (key: string): string => `https://omfiles.local/cache/${encodeURIComponent(key)}`;

const fileOfKey = (key: string): string => key.replace(/\/block\/\d+$/, '');

export interface CaptureReport {
  /** Blocks and bytes newly written to the region cache. */
  blocks: number;
  bytes: number;
  /** Blocks that could not be fetched or written. */
  failures: number;
  /** A write was refused for lack of storage. */
  quotaExceeded: boolean;
}

export interface Capture {
  report(): CaptureReport;
  end(): void;
}

interface ActiveCapture {
  cacheName: string;
  totals: CaptureReport;
}

interface Inflight {
  controller: AbortController;
  waiting: number;
  /** Totals of every capture that has waited on this fetch: a retry can join one already running. */
  totals: Set<CaptureReport>;
  promise: Promise<Uint8Array>;
}

export class PinnedBlockCache implements BlockCache<string> {
  readonly keyKind = 'string';
  private captures = new Map<string, ActiveCapture>();
  private inflight = new Map<string, Inflight>();
  private active = 0;
  private queue: (() => void)[] = [];

  constructor(
    private inner: BlockCache<string>,
    private lookup: PinnedLookup,
    private storage: BlockStorage
  ) {}

  blockSize(): number {
    return this.inner.blockSize();
  }

  /** Clears the rolling cache only: region caches are the user's downloads. */
  clear(): void | Promise<void> {
    return this.inner.clear();
  }

  async size(key: string): Promise<number | undefined> {
    const fileUrl = fileOfKey(key);
    const capture = this.captures.get(fileUrl);
    for (const cacheName of capture ? [capture.cacheName] : this.cacheNames(fileUrl)) {
      const size = (await this.stored(cacheName, key))?.headers.get('X-Om-File-Size');
      if (size) return parseInt(size, 10);
    }
    return this.inner.size(key);
  }

  async get(key: string, fetchFn: BlockFetch, fileSize?: number, signal?: AbortSignal): Promise<Uint8Array> {
    signal?.throwIfAborted();
    const fileUrl = fileOfKey(key);
    const capture = this.captures.get(fileUrl);
    if (capture) return this.captured(capture, key, fetchFn, fileSize, signal);
    const data = await this.pinned(fileUrl, key);
    signal?.throwIfAborted();
    return data ?? this.inner.get(key, fetchFn, fileSize, signal);
  }

  async prefetch(key: string, fetchFn: BlockFetch, fileSize?: number, signal?: AbortSignal): Promise<void> {
    const fileUrl = fileOfKey(key);
    if (this.captures.has(fileUrl)) {
      // Failures are in the capture report
      await this.get(key, fetchFn, fileSize, signal).catch(() => {});
      return;
    }
    for (const cacheName of this.cacheNames(fileUrl)) if (await this.stored(cacheName, key)) return;
    return this.inner.prefetch(key, fetchFn, fileSize, signal);
  }

  /** Until `end()`, blocks of these files are stored in this region cache. */
  beginCapture(cacheName: string, fileUrls: readonly string[]): Capture {
    const capture: ActiveCapture = { cacheName, totals: { blocks: 0, bytes: 0, failures: 0, quotaExceeded: false } };
    for (const url of fileUrls) this.captures.set(url, capture);
    return {
      report: () => ({ ...capture.totals }),
      end: () => {
        for (const url of fileUrls) if (this.captures.get(url) === capture) this.captures.delete(url);
      }
    };
  }

  private cacheNames(fileUrl: string): readonly string[] {
    const names = this.lookup(fileUrl);
    return typeof names === 'string' ? [names] : (names ?? []);
  }

  private async stored(cacheName: string, key: string): Promise<Response | undefined> {
    try {
      return await this.storage.match(blockCacheUrl(key), { cacheName });
    } catch {
      return undefined;
    }
  }

  /** The block from the region cache, or undefined when the file or the block is not pinned. */
  private async pinned(fileUrl: string, key: string): Promise<Uint8Array | undefined> {
    for (const cacheName of this.cacheNames(fileUrl)) {
      const response = await this.stored(cacheName, key);
      try {
        if (response) return new Uint8Array(await response.arrayBuffer());
      } catch {
        // An unreadable entry: try the next region
      }
    }
    return undefined;
  }

  /** One fetch per block and region, cancelled only once no caller waits for it anymore. */
  private async captured(capture: ActiveCapture, key: string, fetchFn: BlockFetch, fileSize?: number, signal?: AbortSignal): Promise<Uint8Array> {
    const id = `${capture.cacheName} ${key}`;
    let entry = this.inflight.get(id);
    if (!entry) {
      const controller = new AbortController();
      const totals = new Set([capture.totals]);
      const fresh: Inflight = { controller, waiting: 0, totals, promise: this.store(capture.cacheName, totals, key, fetchFn, fileSize, controller.signal) };
      const forget = () => {
        if (this.inflight.get(id) === fresh) this.inflight.delete(id);
      };
      void fresh.promise.then(forget, forget);
      this.inflight.set(id, fresh);
      entry = fresh;
    }
    entry.totals.add(capture.totals);
    entry.waiting++;
    let onAbort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([entry.promise, aborted]);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      entry.waiting--;
      if (entry.waiting === 0 && this.inflight.get(id) === entry) {
        this.inflight.delete(id);
        entry.controller.abort();
      }
    }
  }

  private async store(cacheName: string, waiting: ReadonlySet<CaptureReport>, key: string, fetchFn: BlockFetch, fileSize: number | undefined, signal: AbortSignal): Promise<Uint8Array> {
    let cache: Cache;
    let data: Uint8Array;
    const url = blockCacheUrl(key);
    try {
      cache = await this.storage.open(cacheName);
      const hit = await cache.match(url);
      if (hit) return new Uint8Array(await hit.arrayBuffer());
      data = await this.limited(fetchFn, signal);
      signal.throwIfAborted();
    } catch (error) {
      if (!signal.aborted) for (const totals of waiting) totals.failures++;
      throw error;
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(data.length),
      'X-Om-Block-Key': key,
      'X-Om-Created-At': String(Date.now())
    };
    if (fileSize !== undefined) headers['X-Om-File-Size'] = String(fileSize);
    try {
      // The copy holds exactly the block, whatever buffer the data is a view of
      await cache.put(url, new Response(new Uint8Array(data), { status: 200, headers }));
      for (const totals of waiting) {
        totals.blocks++;
        totals.bytes += data.length;
      }
    } catch (error) {
      for (const totals of waiting) {
        totals.failures++;
        if (error instanceof Error || error instanceof DOMException) totals.quotaExceeded ||= error.name === 'QuotaExceededError';
      }
    }
    return data;
  }

  private async limited(fetchFn: BlockFetch, signal: AbortSignal): Promise<Uint8Array> {
    if (this.active < MAX_CAPTURE_FETCHES) this.active++;
    else await new Promise<void>((resolve) => this.queue.push(resolve));
    try {
      signal.throwIfAborted();
      return await fetchFn(signal);
    } finally {
      // Hand the slot to the next waiter, or give it back
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}
