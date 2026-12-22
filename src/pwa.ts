/**
 * Service worker registration. The worker caches the app shell for offline start and adds the
 * cross-origin isolation headers GitHub Pages cannot set, so the map decoder can use threads.
 * A worker update is offered, never forced.
 */
import type { Notices } from './ui/notices';

const RELOAD_FLAG = 'kornog.coi-reload';

function reloadDone(): boolean {
  try {
    return localStorage.getItem(RELOAD_FLAG) !== null;
  } catch {
    return true; // cannot remember it, so never risk a reload loop
  }
}

/**
 * Safari does not know the "credentialless" policy the worker sets, so a reload can never isolate
 * the page there: it would only make the first visit blink.
 */
const canIsolate = () => !('GestureEvent' in window);

/** True once the flag is stored; false when storage is unavailable (then no reload happens). */
function markReloadDone(): boolean {
  try {
    localStorage.setItem(RELOAD_FLAG, '1');
    return true;
  } catch {
    return false;
  }
}

/**
 * A page left open while a new version is published still asks for the old version's lazy files,
 * which no longer exist: charts and soundings would silently stop opening. Say so, once.
 */
export function watchStaleVersion(notices: Notices): void {
  window.addEventListener('vite:preloadError', () => {
    if (!navigator.onLine) return;
    notices.show({
      id: 'sw-update',
      kind: 'warning',
      timeout: 0,
      text: 'Kornog a été mis à jour pendant que cette page était ouverte. Rechargez pour que tout fonctionne.',
      actions: [{ label: 'Recharger', run: () => location.reload() }]
    });
  });
}

export function registerServiceWorker(notices: Notices): void {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  const register = async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      // First visit: reload once so the page itself is served cross-origin isolated. One-off per
      // installation: a browser that never becomes isolated must not reload at every session.
      if (!crossOriginIsolated && canIsolate() && !reloadDone()) {
        const reload = () => {
          const marked = markReloadDone();
          if (marked) location.reload();
          return marked;
        };
        await navigator.serviceWorker.ready;
        // `ready` can resolve before the new worker has claimed this page
        if (!navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true });
        // No reload when the flag cannot be written: updates must still be heard of
        else if (reload()) return;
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
  };
  // The app boots asynchronously (the basemap is awaited first): `load` has often fired already
  if (document.readyState === 'complete') void register();
  else window.addEventListener('load', () => void register());
}
