/**
 * Point forecasts pinned in the region caches, behind the `ResponseCache` interface of the point
 * client: a stored answer is found again when the network fails.
 */
import type { CachedEntry, ResponseCache } from '../data/cache';
import { haversine } from '../tools/geo';
import { forecastUrls, regionCacheName } from './regions';
import type { RegionStore } from './store';

/** Save time of a pinned response, epoch milliseconds. */
export const SAVED_AT_HEADER = 'X-Kornog-Saved-At';

/** The part of CacheStorage that pinned responses need. */
export interface PinnedCaches {
  /** Reads from a named cache without creating it, unlike `open`. */
  match(url: string, options: { cacheName: string }): Promise<Response | undefined>;
  open(cacheName: string): Promise<Pick<Cache, 'put'>>;
}

/**
 * Store a JSON response in a region cache. Cache API errors are thrown, so that the downloader can
 * tell a full storage from a stored item.
 */
export async function pin(caches: PinnedCaches, cacheName: string, url: string, data: unknown, savedAt: number): Promise<void> {
  const cache = await caches.open(cacheName);
  await cache.put(url, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json', [SAVED_AT_HEADER]: String(savedAt) } }));
}

/**
 * Days counted from the day of the request, and the zone whose midnight starts them: the hours themselves
 * are dated, the answer of another day reads the same.
 */
const DAY_PARAMS = ['forecast_days', 'past_days', 'timezone'];

/** A forecast request: what it asks, and where; `at` for a single place. */
function requestOf(url: string): { what: string; where: string; at: { lat: number; lon: number } | null } {
  const u = new URL(url);
  const [lat, lon] = ['latitude', 'longitude'].map((k) => u.searchParams.get(k) ?? '');
  for (const k of ['latitude', 'longitude', ...DAY_PARAMS]) u.searchParams.delete(k);
  return { what: u.href, where: `${lat};${lon}`, at: lat && lon && !lat.includes(',') ? { lat: Number(lat), lon: Number(lon) } : null };
}

/**
 * The newer of the inner cache's entry and the pinned ones. Writes go to the inner cache only:
 * region caches change through a user-started download.
 */
export class PinnedResponseCache implements ResponseCache {
  constructor(
    private inner: ResponseCache,
    private store: Pick<RegionStore, 'list'>,
    private caches: PinnedCaches | undefined
  ) {}

  async get<T>(key: string): Promise<CachedEntry<T> | undefined> {
    const regions = this.store.list().filter((r) => !r.erased);
    const entries = await Promise.all([this.inner.get<T>(key), ...regions.map((r) => this.pinned<T>(regionCacheName(r.id), key))]);
    let newest: CachedEntry<T> | undefined;
    for (const entry of entries) if (entry && (!newest || entry.savedAt > newest.savedAt)) newest = entry;
    return newest;
  }

  set<T>(key: string, data: T): Promise<void> {
    return this.inner.set(key, data);
  }

  async near<T>(key: string, nearKm = 0): Promise<CachedEntry<T> | undefined> {
    const asked = requestOf(key);
    const found: { region: string; url: string; km: number; savedAt: number }[] = [];
    for (const r of this.store.list()) {
      if (r.erased) continue;
      for (const url of forecastUrls(r)) {
        const kept = requestOf(url);
        if (kept.what !== asked.what) continue;
        const km = kept.where === asked.where ? 0 : kept.at && asked.at ? haversine(kept.at, asked.at) : Infinity;
        if (km <= nearKm) found.push({ region: regionCacheName(r.id), url, km, savedAt: r.savedAt });
      }
    }
    found.sort((a, b) => a.km - b.km || b.savedAt - a.savedAt);
    for (const f of found) {
      const entry = await this.pinned<T>(f.region, f.url);
      if (entry) return f.km ? { ...entry, awayKm: f.km } : entry;
    }
    return undefined;
  }

  /** A missing, unreadable or undated response counts as absent. */
  private async pinned<T>(cacheName: string, key: string): Promise<CachedEntry<T> | undefined> {
    try {
      const response = await this.caches?.match(key, { cacheName });
      if (!response?.ok) return undefined;
      const savedAt = Number(response.headers.get(SAVED_AT_HEADER));
      if (!Number.isFinite(savedAt) || savedAt <= 0) return undefined;
      return { key, savedAt, data: (await response.json()) as T };
    } catch {
      return undefined;
    }
  }
}
