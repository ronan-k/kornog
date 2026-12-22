/**
 * First-visit aid: one small card over the map, gone for good once read or once a place is opened.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import type { UnitPrefs } from '../data/units';
import { radioRow } from './dialogs';
import { h, icon } from './dom';
import { ICONS } from './icons';

const KEY = 'kornog.welcome.v1';

/** Decided once, then kept: the service worker reloads the page during a first visit. */
export function firstVisit(storage: Storage | undefined): boolean {
  if (!storage) return false;
  try {
    const known = storage.getItem(KEY);
    if (known) return known === 'pending';
    for (let i = 0; i < storage.length; i++) if (storage.key(i)?.startsWith('kornog.')) return false;
    storage.setItem(KEY, 'pending');
    return true;
  } catch {
    return false;
  }
}

export function createWelcome(ctx: Pick<AppContext, 'store' | 'settings'>, storage: Storage | undefined, openHelp: () => void): HTMLElement | null {
  if (!firstVisit(storage)) return null;
  const units = () => ctx.settings.get().units;
  const close = () => {
    unsub();
    try {
      storage?.setItem(KEY, 'seen');
    } catch {
      // the card comes back next time
    }
    const hadFocus = el.contains(document.activeElement);
    el.remove();
    if (hadFocus) document.querySelector<HTMLElement>('.search input')?.focus({ preventScroll: true });
  };
  const askHelp = () => {
    close();
    openHelp();
  };
  const el: HTMLElement = h(
    'section.welcome.surface',
    { 'aria-labelledby': 'welcome-title' },
    h('h2.welcome__title', { id: 'welcome-title' }, L('Bienvenue à bord', 'Welcome aboard')),
    h('p', null, L('Cherchez votre port ou touchez la carte : la prévision du lieu s’ouvre. La frise, en bas, change l’heure.', 'Search for your port or tap the map: the forecast for that place opens. The timeline, at the bottom, changes the time.')),
    radioRow<UnitPrefs['speed']>('welcome-wind', L('Le vent en', 'Wind in'), [['kt', L('nœuds', 'knots')], ['kmh', 'km/h'], ['bft', 'Beaufort']], () => units().speed, (v) => ctx.settings.update({ units: { ...units(), speed: v } })),
    h('p.small.muted', null, L('1 nœud (nd) = 1,85 km/h. Les couleurs vont du bleu, vent faible, au violet, tempête.', '1 knot (kn) = 1.85 km/h. Colours run from blue, light wind, to purple, storm.')),
    h('div.welcome__actions', null, h('button.btn.btn--primary', { type: 'button', onclick: close }, L('Compris', 'Got it')), h('button.btn', { type: 'button', onclick: askHelp }, L('Aide', 'Help'))),
    h('button.btn.btn--icon.welcome__close', { type: 'button', 'aria-label': L('Fermer', 'Close'), onclick: close }, icon(ICONS.close))
  );
  const unsub = ctx.store.on(['point'], (s) => {
    if (s.point) close();
  });
  return el;
}
