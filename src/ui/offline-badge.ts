/**
 * What says « offline » outside the regions dialog: the badge of the top bar, and the notice that
 * tells why the map is empty (the legend line that carries the same reason is hidden on phones).
 */
import { L } from '../i18n';
import type { MapStatus } from '../layers/controller';
import type { Connectivity } from '../offline/connectivity';
import type { RegionStore } from '../offline/store';
import { h, icon } from './dom';
import { ICONS } from './icons';
import type { Notices } from './notices';

export type OfflineSignal = Pick<Connectivity, 'state' | 'browserOffline'>;

export function isOffline(c: OfflineSignal): boolean {
  return c.state === 'offline' || c.browserOffline;
}

export interface OfflineBadgeDeps {
  connectivity: OfflineSignal & Pick<Connectivity, 'subscribe'>;
  regions: Pick<RegionStore, 'regionAt' | 'subscribe'>;
  /** Centre of the map, or of the shared view while there is no map. */
  centre: () => { lat: number; lon: number };
  onOpen: () => void;
  announce: (text: string) => void;
}

export interface OfflineBadge {
  el: HTMLButtonElement;
  /** Look again, after the map has moved. */
  refresh: () => void;
}

export function createOfflineBadge({ connectivity, regions, centre, onOpen, announce }: OfflineBadgeDeps): OfflineBadge {
  const name = h('span.offline-badge__region');
  const el = h(
    'button.btn.offline-badge',
    { type: 'button', hidden: true, onclick: onOpen },
    icon(ICONS.offline),
    h('span.offline-badge__text', null, h('span.offline-badge__state', null, L('Hors ligne', 'Offline')), name),
    h('span.sr-only', null, L(', ouvrir les zones hors ligne', ', open the offline areas'))
  );
  let shown = isOffline(connectivity);
  const refresh = () => {
    const offline = isOffline(connectivity);
    el.hidden = !offline;
    if (!offline) return;
    const { lat, lon } = centre();
    const region = regions.regionAt(lat, lon)?.name ?? '';
    name.textContent = region;
    name.hidden = !region;
  };
  connectivity.subscribe(() => {
    refresh();
    const offline = isOffline(connectivity);
    if (offline !== shown) announce(offline ? L('Hors ligne', 'Offline') : L('De nouveau en ligne', 'Back online'));
    shown = offline;
  });
  regions.subscribe(refresh);
  refresh();
  return { el, refresh };
}

const NOTICE_ID = 'offline-missing';

/**
 * Keeps the reason of an empty offline map on screen until the map draws again. A notice the user
 * closed is not shown again for the same reason.
 */
export function createOfflineNotice(notices: Pick<Notices, 'show' | 'dismiss'>, connectivity: OfflineSignal): (status: Pick<MapStatus, 'kind' | 'reason'>) => void {
  let shown: string | null = null;
  return ({ kind, reason }) => {
    if (kind === 'unavailable' && reason && isOffline(connectivity)) {
      if (reason === shown) return;
      shown = reason;
      notices.show({ id: NOTICE_ID, kind: 'warning', text: reason });
    } else if (kind === 'ready' || !isOffline(connectivity)) {
      if (shown === null) return;
      shown = null;
      notices.dismiss(NOTICE_ID);
    }
  };
}
