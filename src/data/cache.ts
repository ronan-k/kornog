import { openDB, type IDBPDatabase } from 'idb';

export interface CachedEntry<T = unknown> {
  key: string;
  savedAt: number;
  data: T;
  /** Kept for another place, this far from the one asked. */
  awayKm?: number;
}

export interface ResponseCache {
  get<T>(key: string): Promise<CachedEntry<T> | undefined>;
  set<T>(key: string, data: T): Promise<void>;
  /** For want of the answer asked: the same request made on another day, or for a place within `nearKm`. */
  near?<T>(key: string, nearKm?: number): Promise<CachedEntry<T> | undefined>;
}

/** In-memory cache, used in tests and when IndexedDB is unavailable (private mode). */
export class MemoryCache implements ResponseCache {
  private map = new Map<string, CachedEntry>();
  constructor(private now: () => number = Date.now) {}
  async get<T>(key: string) {
    return this.map.get(key) as CachedEntry<T> | undefined;
  }
  async set<T>(key: string, data: T) {
    this.map.set(key, { key, savedAt: this.now(), data });
  }
}

const MAX_ENTRIES = 300;

/** IndexedDB-backed response cache, bounded to the most recent entries. */
export class IdbCache implements ResponseCache {
  private db: Promise<IDBPDatabase>;
  private writes = 0;

  constructor(name = 'kornog-cache') {
    this.db = openDB(name, 1, {
      upgrade(db) {
        const store = db.createObjectStore('responses', { keyPath: 'key' });
        store.createIndex('savedAt', 'savedAt');
      }
    });
  }

  async get<T>(key: string) {
    try {
      return (await (await this.db).get('responses', key)) as CachedEntry<T> | undefined;
    } catch {
      return undefined;
    }
  }

  async set<T>(key: string, data: T) {
    try {
      const db = await this.db;
      await db.put('responses', { key, savedAt: Date.now(), data });
      if (++this.writes % 25 === 0) await this.prune(db);
    } catch {
      // Quota or private mode: caching is best effort.
    }
  }

  private async prune(db: IDBPDatabase) {
    const count = await db.count('responses');
    if (count <= MAX_ENTRIES) return;
    const tx = db.transaction('responses', 'readwrite');
    let cursor = await tx.store.index('savedAt').openCursor();
    let toDelete = count - MAX_ENTRIES;
    while (cursor && toDelete-- > 0) {
      await cursor.delete();
      cursor = await cursor.continue();
    }
    await tx.done;
  }
}

export function createCache(): ResponseCache {
  try {
    if (typeof indexedDB !== 'undefined') return new IdbCache();
  } catch {
    // fall through
  }
  return new MemoryCache();
}
