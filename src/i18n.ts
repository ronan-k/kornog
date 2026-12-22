/**
 * The language of the interface: French, or English for everyone else. Both texts stand side by side
 * where they are used, `L('Vent', 'Wind')`, so that neither is forgotten when one changes. The
 * language is fixed for the life of the page: choosing another reloads it.
 */
export type Lang = 'fr' | 'en';

const KEY = 'kornog.lang.v1';

function detect(): Lang {
  try {
    const kept = globalThis.localStorage?.getItem(KEY);
    if (kept === 'fr' || kept === 'en') return kept;
  } catch {
    // private mode: the browser's language decides
  }
  if (import.meta.env?.MODE === 'test') return 'fr';
  return (globalThis.navigator?.language ?? 'fr').toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

export const LANG: Lang = detect();
/** For Intl: British English keeps the 24-hour clock and the day before the month. */
export const LOCALE = LANG === 'fr' ? 'fr-FR' : 'en-GB';

/** The text of the current language. */
export function L<T>(fr: T, en: T): T {
  return LANG === 'fr' ? fr : en;
}

/** Keep the choice and start again in that language. */
export function setLang(lang: Lang, reload: () => void = () => location.reload()): void {
  if (lang === LANG) return;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    return;
  }
  reload();
}
