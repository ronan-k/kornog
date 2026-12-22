// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { RegionManifest } from '../../src/offline/regions';
import { RegionStore } from '../../src/offline/store';

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

const run = { reference: '2026-12-21T00:00:00Z', validTimes: ['2026-12-22T00:00:00Z'], variables: ['wind_speed_10m'], completed: true };

const manifest = (id: string, patch: Partial<RegionManifest> = {}): RegionManifest => ({
  id,
  name: id,
  bbox: [-5.5, 47.2, -2.5, 48.9],
  createdAt: 1,
  savedAt: 1,
  windowHours: 48,
  layers: ['wind', 'waves'],
  basemap: { tileTemplate: 't/{z}/{x}/{y}.pbf', maxZoom: 12, rasterMaxZoom: 6, attribution: 'a' },
  sources: [
    {
      kind: 'atmosphere',
      modelId: 'm',
      domain: 'ecmwf',
      latest: run,
      files: [{ url: `${id}.om`, time: '2026-12-22T00:00:00Z', run: run.reference, variables: ['wind_speed_10m'] }]
    }
  ],
  places: [{ name: 'Brest', lat: 48.39, lon: -4.49, urls: ['p'] }],
  progress: { basemap: { bytes: 1, done: 1, total: 1 }, weather: { bytes: 2, done: 1, total: 1 }, points: { bytes: 3, done: 3, total: 3 } },
  missing: [],
  complete: true,
  erased: false,
  persisted: false,
  ...patch
});

