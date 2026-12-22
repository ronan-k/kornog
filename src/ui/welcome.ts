/**
 * First-visit aid: one small card over the map, gone for good once read or once a place is opened.
 */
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
    h('h2.welcome__title', { id: 'welcome-title' }, 'Bienvenue à bord'),
    h('p', null, 'Cherchez votre port ou touchez la carte : la prévision du lieu s’ouvre. La frise, en bas, change l’heure.'),
    radioRow<UnitPrefs['speed']>('welcome-wind', 'Le vent en', [['kt', 'nœuds'], ['kmh', 'km/h'], ['bft', 'Beaufort']], () => units().speed, (v) => ctx.settings.update({ units: { ...units(), speed: v } })),
    h('p.small.muted', null, '1 nœud (nd) = 1,85 km/h. Les couleurs vont du bleu, vent faible, au violet, tempête.'),
    h('div.welcome__actions', null, h('button.btn.btn--primary', { type: 'button', onclick: close }, 'Compris'), h('button.btn', { type: 'button', onclick: askHelp }, 'Aide')),
    h('button.btn.btn--icon.welcome__close', { type: 'button', 'aria-label': 'Fermer', onclick: close }, icon(ICONS.close))
  );
  const unsub = ctx.store.on(['point'], (s) => {
    if (s.point) close();
  });
  return el;
}
