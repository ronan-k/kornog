import { describe, expect, it } from 'vitest';
import { rainSentence, temperatureSentence } from '../../src/tools/route';

describe('route summary sentences', () => {
  it('reports no notable rain under 0.1 mm/h', () => {
    expect(rainSentence(0.04, 'Précipitations les plus fortes 0,0 mm/h vers 0,00 km.')).toBe('Pas de précipitations notables.');
    expect(rainSentence(null, 'x')).toBe('Pas de précipitations notables.');
  });
  it('keeps the detailed sentence from 0.1 mm/h', () => {
    expect(rainSentence(0.1, 'détail')).toBe('détail');
  });
  it('says "autour de" when min and max read the same', () => {
    const f = (v: number) => `${Math.round(v)} °C`;
    expect(temperatureSentence(11.2, 11.4, f)).toBe('Température autour de 11 °C.');
    expect(temperatureSentence(9, 12, f)).toBe('Températures de 9 °C à 12 °C.');
  });
});
