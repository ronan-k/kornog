import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { findPlaces, localSuggestions } from '../../src/tools/place-search';
import { nameNear } from '../../src/tools/point-name';

const home = { lat: 47.587, lon: -3.029, name: 'La Trinité-sur-Mer' };
const fav = { lat: 47.347, lon: -3.153, name: 'Le Palais' };

describe('what a field suggests', () => {
  const known = { canLocate: true, home, favourites: [fav, { ...home, name: 'Maison' }], recent: [{ ...fav }, { lat: 46.15, lon: -1.17, name: 'Les Minimes' }] };
  it('starts with my position, my port, the favourites and the last places, each once', () => {
    expect(localSuggestions('', known).map((o) => [o.kind, o.point?.name])).toEqual([['here', undefined], ['home', 'La Trinité-sur-Mer'], ['favourite', 'Le Palais'], ['recent', 'Les Minimes']]);
  });
  it('narrows while typing, whatever the accents and capitals', () => {
    expect(localSuggestions('trinite', known).map((o) => o.kind)).toEqual(['home']);
    expect(localSuggestions('MINI', known).map((o) => o.kind)).toEqual(['recent']);
    expect(localSuggestions('ma pos', known).map((o) => o.kind)).toEqual(['here']);
  });
  it('leaves out the position when the device cannot give it', () => {
    expect(localSuggestions('', { ...known, canLocate: false }).some((o) => o.kind === 'here')).toBe(false);
  });
});

describe('the places found', () => {
  const ctx = (results: unknown[]) => {
    const get = vi.fn(async (_url: string) => ({ data: { results } }));
    return { get, ctx: { map: null, client: { get } } as unknown as AppContext };
  };
  it('come with their region, so that namesakes are told apart', async () => {
    const { ctx: c } = ctx([{ name: 'Le Palais', latitude: 47.347, longitude: -3.153, admin1: 'Bretagne', country: 'France' }]);
    expect(await findPlaces(c, 'le palais', new AbortController().signal)).toEqual([{ kind: 'place', point: { lat: 47.347, lon: -3.153, name: 'Le Palais' }, detail: 'Bretagne, France' }]);
  });
  it('know the narrows, and take coordinates without asking anyone', async () => {
    const { ctx: c, get } = ctx([]);
    expect((await findPlaces(c, 'raz de sein', new AbortController().signal))[0].point!.name).toBe('Raz de Sein');
    get.mockClear();
    expect(await findPlaces(c, '47,5; -3,1', new AbortController().signal)).toEqual([{ kind: 'place', point: { lat: 47.5, lon: -3.1 }, detail: 'Coordonnées' }]);
    expect(get).not.toHaveBeenCalled();
  });
});

describe('the name of a point tapped on the map', () => {
  const none = { mine: [], ports: [], places: [], marks: [] };
  it('is the port close by', () => {
    expect(nameNear({ lat: 47.35, lon: -3.15 }, { ...none, ports: [fav] })).toBe('Près du Palais');
    expect(nameNear({ lat: 47.35, lon: -3.15 }, { ...none, mine: [{ ...fav, name: 'Étel' }] })).toBe('Près d’Étel');
  });
  it('keeps the very name of a place of mine', () => {
    expect(nameNear({ lat: 47.34701, lon: -3.153 }, { ...none, mine: [fav] })).toBe('Le Palais');
  });
  it('is the mark when it is right there, else the port first', () => {
    const mark = { lat: 47.351, lon: -3.15, name: 'Taillefer' };
    expect(nameNear({ lat: 47.35, lon: -3.15 }, { ...none, ports: [fav], marks: [mark] })).toBe('Près de Taillefer');
    expect(nameNear({ lat: 47.35, lon: -3.165 }, { ...none, ports: [fav], marks: [mark] })).toBe('Près du Palais');
  });
  it('is never a cable or a mooring buoy, and an island has its article', () => {
    const cable = { name: 'EDF 1', lat: 47.34456, lon: -2.88155, kind: 'special' };
    const light = { name: 'Ile de Hoedic', lat: 47.34438, lon: -2.87471, kind: 'light' };
    const p = { lat: 47.34, lon: -2.88 };
    expect(nameNear(p, { ...none, marks: [cable, light] })).toBe('Près de l’île de Hoedic');
    expect(nameNear(p, { ...none, marks: [cable] })).toBeNull();
  });
  it('is nothing at sea', () => {
    expect(nameNear({ lat: 46, lon: -6 }, { ...none, ports: [fav], marks: [{ ...fav, name: 'x' }] })).toBeNull();
  });
});
