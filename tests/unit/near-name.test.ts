import { describe, expect, it } from 'vitest';
import { nearName } from '../../src/data/near-name';

describe('name of a place opened by its coordinates', () => {
  it('is the tide port close by', () => {
    expect(nearName(48.39, -4.49, [])).toBe('Près de Brest');
  });
  it('is nothing further than 2 km away', () => {
    expect(nearName(48.42, -4.49, [])).toBeNull();
    expect(nearName(45, 5, [])).toBeNull();
  });
  it('is the nearest one, a favourite before a port at the same distance', () => {
    expect(nearName(48.3836, -4.495, [{ name: 'Mon mouillage', lat: 48.384, lon: -4.495 }])).toBe('Près de Mon mouillage');
  });
  it('elides, and does not say « près de près de »', () => {
    expect(nearName(47, -3, [{ name: 'Audierne', lat: 47.001, lon: -3 }])).toBe('Près d’Audierne');
    expect(nearName(47, -3, [{ name: 'Le Palais', lat: 47.001, lon: -3 }])).toBe('Près du Palais');
    expect(nearName(47, -3, [{ name: 'Les Sables', lat: 47.001, lon: -3 }])).toBe('Près des Sables');
    expect(nearName(47, -3, [{ name: 'Près de Brest', lat: 47.001, lon: -3 }])).toBe('Près de Brest');
  });
  it('leaves out names that are only coordinates', () => {
    expect(nearName(47, -3, [{ name: '47,00° N, 3,00° O', lat: 47, lon: -3 }])).toBeNull();
  });
});
