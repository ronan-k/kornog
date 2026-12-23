/**
 * Service worker registration. The worker caches the app shell for offline start and adds the
 * cross-origin isolation headers GitHub Pages cannot set, so the map decoder can use threads.
 * The page is never reloaded on its own: a first visit runs without threads and the next one gets
 * them. A reload once did this at first visit; on a slow link it landed after the user had started
 * and wiped the open tool. A worker update is offered, never forced.
 */
import { L } from './i18n';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { Notices } from './ui/notices';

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
      text: L('Kornog a été mis à jour pendant que cette page était ouverte. Rechargez pour que tout fonctionne.', 'Kornog was updated while this page was open. Reload so that everything works.'),
      actions: [{ label: L('Recharger', 'Reload'), run: () => location.reload() }]
    });
  });
}

/**
 * Has the worker hold the whole published version, the files not opened yet included (charts, route
 * workers): asking for the page is enough, it names them all. The answer is not read, and the page
 * on screen does not change. Resolves with whether there was an answer.
 */
export const holdPublishedVersion = (): Promise<boolean> => fetch('./index.html').then((r) => r.ok, () => false);

/**
 * A first visit loads the app before the worker is in charge, so nothing of it is kept for offline
 * use. Once the worker controls the page, ask for the same files again (from the browser's own
 * cache): they pass through the worker, which keeps them. A new worker is asked the same: the one
 * before may have left a version half kept.
 */
async function keepShell(): Promise<void> {
  const mine = performance
    .getEntriesByType('resource')
    .map((e) => e.name)
    .filter((u) => u.startsWith(location.origin) && u.includes('/assets/'));
  await Promise.all([...new Set([...mine, new URL(maplibreWorkerUrl, document.baseURI).href])].map((u) => fetch(u).catch(() => {})));
  await holdPublishedVersion();
}

export function registerServiceWorker(notices: Notices): void {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  const register = async () => {
    // Read before registering: on a first visit Safari can put the worker in charge before 'installed' is heard
    const updating = !!navigator.serviceWorker.controller;
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      navigator.serviceWorker.addEventListener('controllerchange', () => void keepShell(), { once: true });
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        next?.addEventListener('statechange', () => {
          if (next.state === 'installed' && updating) {
            notices.show({
              id: 'sw-update',
              kind: 'info',
              timeout: 0,
              text: L('Une nouvelle version de Kornog est prête.', 'A new version of Kornog is ready.'),
              actions: [{ label: L('Recharger', 'Reload'), run: () => location.reload() }]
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
