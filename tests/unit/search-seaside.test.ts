import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { DEFAULT_UNITS } from '../../src/data/units';
import { createSearch, rankGeocoding } from '../../src/tools/search';
import harbours from '../fixtures/geocoding-harbours.json';

/** Answers of the place names service on 23 December 2026, untouched. */
type Place = { name: string; latitude: number; longitude: number; elevation?: number; population?: number; admin1?: string; country?: string };
const answers = harbours as Record<string, Place[]>;
const FRANCE = { lat: 46.6, lon: 2.5 };
const LA_ROCHELLE = { lat: 46.16, lon: -1.15 };
const first = (q: string, centre = FRANCE) => rankGeocoding(answers[q], centre)[0];

describe('places by the sea first', () => {
  it.each([
    ['Camaret', 'Camaret-sur-Mer', 48.27],
    ['Saint-Nazaire', 'Saint-Nazaire', 47.28],
    ['Saint-Gilles', 'Saint-Gilles-Croix-de-Vie', 46.7],
    ['Villefranche', 'Villefranche-sur-Mer', 43.7],
    ['Saint-Vaast', 'Saint-Vaast-la-Hougue', 49.59],
    ['Saint-Laurent', 'Saint-Laurent-du-Var', 43.67],
    ['La Trinité', 'La Trinité-sur-Mer', 47.59],
    ['Le Palais', 'Le Palais', 47.35],
    ['Port-Louis', 'Port-Louis', 47.71],
    ['Marennes', 'Marennes', 45.82],
    ['Perros', 'Perros-Guirec', 48.81],
    ['Royan', 'Royan', 45.63],
    ['Granville', 'Granville', 48.84],
    ['Bandol', 'Bandol', 43.14],
    ['Cassis', 'Cassis', 43.22],
    ['Loctudy', 'Loctudy', 47.83],
    ['Étel', 'Étel', 47.66],
    ['Brest', 'Brest', 48.39],
    ['La Rochelle', 'La Rochelle', 46.16],
    ['Hyères', 'Hyères', 43.12]
  ])('%s → %s, seen from France and from a boat at La Rochelle', (q, name, lat) => {
    for (const centre of [FRANCE, LA_ROCHELLE]) {
      const p = first(q, centre);
      expect(p.name).toBe(name);
      expect(p.latitude).toBeCloseTo(lat, 1);
    }
  });

  it.each([
    ['Portsmouth', { lat: 50.5, lon: -3 }, 50.8],
    ['Falmouth', { lat: 50.5, lon: -3 }, 50.15],
    ['Dartmouth', FRANCE, 50.35],
    ['Plymouth', FRANCE, 50.37],
    ['Newport', FRANCE, 51.59],
    ['Poole', FRANCE, 50.71],
    ['Santander', FRANCE, 43.47],
    ['Vigo', FRANCE, 42.23],
    ['Denia', FRANCE, 38.84],
    ['Cartagena', FRANCE, 37.6],
    ['Gijón', FRANCE, 43.54]
  ])('%s, British or Spanish', (q, centre, lat) => {
    expect(first(q, centre).latitude).toBeCloseTo(lat, 1);
  });

  it('puts the two harbours of Saint-Valery before the inland village', () => {
    expect(rankGeocoding(answers['Saint-Valery'], FRANCE).slice(0, 2).map((p) => p.name).sort()).toEqual(['Saint-Valery-en-Caux', 'Saint-Valery-sur-Somme']);
  });

  it('hides no inland place, and keeps it first when the map is on it', () => {
    for (const [q, list] of Object.entries(answers)) expect(rankGeocoding(list, FRANCE), q).toHaveLength(list.length);
    expect(first('Camaret', { lat: 44.2, lon: 4.9 }).name).toBe('Camaret-sur-Aigues');
    expect(first('Villefranche', { lat: 46, lon: 4.7 }).name).toBe('Villefranche-sur-Saône');
  });
});

describe('the list', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('gives the region and the country, no altitude, for one request', async () => {
    const get = vi.fn(async () => ({ data: { results: answers.Camaret } }));
    const el = createSearch({ client: { get }, settings: { get: () => ({ units: DEFAULT_UNITS }) }, map: null } as unknown as AppContext);
    document.body.replaceChildren(el);
    const input = el.querySelector('input')!;
    input.value = 'Camaret';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(400);
    expect(get).toHaveBeenCalledTimes(1);
    expect([...el.querySelectorAll('.search__option')].map((o) => o.textContent)).toEqual(['Camaret-sur-MerBretagne, France', 'Camaret-sur-AiguesRégion Provence-Alpes-Côte d\'Azur, France']);
  });
});
