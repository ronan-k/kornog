/**
 * "Mode sans carte": shown when the browser has no WebGL 2 (on an iPhone, usually Lockdown Mode).
 * The forecast does not need the map, so the app starts anyway with search, favourites, the point
 * panel as the main page, the cockpit view, settings and About.
 */
import { L } from '../i18n';
import { h } from './dom';

export function createNoMapBanner(): HTMLElement {
  return h(
    'section.nomap__banner',
    { role: 'note', 'aria-label': L('Mode sans carte', 'No-map mode'), 'data-testid': 'nomap-banner' },
    h('p', null, L('La carte animée a besoin de WebGL 2, désactivé sur cet appareil (mode Isolement ?). Les prévisions restent disponibles.', 'The animated map needs WebGL 2, which is off on this device (Lockdown Mode?). Forecasts are still available.')),
    h(
      'details.nomap__steps',
      null,
      h('summary', null, L('Réactiver la carte sur iPhone', 'Turn the map back on, on iPhone')),
      h(
        'ol',
        null,
        h('li', null, L('Réglages, puis Confidentialité et sécurité, puis Mode Isolement : l’éteindre rétablit WebGL 2 pour tous les sites.', 'Settings, then Privacy & Security, then Lockdown Mode: turning it off brings WebGL 2 back for every site.')),
        h('li', null, L('Ou, pour Kornog seulement : dans Safari, touchez aA dans la barre d’adresse, puis Réglages du site Web, et désactivez le Mode Isolement pour ce site.', 'Or, for Kornog only: in Safari, tap aA in the address bar, then Website Settings, and turn Lockdown Mode off for this site.')),
        h('li', null, L('Rechargez ensuite la page (ou rouvrez l’app installée sur l’écran d’accueil).', 'Then reload the page (or reopen the app installed on the home screen).'))
      )
    )
  );
}
