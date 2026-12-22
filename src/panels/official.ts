/**
 * The way to the official forecast. Kornog draws model output: nobody has read it before the sailor
 * does, and no warning is issued from it.
 */
import { L } from '../i18n';
import { h } from '../ui/dom';

const MARINE_BULLETIN = 'https://meteofrance.com/meteo-marine';

export function officialLink(text: string): HTMLElement {
  return h('a', { href: MARINE_BULLETIN, target: '_blank', rel: 'noopener' }, text, h('span.sr-only', null, L(' (Météo-France, nouvel onglet)', ' (Météo-France, new tab)')));
}

export function officialNote(lead = L('Avant de sortir, lisez le', 'Before you go out, read the')): HTMLElement {
  return h(
    'p.official-note',
    null,
    `${lead} `,
    officialLink(L('bulletin marine officiel de Météo-France', 'official Météo-France shipping forecast')),
    L(', ou celui du service météo du pays.', ', or that of the country’s own weather service.')
  );
}
