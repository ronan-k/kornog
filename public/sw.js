/*
 * Kornog service worker.
 * 1. Cross-origin isolation: GitHub Pages cannot send COOP/COEP headers, so same-origin responses
 *    get them here (COEP "credentialless" keeps keyless cross-origin data and tiles loading).
 * 2. Offline start: the app shell (pages, scripts, styles, fonts) is cached as it is fetched;
 *    pages are network-first, hashed assets cache-first. Basemap style, glyphs and sprites are
 *    served stale-while-revalidate. Weather data is not cached here: the app keeps its own cache.
 */
const SHELL = 'kornog-shell-v2';
const BASEMAP = 'kornog-basemap-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(['./', './index.html', './manifest.webmanifest', './favicon.svg', './icons/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // Only this worker's own cache families: the weather block cache (kornog-om-*) must survive
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('kornog-shell-') || k.startsWith('kornog-basemap-')) && k !== SHELL && k !== BASEMAP).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isolate(response) {
  if (!response || response.status === 0 || response.type === 'opaque') return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** With a cached copy at hand, a network that has not answered after this long loses the race. */
const NETWORK_FIRST_TIMEOUT_MS = 4000;

async function networkFirst(request) {
  const cache = await caches.open(SHELL);
  const fallback = () => cache.match(request).then((hit) => hit || cache.match('./index.html'));
  const cachedNow = await fallback();
  const ctl = cachedNow ? new AbortController() : undefined;
  const timer = ctl ? setTimeout(() => ctl.abort(), NETWORK_FIRST_TIMEOUT_MS) : undefined;
  try {
    const response = await fetch(request, ctl ? { signal: ctl.signal } : undefined);
    if (response.ok) cache.put(request, response.clone());
    return isolate(response);
  } catch {
    const cached = cachedNow || (await fallback());
    if (cached) return isolate(cached);
    throw new Error('offline');
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(request);
  if (cached) return isolate(cached);
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return isolate(response);
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(BASEMAP);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => cached);
  return cached || network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (request.mode === 'navigate') event.respondWith(networkFirst(request));
    else if (url.pathname.includes('/assets/')) event.respondWith(cacheFirst(request));
    else event.respondWith(networkFirst(request));
    return;
  }
  if (url.hostname === 'tiles.openfreemap.org' && /\/(styles|fonts|sprites)\//.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