describe('region store', () => {
  it('round-trips a manifest and notifies listeners', () => {
    const storage = new MemStorage();
    const store = new RegionStore(storage);
    const listener = vi.fn();
    const off = store.subscribe(listener);
    expect(store.save(manifest('a'))).toBe(true);
    expect(store.save(manifest('a', { name: 'renommée' }))).toBe(true);
    expect(new RegionStore(storage).list()).toEqual([manifest('a', { name: 'renommée' })]);
    store.remove('a');
    expect(listener).toHaveBeenCalledTimes(3);
    off();
    store.save(manifest('b'));
    expect(listener).toHaveBeenCalledTimes(3);
    expect(storage.m.has('kornog.offline.v1')).toBe(true);
  });

  it('loads corrupt or malformed data as an empty list', () => {
    for (const raw of ['{ pas du json', '[]', '{"regions":{}}', '{"regions":[{"id":"a"},null]}']) {
      const storage = new MemStorage();
      storage.setItem('kornog.offline.v1', raw);
      expect(new RegionStore(storage).list()).toEqual([]);
    }
  });

  it('marks a region without its cache as erased', async () => {
    const storage = new MemStorage();
    const store = new RegionStore(storage);
    store.save(manifest('a'));
    store.save(manifest('b'));
    await store.reconcile({ has: async (name) => name === 'kornog-offline-a' });
    expect(store.get('a')?.erased).toBe(false);
    expect(store.get('b')?.erased).toBe(true);
    expect(new RegionStore(storage).get('b')?.erased).toBe(true);
    expect(store.regionForFile('b.om')).toBeUndefined();
  });

  it('keeps a region when the cache lookup fails', async () => {
    const store = new RegionStore(new MemStorage());
    store.save(manifest('a'));
    await store.reconcile({ has: () => Promise.reject(new Error('blocked')) });
    expect(store.get('a')?.erased).toBe(false);
  });

  it('finds regions by point, file and domain', () => {
    const store = new RegionStore(new MemStorage());
    store.save(manifest('old'));
    store.save(manifest('new', { savedAt: 2 }));
    store.save(manifest('partial', { savedAt: 3, complete: false, nextSources: manifest('next').sources }));
    expect(store.regionAt(48, -4)?.id).toBe('new');
    expect(store.regionAt(40, -4)).toBeUndefined();
    expect(store.regionForFile('old.om')?.id).toBe('old');
    expect(store.regionForFile('next.om')?.id).toBe('partial');
    expect(store.regionForFile('none.om')).toBeUndefined();
    expect(store.regionForDomain('ecmwf')?.id).toBe('new');
    expect(store.regionForDomain('gfs')).toBeUndefined();
    expect(store.isStored('old.om', 'wind_speed_10m')).toBe(true);
    expect(store.isStored('old.om', 'wind_gusts_10m')).toBe(false);
  });

  it('takes the runs of a domain from a region that holds stored steps of it', () => {
    const store = new RegionStore(new MemStorage());
    const [source] = manifest('x').sources;
    const empty = [{ ...source, files: source.files.map((f) => ({ ...f, variables: [] })) }];
    store.save(manifest('empty', { savedAt: 5, sources: empty }));
    expect(store.regionForDomain('ecmwf')?.id).toBe('empty');
    store.save(manifest('held', { savedAt: 1, complete: false }));
    expect(store.regionForDomain('ecmwf')?.id).toBe('held');
  });

  it('follows a region saved or deleted by another tab without writing', () => {
    const listeners: ((e: { key: string }) => void)[] = [];
    vi.stubGlobal('addEventListener', (_type: string, l: (e: { key: string }) => void) => listeners.push(l));
    try {
      const storage = new MemStorage();
      const here = new RegionStore(storage);
      const seen = vi.fn();
      here.subscribe(seen);
      const there = new RegionStore(storage);
      there.save(manifest('a'));
      listeners[0]({ key: 'other' });
      expect(seen).not.toHaveBeenCalled();
      listeners[0]({ key: 'kornog.offline.v1' });
      expect(here.list().map((r) => r.id)).toEqual(['a']);
      there.remove('a');
      listeners[0]({ key: 'kornog.offline.v1' });
      expect(here.list()).toEqual([]);
      expect(seen).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lists every region holding a file, best first, without the erased ones', () => {
    const store = new RegionStore(new MemStorage());
    const shared = manifest('x').sources;
    store.save(manifest('a', { sources: shared }));
    store.save(manifest('b', { sources: shared, savedAt: 2 }));
    store.save(manifest('c', { sources: shared, savedAt: 3, erased: true }));
    expect(store.regionsForFile('x.om').map((r) => r.id)).toEqual(['b', 'a']);
    expect(store.regionsForFile('none.om')).toEqual([]);
  });

  it('round-trips the marker of an unfinished update', () => {
    const storage = new MemStorage();
    new RegionStore(storage).save(manifest('a', { update: { startedAt: 5, weatherBytes: 6 } }));
    expect(new RegionStore(storage).get('a')?.update).toEqual({ startedAt: 5, weatherBytes: 6 });
  });

  it('reports the feature unavailable without storage', () => {
    const store = new RegionStore(undefined);
    // An explicit undefined takes the default, which finds no localStorage in this environment
    expect(store.available).toBe(false);
    expect(store.save(manifest('a'))).toBe(false);
    expect(store.list()).toEqual([]);
    expect(new RegionStore(new MemStorage()).available).toBe(true);
  });

  it('keeps what another tab saved or removed when it writes', async () => {
    const storage = new MemStorage();
    const first = new RegionStore(storage);
    first.save(manifest('a'));
    const second = new RegionStore(storage);
    second.save(manifest('b'));
    first.save(manifest('c'));
    expect(new RegionStore(storage).list().map((r) => r.id)).toEqual(['a', 'b', 'c']);
    second.remove('a');
    first.remove('c');
    expect(new RegionStore(storage).list().map((r) => r.id)).toEqual(['b']);
    second.save(manifest('d'));
    await first.reconcile({ has: async () => false });
    expect(new RegionStore(storage).list().map((r) => [r.id, r.erased])).toEqual([
      ['b', true],
      ['d', true]
    ]);
  });

  it('reports a failed write', () => {
    const store = new RegionStore({
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      }
    });
    expect(store.save(manifest('a'))).toBe(false);
    expect(store.get('a')).toBeDefined();
  });
});
