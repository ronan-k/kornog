import { describe, expect, it } from 'vitest';
import { rankGeocoding } from '../../src/tools/search';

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
});
