import { describe, expect, it } from 'vitest';
import { fallbackQueries, passagesNamed, rankGeocoding } from '../../src/tools/search';

const brestBY = { id: 1, name: 'Brest', latitude: 52.0976, longitude: 23.7341, country: 'Biélorussie', population: 340000 };
const brestFR = { id: 2, name: 'Brest', latitude: 48.3904, longitude: -4.4861, country: 'France', population: 139000 };
const brestFR2 = { id: 3, name: 'Brest', latitude: 48.4, longitude: -4.5, country: 'France' };

describe('rankGeocoding', () => {
  it('puts Brest (Brittany) before Brest (Belarus) when the map is centred on France', () => {
    const out = rankGeocoding([brestBY, brestFR], { lat: 47, lon: 2 });
    expect(out.map((r) => r.id)).toEqual([2, 1]);
  });

  it('puts Brest (Belarus) first when the map is centred near it', () => {
    const out = rankGeocoding([brestFR, brestBY], { lat: 52, lon: 21 });
    expect(out.map((r) => r.id)).toEqual([1, 2]);
  });

  it('breaks an exact distance tie on population, then keeps the API order', () => {
    const a = { id: 10, name: 'A', latitude: 10, longitude: 10, population: 5 };
    const b = { id: 11, name: 'B', latitude: 10, longitude: 10, population: 50 };
    const c = { id: 12, name: 'C', latitude: 10, longitude: 10, population: 50 };
    expect(rankGeocoding([a, b, c], { lat: 0, lon: 0 }).map((r) => r.id)).toEqual([11, 12, 10]);
  });

  it('does not mutate its input', () => {
    const input = [brestBY, brestFR, brestFR2];
    rankGeocoding(input, { lat: 47, lon: 2 });
    expect(input.map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it('puts the port of La Rochelle before nearer hamlets of the same name', () => {
    const port = { id: 1, latitude: 46.163, longitude: -1.152, population: 76810 };
    const hamlet = { id: 2, latitude: 48.022, longitude: 2.305 };
    const hamlet2 = { id: 3, latitude: 47.178, longitude: 0.226 };
    for (const centre of [{ lat: 46.6, lon: 2.5 }, { lat: 48, lon: 2 }]) expect(rankGeocoding([hamlet, hamlet2, port], centre)[0].id).toBe(1);
  });

  it('keeps a small place first when the map is right on it', () => {
    const here = { id: 1, latitude: 47.55, longitude: -3.0 };
    const town = { id: 2, latitude: 43.3, longitude: 3.5, population: 8000 };
    expect(rankGeocoding([town, here], { lat: 47.56, lon: -3.01 })[0].id).toBe(1);
  });
});

describe('fallbackQueries', () => {
  it('spells out « st » and « ste »', () => {
    expect(fallbackQueries('st malo')[0]).toBe('saint malo');
    expect(fallbackQueries('Ste-Marine')[0]).toBe('sainte-Marine');
  });
  it('puts back a missing apostrophe', () => {
    expect(fallbackQueries('ile d aix')[0]).toBe("ile d'aix");
    expect(fallbackQueries('l aber wrach')[0]).toBe("l'aber wrach");
  });
  it('looks for what a bay or an island is named after', () => {
    expect(fallbackQueries('baie de Quiberon')).toContain('Quiberon');
    expect(fallbackQueries("rade d'Hyères")).toContain('Hyères');
  });
  it('shortens a word with a typo at its end, never below 4 letters', () => {
    expect(fallbackQueries('la rochele')).toEqual(['la rochel', 'la roche']);
    expect(fallbackQueries('brst')).toEqual([]);
  });
});

describe('passagesNamed', () => {
  it('knows the narrows the place names service ignores, with or without accents', () => {
    expect(passagesNamed('raz de sein').map((o) => o.name)).toEqual(['Raz de Sein']);
    expect(passagesNamed('Bréhat').map((o) => o.name)).toEqual(['Abords de Bréhat']);
    expect(passagesNamed('ile de batz').map((o) => o.name)).toEqual(['Chenal de l’Île de Batz']);
    expect(passagesNamed('raz').length).toBe(3);
  });
  it('stays out of the way of ordinary searches', () => {
    for (const q of ['de', 'saint', 'chenal', 'brest', 'La Rochelle', 'pa']) expect(passagesNamed(q), q).toEqual([]);
  });
});
