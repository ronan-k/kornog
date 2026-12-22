import { afterEach, describe, expect, it, vi } from 'vitest';

const load = async (kept: string | null, language: string, mode = 'production') => {
  vi.resetModules();
  vi.stubEnv('MODE', mode);
  localStorage.clear();
  if (kept) localStorage.setItem('kornog.lang.v1', kept);
  vi.stubGlobal('navigator', { language });
  return import('../../src/i18n');
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe('language of the interface', () => {
  it('follows the browser: French, else English', async () => {
    expect((await load(null, 'fr-CA')).L('Vent', 'Wind')).toBe('Vent');
    const en = await load(null, 'de-DE');
    expect([en.L('Vent', 'Wind'), en.LOCALE]).toEqual(['Wind', 'en-GB']);
  });
  it('keeps the choice made in the settings, and starts again only when it changes', async () => {
    expect((await load('en', 'fr-FR')).LANG).toBe('en');
    const fr = await load('fr', 'en-US');
    const reload = vi.fn();
    fr.setLang('fr', reload);
    expect(reload).not.toHaveBeenCalled();
    fr.setLang('en', reload);
    expect(reload).toHaveBeenCalledOnce();
    expect(localStorage.getItem('kornog.lang.v1')).toBe('en');
  });
});
