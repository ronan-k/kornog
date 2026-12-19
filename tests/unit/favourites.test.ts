import { describe, expect, it } from 'vitest';
import { Favourites } from '../../src/tools/favourites';

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

describe('favourites', () => {
  it('rejects a malformed file with a French message and keeps existing favourites', () => {
    const storage = new MemStorage();
    const favs = new Favourites(storage);
    favs.add('Paris', 48.8566, 2.3522);
    favs.add('Lyon', 45.764, 4.8357);
    const before = JSON.stringify(favs.list());
    const stored = storage.getItem('zephyr.favourites.v1');

    expect(() => favs.importJson('{ pas du json')).toThrow(/fichier/i);
    expect(() => favs.importJson(JSON.stringify({ favourites: [{ name: 'Nulle part', lat: 200, lon: 0 }] }))).toThrow(/fichier/i);
    expect(() => favs.importJson(JSON.stringify({ favourites: [{ name: 'Brest', lat: 48.39, lon: -4.49 }, { lat: 1 }] }))).toThrow(Error);

    expect(JSON.stringify(favs.list())).toBe(before);
    expect(storage.getItem('zephyr.favourites.v1')).toBe(stored);
    expect(new Favourites(storage).list().map((f) => f.name)).toEqual(['Paris', 'Lyon']);
  });

  it('merges an exported file without duplicates', () => {
    const a = new Favourites(new MemStorage());
    a.add('Paris', 48.8566, 2.3522);
    a.add('Brest', 48.39, -4.49);
    const b = new Favourites(new MemStorage());
    b.add('Paris', 48.8566, 2.3522);
    expect(b.importJson(a.exportJson())).toBe(1);
    expect(b.list().map((f) => f.name)).toEqual(['Paris', 'Brest']);
    expect(b.has(48.39, -4.49)).toBe(true);
  });
});
