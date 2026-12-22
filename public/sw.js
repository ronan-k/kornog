/*
 * Kornog service worker.
 * 1. Cross-origin isolation: GitHub Pages cannot send COOP/COEP headers, so same-origin responses
 *    get them here (COEP "credentialless" keeps keyless cross-origin data and tiles loading).
 * 2. Offline start: the app shell (pages, scripts, styles, fonts) is cached as it is fetched;
 *    pages are network-first, hashed assets cache-first. Basemap style, TileJSON, glyphs and sprites
 *    are served stale-while-revalidate.
 * 3. Offline regions (kornog-offline-* caches, filled only by a download the user starts): when the
 *    network fails, basemap assets are looked up in any cache. Tiles are read from any cache before
 *    the network and are never written here. The size request (HEAD) on a weather file is answered
 *    from a region's metadata entry when there is one. Weather data is not cached by this worker.
 * 4. Files of sea marks (seamarks/*.json, dated in their address): kept once read, then answered from
 *    any cache; without a network an older date will do.
 */
const SHELL = 'kornog-shell-v2';
const BASEMAP = 'kornog-basemap-v1';
/** Shared with the page code, which writes the region caches. */
const OFFLINE_PREFIX = 'kornog-offline-';
const FILE_SIZE_HEADER = 'X-Kornog-File-Size';
const LAST_MODIFIED_HEADER = 'X-Kornog-Last-Modified';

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
const NETWORK_FIRST_TIMEOUT_MS = 1500;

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

/** Hashed assets and basemap URLs identify their content, so a Vary header must not hide a stored response. */
const ANY_CACHE_MATCH = { ignoreVary: true };

async function cacheFirst(request) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(request, ANY_CACHE_MATCH);
  if (cached) return isolate(cached);
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return isolate(response);
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(BASEMAP);
  const cached = await cache.match(request);
  const network = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  });
  // A copy held by an offline region answers at once too: at sea a phone often has a signal that
  // never answers, and waiting for that request to fail would leave the map without its style
  const held = cached || (await caches.match(request, ANY_CACHE_MATCH).catch(() => undefined));
  if (!held) return network;
  network.catch(() => {});
  return held;
}

/** Tiles: any cache first, then the network, never written (only a user download stores tiles). */
async function tileFromAnyCache(request) {
  return (await caches.match(request, ANY_CACHE_MATCH).catch(() => undefined)) || fetch(request);
}

/** A file of sea marks. Failing is an answer too: the app page in its place would read as « no mark ». */
async function markFile(request) {
  const held = await caches.match(request, ANY_CACHE_MATCH).catch(() => undefined);
  if (held) return isolate(held);
  try {
    const response = await fetch(request);
    if (response.ok) (await caches.open(SHELL)).put(request, response.clone());
    return isolate(response);
  } catch (error) {
    const older = await caches.match(request, { ...ANY_CACHE_MATCH, ignoreSearch: true }).catch(() => undefined);
    if (older) return isolate(older);
    throw error;
  }
}

/** The metadata entry a region keeps for a weather file, stored by a GET under the file's URL. */
async function regionFileEntry(url) {
  const names = (await caches.keys()).filter((name) => name.startsWith(OFFLINE_PREFIX));
  for (const name of names) {
    // Matched by URL string: a HEAD request would never match an entry stored for a GET.
    // Not `open`, which would re-create a region cache deleted at this moment
    const entry = await caches.match(url, { ...ANY_CACHE_MATCH, cacheName: name });
    if (entry && entry.headers.get(FILE_SIZE_HEADER)) return entry;
  }
  return undefined;
}

/**
 * The weather reader asks for the file size before it reads any block. A published run file never
 * changes, so a held answer is used at once, without waiting on a network that may never answer.
 */
async function fileSizeAnswer(request) {
  const entry = await regionFileEntry(request.url).catch(() => undefined);
  if (!entry) return fetch(request);
  const headers = new Headers({ 'Content-Length': entry.headers.get(FILE_SIZE_HEADER) });
  const lastModified = entry.headers.get(LAST_MODIFIED_HEADER);
  if (lastModified) headers.set('Last-Modified', lastModified);
  return new Response(null, { status: 200, headers });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method === 'HEAD' && url.hostname === 'openmeteo.s3.amazonaws.com' && url.pathname.endsWith('.om')) {
    event.respondWith(fileSizeAnswer(request));
    return;
  }
  if (request.method !== 'GET') return;
  if (url.origin === self.location.origin) {
    if (request.mode === 'navigate') event.respondWith(networkFirst(request));
    else if (url.pathname.includes('/assets/')) event.respondWith(cacheFirst(request));
    else if (url.pathname.includes('/seamarks/')) event.respondWith(markFile(request));
    else event.respondWith(networkFirst(request));
    return;
  }
  if (url.hostname !== 'tiles.openfreemap.org') return;
  if (/^\/planet\/[^/]+\/\d+\/\d+\/\d+\.pbf$/.test(url.pathname) || url.pathname.startsWith('/natural_earth/')) {
    event.respondWith(tileFromAnyCache(request));
  } else if (url.pathname === '/planet' || /\/(styles|fonts|sprites)\//.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
