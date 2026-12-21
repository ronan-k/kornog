import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsStore, DEFAULT_SETTINGS } from '../../src/state/settings';
import { Favourites } from '../../src/tools/favourites';

function blockLocalStorage() {
  vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });
}

const mem = (value: string | null) => ({ getItem: () => value, setItem: () => undefined });

afterEach(() => vi.restoreAllMocks());

describe('settings storage', () => {
  it('starts with defaults when reading localStorage throws', () => {
    blockLocalStorage();
    const store = new SettingsStore();
    expect(store.get().particleDensity).toBe(DEFAULT_SETTINGS.particleDensity);
    expect(() => store.update({ theme: 'dark' })).not.toThrow();
    expect(store.get().theme).toBe('dark');
  });

  it('starts with defaults when getItem throws', () => {
    const store = new SettingsStore({
      getItem: () => {
        throw new Error('nope');
      },
      setItem: () => undefined
    });
    expect(store.get().units).toEqual(DEFAULT_SETTINGS.units);
  });

  it.each(['null', '"text"', '42', '[1,2]', 'true', '{ broken'])('ignores stored value %s', (raw) => {
    const store = new SettingsStore(mem(raw));
    expect(store.get().units).toEqual(DEFAULT_SETTINGS.units);
    expect(store.get().theme).toBe('auto');
  });

  it('ignores a non-object units value but keeps other stored keys', () => {
    const store = new SettingsStore(mem(JSON.stringify({ theme: 'dark', units: 'kt' })));
    expect(store.get().theme).toBe('dark');
    expect(store.get().units).toEqual(DEFAULT_SETTINGS.units);
  });
});

describe('favourites storage', () => {
  it('starts empty when reading localStorage throws', () => {
    blockLocalStorage();
    const favs = new Favourites();
    expect(favs.list()).toEqual([]);
    expect(() => favs.add('Brest', 48.39, -4.49)).not.toThrow();
    expect(favs.list()).toHaveLength(1);
  });

  it.each(['null', '"text"', '42', '{"a":1}'])('starts empty on stored value %s', (raw) => {
    expect(new Favourites(mem(raw)).list()).toEqual([]);
  });
});
