/**
 * Service worker registration. The worker caches the app shell for offline start and adds the
 * cross-origin isolation headers GitHub Pages cannot set, so the map decoder can use threads.
 * A worker update is offered, never forced.
 */
import type { Notices } from './ui/notices';

export function registerServiceWorker(notices: Notices): void {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      // First visit: reload once so the page itself is served cross-origin isolated
      if (!crossOriginIsolated && !sessionStorage.getItem('kornog.coi-reload')) {
        await navigator.serviceWorker.ready;
        if (navigator.serviceWorker.controller) {
          sessionStorage.setItem('kornog.coi-reload', '1');
          location.reload();
          return;
        }
      }
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        next?.addEventListener('statechange', () => {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            notices.show({
              id: 'sw-update',
              kind: 'info',
              timeout: 0,
              text: 'Une nouvelle version de Kornog est prête.',
              actions: [{ label: 'Recharger', run: () => location.reload() }]
            });
          }
        });
      });
    } catch (e) {
      console.warn('[kornog] service worker registration failed', e);
    }
  });
}
