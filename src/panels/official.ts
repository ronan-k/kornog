/**
 * The way to the official forecast. Kornog draws model output: nobody has read it before the sailor
 * does, and no warning is issued from it.
 */
import { h } from '../ui/dom';

const MARINE_BULLETIN = 'https://meteofrance.com/meteo-marine';

export function officialLink(text: string): HTMLElement {
  return h('a', { href: MARINE_BULLETIN, target: '_blank', rel: 'noopener' }, text, h('span.sr-only', null, ' (Météo-France, nouvel onglet)'));
}

export function officialNote(lead = 'Avant de sortir, lisez le'): HTMLElement {
  return h(
    'p.official-note',
    null,
    `${lead} `,
    officialLink('bulletin marine officiel de Météo-France'),
    ', ou celui du service météo du pays.'
  );
}
