/**
 * Manifest index of the offline regions, kept in localStorage so that it can be read
 * synchronously. The region caches hold the bytes; this index says what is in them.
 */
import { parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';
import { regionCacheName, type FileRecord, type RegionManifest, type SourceRecord } from './regions';

const KEY = 'kornog.offline.v1';

/** The part of CacheStorage that reconciliation needs. */
export type CacheLookup = Pick<CacheStorage, 'has'>;

type Listener = (regions: readonly RegionManifest[]) => void;

export class RegionStore {
  private items: RegionManifest[] = [];
  private listeners = new Set<Listener>();
  /** The last write failed: the list in memory is ahead of the stored one. */
  private unsaved = false;

  constructor(private storage: KeyValueStorage | undefined = safeStorage()) {
    this.refresh();
    // Another tab saved or deleted a region: show it without waiting for a write here
    globalThis.addEventListener?.('storage', (event) => {
      if ((event as StorageEvent).key !== KEY) return;
      this.refresh();
      this.notify();
    });
  }

  /**
   * Read the stored list again. Another tab may have written to it, and each write replaces the
   * whole list, so every change starts from what is stored now.
   */
  private refresh(): void {
    if (this.unsaved) return;
    try {
      const list = parseStoredObject(this.storage?.getItem(KEY)).regions;
      this.items = Array.isArray(list) ? list.filter(isManifest) : [];
    } catch {
      // Unreadable storage: keep the list in memory
    }
  }

  /** False when there is no storage: the feature is then disabled. */
  get available(): boolean {
    return this.storage !== undefined;
  }

  list(): readonly RegionManifest[] {
    return this.items;
  }

  get(id: string): RegionManifest | undefined {
    return this.items.find((r) => r.id === id);
  }

  /** Whether the region is still listed in storage, another tab's deletion included. */
  has(id: string): boolean {
    this.refresh();
    return this.items.some((r) => r.id === id);
  }

  /** Add or replace a region. False when it could not be written to storage. */
  save(manifest: RegionManifest): boolean {
    if (!this.storage) return false;
    this.refresh();
    const exists = this.items.some((r) => r.id === manifest.id);
    this.items = exists ? this.items.map((r) => (r.id === manifest.id ? manifest : r)) : [...this.items, manifest];
    return this.commit();
  }

  remove(id: string): void {
    this.refresh();
    const next = this.items.filter((r) => r.id !== id);
    if (next.length === this.items.length) return;
    this.items = next;
    this.commit();
  }

  /** Mark as erased every region whose cache no longer exists. */
  async reconcile(caches: CacheLookup): Promise<void> {
    this.refresh();
    const gone = new Set<string>();
    await Promise.all(
      this.items.map(async (r) => {
        try {
          if (!(await caches.has(regionCacheName(r.id)))) gone.add(r.id);
        } catch {
          // Unknown is not erased
        }
      })
    );
    this.refresh();
    if (!this.items.some((r) => gone.has(r.id) && !r.erased)) return;
    this.items = this.items.map((r) => (gone.has(r.id) ? { ...r, erased: true } : r));
    this.commit();
  }

  /** Best region whose area contains the point. */
  regionAt(lat: number, lon: number): RegionManifest | undefined {
    return this.best(({ bbox: [west, south, east, north] }) => lon >= west && lon <= east && lat >= south && lat <= north);
  }

  /** Best region listing this `.om` file, including the files of an update in progress. */
  regionForFile(url: string): RegionManifest | undefined {
    return this.best((r) => filesOf(r, url).length > 0);
  }

  /** Every region listing this `.om` file, best first: overlapping regions can hold different blocks of it. */
  regionsForFile(url: string): RegionManifest[] {
    return this.matching((r) => filesOf(r, url).length > 0);
  }

  /** Whether some region has stored this file (and, when given, this variable of it). */
  isStored(url: string, variable?: string): boolean {
    return this.items.some(
      (r) => !r.erased && filesOf(r, url).some((f) => (variable === undefined ? f.variables.length > 0 : f.variables.includes(variable)))
    );
  }

  /**
   * Best region holding a readable run description of this domain, among those with stored steps of
   * it when there are any: an empty region must not supply the runs and hide another's steps.
   */
  regionForDomain(domain: string): RegionManifest | undefined {
    const described = this.matching((r) => r.sources.some((s) => s.domain === domain));
    return described.find((r) => r.sources.some((s) => s.domain === domain && s.files.some((f) => f.variables.length > 0))) ?? described[0];
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Erased regions never match; complete ones come first, then the latest download. */
  private best(matches: (r: RegionManifest) => boolean): RegionManifest | undefined {
    return this.matching(matches)[0];
  }

  private matching(matches: (r: RegionManifest) => boolean): RegionManifest[] {
    return this.items
      .filter((r) => !r.erased && matches(r))
      .sort((a, b) => Number(b.complete) - Number(a.complete) || b.savedAt - a.savedAt);
  }

  private commit(): boolean {
    let written = true;
    try {
      this.storage?.setItem(KEY, JSON.stringify({ regions: this.items }));
    } catch {
      // Full storage: keep the list in memory for this visit
      written = false;
    }
    this.unsaved = !written;
    this.notify();
    return written;
  }

  private notify(): void {
    for (const l of this.listeners) l(this.items);
  }
}

function filesOf(r: RegionManifest, url: string): FileRecord[] {
  return [...r.sources, ...(r.nextSources ?? [])].flatMap((s) => s.files.filter((f) => f.url === url));
}

/* Validation of stored data */

type Check = (v: unknown) => boolean;

const isString: Check = (v) => typeof v === 'string';
const isNumber: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const isBoolean: Check = (v) => typeof v === 'boolean';
const listOf =
  (check: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(check);
const optional =
  (check: Check): Check =>
  (v) =>
    v === undefined || check(v);
const shape =
  (fields: Record<string, Check>): Check =>
  (v) =>
    !!v && typeof v === 'object' && Object.entries(fields).every(([key, check]) => check((v as Record<string, unknown>)[key]));

const isRun = shape({ reference: isString, validTimes: listOf(isString), variables: listOf(isString), completed: isBoolean });
const isSource = shape({
  kind: (v) => v === 'atmosphere' || v === 'waves',
  modelId: isString,
  domain: isString,
  latest: isRun,
  extension: optional(isRun),
  files: listOf(shape({ url: isString, time: isString, run: isString, variables: listOf(isString) }))
} satisfies Record<keyof SourceRecord, Check>);
const isProgress = shape({ bytes: isNumber, done: isNumber, total: isNumber });

const checkManifest = shape({
  id: (v) => typeof v === 'string' && /^[\w-]+$/.test(v),
  name: isString,
  bbox: (v) => Array.isArray(v) && v.length === 4 && v.every(isNumber),
  createdAt: isNumber,
  savedAt: isNumber,
  windowHours: (v) => v === 24 || v === 48,
  layers: listOf((v) => v === 'wind' || v === 'gust' || v === 'waves'),
  basemap: optional(shape({ tileTemplate: isString, maxZoom: isNumber, rasterMaxZoom: isNumber, attribution: isString })),
  sources: listOf(isSource),
  nextSources: optional(listOf(isSource)),
  places: listOf(shape({ name: isString, lat: isNumber, lon: isNumber, urls: listOf(isString) })),
  route: optional(shape({ track: listOf(shape({ lat: isNumber, lon: isNumber })), answers: listOf(shape({ url: isString, cost: isNumber })) })),
  progress: shape({ basemap: isProgress, weather: isProgress, points: isProgress }),
  missing: listOf(isString),
  complete: isBoolean,
  erased: isBoolean,
  persisted: isBoolean,
  stopReason: optional(isString),
  update: optional(shape({ startedAt: isNumber, weatherBytes: isNumber })),
  previousUrls: optional(listOf(isString))
} satisfies Record<keyof RegionManifest, Check>);

function isManifest(v: unknown): v is RegionManifest {
  return checkManifest(v);
}
