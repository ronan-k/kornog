/**
 * "Mode sans carte": shown when the browser has no WebGL 2 (on an iPhone, usually Lockdown Mode).
 * The forecast does not need the map, so the app starts anyway with search, favourites, the point
 * panel as the main page, the cockpit view, settings and About.
 */
import { h } from './dom';

export function createNoMapBanner(): HTMLElement {
  return h(
    'section.nomap__banner',
    { role: 'note', 'aria-label': 'Mode sans carte', 'data-testid': 'nomap-banner' },
    h('p', null, 'La carte animée a besoin de WebGL 2, désactivé sur cet appareil (mode Isolement ?). Les prévisions restent disponibles.'),
    h(
      'details.nomap__steps',
      null,
      h('summary', null, 'Réactiver la carte sur iPhone'),
      h(
        'ol',
        null,
        h('li', null, 'Réglages, puis Confidentialité et sécurité, puis Mode Isolement : l’éteindre rétablit WebGL 2 pour tous les sites.'),
        h('li', null, 'Ou, pour Kornog seulement : dans Safari, touchez aA dans la barre d’adresse, puis Réglages du site Web, et désactivez le Mode Isolement pour ce site.'),
        h('li', null, 'Rechargez ensuite la page (ou rouvrez l’app installée sur l’écran d’accueil).')
      )
    )
  );
}
