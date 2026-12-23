import { describe, expect, it } from 'vitest';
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
    const one = routes.add([A, B]);
    const two = routes.add([B, A], 'Retour');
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
