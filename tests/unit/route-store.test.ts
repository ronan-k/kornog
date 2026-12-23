import { describe, expect, it, vi } from 'vitest';
import { loadDraft, recentPlaces, rememberPlace, routeTitle, saveDraft, SavedRoutes } from '../../src/tools/route-store';

const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const A = { lat: 47.58, lon: -3.02, name: 'La Trinité' };
const B = { lat: 47.34, lon: -3.15, name: 'Le Palais' };

describe('routes kept on the device', () => {
  it('saves with a name, renames, deletes and brings back in place', () => {
    const s = store();
    const routes = new SavedRoutes(s);
    const one = routes.add([A, B]).route;
    const two = routes.add([B, A], 'Retour').route;
    expect(one.name).toBe('La Trinité → Le Palais');
    expect(routes.list().map((r) => r.name)).toEqual(['Retour', 'La Trinité → Le Palais']);
    routes.rename(one.id, '  Aller  ');
    routes.rename(two.id, '   ');
    expect(new SavedRoutes(s).list().map((r) => r.name)).toEqual(['Retour', 'Aller']);
    const undo = routes.remove(two.id);
    expect(routes.list()).toHaveLength(1);
    undo();
    expect(new SavedRoutes(s).list().map((r) => r.name)).toEqual(['Retour', 'Aller']);
  });
  it('the same route is saved once', () => {
    const routes = new SavedRoutes(store());
    routes.add([A, B]);
    routes.add([A, B]);
    expect(routes.list()).toHaveLength(1);
    expect(routes.find([A, B])).toBeDefined();
    expect(routes.find([B, A])).toBeUndefined();
  });
  it('says when the device refuses to keep it, and tries again when asked again', () => {
    let room = false;
    const s = store();
    const routes = new SavedRoutes({ ...s, setItem: (k, v) => {
      if (!room) throw new DOMException('full', 'QuotaExceededError');
      s.setItem(k, v);
    } });
    expect(routes.add([A, B]).kept).toBe(false);
    expect(routes.isKept([A, B])).toBe(false);
    expect(routes.list()).toHaveLength(1);
    room = true;
    expect(routes.add([A, B]).kept).toBe(true);
    expect(routes.isKept([A, B])).toBe(true);
    expect(new SavedRoutes(s).list()).toHaveLength(1);
  });
  it('without any storage, nothing is said to be kept', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(new SavedRoutes().add([A, B]).kept).toBe(false);
    vi.unstubAllGlobals();
  });
  it('two tabs do not erase each other’s routes, and show them', () => {
    const [one, two] = [new SavedRoutes(localStorage), new SavedRoutes(localStorage)];
    const shown = vi.fn();
    const off = two.subscribe(shown);
    const a = one.add([A, B], 'A').route;
    window.dispatchEvent(new StorageEvent('storage', { key: 'kornog.routes.v1' }));
    expect(shown).toHaveBeenCalledOnce();
    expect(two.list().map((r) => r.name)).toEqual(['A']);
    const b = one.add([B, A], 'B').route;
    two.rename(a.id, 'A2');
    expect(two.list().map((r) => r.name)).toEqual(['B', 'A2']);
    const undo = one.remove(a.id);
    two.remove(b.id);
    undo();
    expect(new SavedRoutes(localStorage).list().map((r) => r.name)).toEqual(['A2']);
    // Saved elsewhere meanwhile: the same route is not saved twice
    expect(two.add([A, B]).route.id).toBe(a.id);
    off();
    window.dispatchEvent(new StorageEvent('storage', { key: 'kornog.routes.v1' }));
    expect(shown).toHaveBeenCalledTimes(3);
    localStorage.clear();
  });
  it('names the oldest route when a new one takes its place', () => {
    const routes = new SavedRoutes(store());
    const at = (i: number) => [{ lat: 40 + i / 10, lon: 1 }, { lat: 40 + i / 10, lon: 2 }];
    for (let i = 0; i < 100; i++) expect(routes.add(at(i), `r${i}`).dropped).toBeNull();
    expect(routes.add(at(100), 'r100').dropped).toBe('r0');
    expect(routes.list()).toHaveLength(100);
  });
  it('drops what cannot be read', () => {
    const s = store();
    s.setItem('kornog.routes.v1', JSON.stringify([{ id: 'x', name: 'n', points: [A] }, { id: 'y', name: 'ok', points: [A, B] }, null]));
    expect(new SavedRoutes(s).list().map((r) => r.name)).toEqual(['ok']);
    s.setItem('kornog.routes.v1', '{');
    expect(new SavedRoutes(s).list()).toEqual([]);
  });
  it('keeps the draft with its departure', () => {
    const s = store();
    expect(loadDraft(s)).toBeNull();
    saveDraft({ points: [A, B], departure: 5 }, s);
    expect(loadDraft(s)).toEqual({ points: [A, B], departure: 5 });
    saveDraft({ points: [], departure: null }, s);
    expect(loadDraft(s)).toBeNull();
  });
  it('remembers named places, latest first, once each, never the position', () => {
    const s = store();
    rememberPlace(A, s);
    rememberPlace(B, s);
    rememberPlace(A, s);
    rememberPlace({ lat: 1, lon: 1 }, s);
    rememberPlace({ lat: 2, lon: 2, name: 'Ma position', here: true }, s);
    expect(recentPlaces(s).map((p) => p.name)).toEqual(['La Trinité', 'Le Palais']);
  });
  it('titles a route with what is known', () => {
    expect(routeTitle([A, { lat: 1, lon: 1 }, B])).toBe('La Trinité → Le Palais, 1 étape');
    expect(routeTitle([{ lat: 47.5, lon: -3 }, B])).toMatch(/^47.*→ Le Palais$/);
  });
});
