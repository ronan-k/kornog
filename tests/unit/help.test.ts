// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { beaufort } from '../../src/data/units';
import { BEAUFORT_ROWS, createHelpDialog } from '../../src/ui/help';

const KT = 0.514444;

describe('help', () => {
  // Half a knot of slack: the scale is defined in m/s and its knots are rounded
  it('gives the same Beaufort limits as the rest of the app', () => {
    for (const { force, from, to } of BEAUFORT_ROWS) {
      expect(beaufort((from + 0.5) * KT), `${from} nd`).toBe(force);
      if (to !== null) expect(beaufort((to - 0.5) * KT), `${to} nd`).toBe(force);
    }
    expect(BEAUFORT_ROWS.map((r) => r.force)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('says first what Kornog must not be used for', () => {
    const dialog = createHelpDialog(() => undefined);
    const safety = dialog.querySelector('.help__safety')!;
    for (const word of [/carte marine/, /profondeur/i, /roche/, /bulletin/, /VHF/]) expect(safety.textContent).toMatch(word);
    expect(safety.compareDocumentPosition(dialog.querySelector('details')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('explains the gestures, the knot, the layers and how far to trust a forecast', () => {
    const titles = [...createHelpDialog(() => undefined).querySelectorAll('summary')].map((s) => s.textContent);
    expect(titles).toEqual(expect.arrayContaining(['Les gestes', 'Nœuds et Beaufort', 'Les couches', 'Jusqu’où croire une prévision', 'Kornog sur l’écran d’accueil']));
  });

  it('defines the words of the sea in one sentence each, in French and in English', async () => {
    const read = async (lang: 'fr' | 'en') => {
      localStorage.setItem('kornog.lang.v1', lang);
      vi.resetModules();
      const { createHelpDialog: create } = await import('../../src/ui/help');
      return create(() => undefined).textContent!;
    };
    const fr = await read('fr');
    for (const sentence of [/Un nœud \(nd\) est/, /Une rafale est /, /La houle, ce sont /, /La période est /, /Le coefficient de marée .* dit /]) expect(fr).toMatch(sentence);
    const en = await read('en');
    for (const sentence of [/One knot \(kn\) is/, /A gust is /, /Swell is /, /The period is /, /The tidal coefficient .* says /]) expect(en).toMatch(sentence);
    localStorage.clear();
  });

  it('leads to the sources and licences', () => {
    const about = vi.fn();
    const dialog = createHelpDialog(about);
    dialog.close = vi.fn();
    dialog.querySelector<HTMLButtonElement>('.help__about')!.click();
    expect(dialog.close).toHaveBeenCalled();
    expect(about).toHaveBeenCalled();
  });
});
