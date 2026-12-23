/*
 * Kornog service worker.
 * 1. Cross-origin isolation: GitHub Pages cannot send COOP/COEP headers, so same-origin responses
 *    get them here (COEP "credentialless" keeps keyless cross-origin data and tiles loading).
 * 2. Offline start: the app shell (page, scripts, styles, fonts) is cached; the page is network-first,
 *    hashed assets cache-first. There is one page, kept under one key, and it is replaced only once
 *    every file of the new version is held: cut at any moment, the version before still starts.
 *    Basemap style, TileJSON, glyphs and sprites are served stale-while-revalidate.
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

/** The key of the page, whatever the address it was opened at. */
const PAGE = './index.html';
/** On a page stored after all its files. A page without it comes from a first visit, or from the worker of before. */
const WHOLE_HEADER = 'X-Kornog-Whole';
/** The page loads its own files first: the map and the wind come before what is kept for later. */
const HOLD_AFTER_MS = 4000;
const FILE_TIMEOUT_MS = 60_000;

const ROOT = new URL('./', self.location).href;
const PAGE_URL = new URL(PAGE, self.location).href;
const isPage = (url) => {
  const bare = url.split(/[?#]/)[0];
  return bare === ROOT || bare === PAGE_URL;
};
const isAsset = (url) => url.startsWith(`${ROOT}assets/`);
/** The files a page names: those it loads at once, and the list the build adds of all the others. */
const filesOf = (html) => [...new Set([...html.matchAll(/\.\/(assets\/[\w.-]+)/g)].map((m) => ROOT + m[1]))];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then(async (c) => {
        await c.addAll(['./manifest.webmanifest', './favicon.svg', './icons/icon-192.png']);
        // An update leaves the page alone: its files are not there yet
        if (!(await heldPage())) await c.add(PAGE);
      })
      .then(() => self.skipWaiting())
  );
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

/** Hashed assets and basemap URLs identify their content, so a Vary header must not hide a stored response. */
const ANY_CACHE_MATCH = { ignoreVary: true };

/** Does the cache hold every file this page names? */
async function isWhole(cache, html) {
  const files = filesOf(html);
  const held = await Promise.all(files.map((f) => cache.match(f, ANY_CACHE_MATCH)));
  return files.length > 0 && held.every(Boolean);
}

/**
 * The page to start with when the network does not answer. The worker of before kept one page for
 * each address and stored it before its files: among those, the latest whose files are all held.
 */
async function heldPage() {
  const cache = await caches.open(SHELL);
  const page = await cache.match(PAGE);
  if (page && page.headers.get(WHOLE_HEADER)) return page;
  const others = (await cache.keys()).map((r) => r.url).filter(isPage).reverse();
  let latest;
  for (const url of others) {
    const candidate = await cache.match(url);
    if (!candidate) continue;
    latest = latest || candidate;
    if (await isWhole(cache, await candidate.clone().text())) return candidate;
  }
  return latest;
}

async function holdFile(cache, url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FILE_TIMEOUT_MS);
  try {
    const file = await fetch(url, { signal: ctl.signal });
    if (!file.ok) throw new Error(`${file.status} ${url}`);
    await cache.put(url, file);
  } finally {
    clearTimeout(timer);
  }
}

/** One version at a time: two at once could each remove what the other has just stored. */
let holding = Promise.resolve();

/**
 * Holds the version of this page: its files first, one after the other, the page last. Whatever
 * stops it (network, room, the browser), the page held before stays with its files, and the next
 * start goes on from there. `mayTidy` says whether the files of other versions can go.
 */
function holdVersion(response, mayTidy) {
  const reading = Promise.all([response.text(), new Promise((done) => setTimeout(done, HOLD_AFTER_MS))]);
  reading.catch(() => {});
  holding = holding
    .then(async () => {
      const [html] = await reading;
      const files = filesOf(html);
      // The sign-in page of a harbour network answers in place of the app: it names none of its files
      if (!files.length) return;
      const cache = await caches.open(SHELL);
      for (const url of files) {
        if (await cache.match(url, ANY_CACHE_MATCH)) continue;
        await holdFile(cache, url);
      }
      if (!(await isWhole(cache, html))) return;
      await cache.put(PAGE, new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', [WHOLE_HEADER]: '1' } }));
      const stored = (await cache.keys()).map((r) => r.url);
      await Promise.all(stored.filter((u) => isPage(u) && u !== PAGE_URL).map((u) => cache.delete(u)));
      if (!(await mayTidy())) return;
      await Promise.all(stored.filter((u) => isAsset(u) && !files.includes(u)).map((u) => cache.delete(u)));
    })
    .catch(() => {});
  return holding;
}

/**
 * A tab opened earlier may run an older version, and still ask for its files: they go only when the
 * page that has just started is alone. Where the browser does not say which page that is, they stay.
 */
async function startsAlone(id) {
  if (!id) return false;
  const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return open.every((c) => c.id === id || !c.url.startsWith(ROOT));
}

/** With a cached copy at hand, a network that has not answered after this long loses the race. */
const NETWORK_FIRST_TIMEOUT_MS = 1500;

/** `keep` stores an answer of the network; `init` is for its request. */
async function networkFirst(request, fallback, keep, init) {
  const cachedNow = await fallback();
  const ctl = cachedNow ? new AbortController() : undefined;
  const timer = ctl ? setTimeout(() => ctl.abort(), NETWORK_FIRST_TIMEOUT_MS) : undefined;
  try {
    const response = await fetch(request, ctl || init ? { ...init, ...(ctl && { signal: ctl.signal }) } : undefined);
    if (response.ok) keep(response.clone());
    return isolate(response);
  } catch {
    const cached = cachedNow || (await fallback());
    if (cached) return isolate(cached);
    throw new Error('offline');
  } finally {
    clearTimeout(timer);
  }
}

function pageAnswer(event) {
  let done;
  // The worker must live on after the answer, until the version is held
  event.waitUntil(new Promise((resolve) => (done = resolve)));
  const starting = event.request.mode === 'navigate' ? event.resultingClientId : undefined;
  let held;
  // `no-cache`: a page from the browser's own cache could name files that are no longer published
  return networkFirst(event.request, heldPage, (response) => (held = holdVersion(response, () => startsAlone(starting))), { cache: 'no-cache' }).finally(() => done(held));
}

async function otherFile(request) {
  const cache = await caches.open(SHELL);
  return networkFirst(request, async () => (await cache.match(request)) || heldPage(), (response) => cache.put(request, response));
}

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
    if (isPage(request.url)) event.respondWith(pageAnswer(event));
    else if (url.pathname.includes('/assets/')) event.respondWith(cacheFirst(request));
    else if (url.pathname.includes('/seamarks/')) event.respondWith(markFile(request));
    else event.respondWith(otherFile(request));
    return;
  }
  if (url.hostname !== 'tiles.openfreemap.org') return;
  if (/^\/planet\/[^/]+\/\d+\/\d+\/\d+\.pbf$/.test(url.pathname) || url.pathname.startsWith('/natural_earth/')) {
    event.respondWith(tileFromAnyCache(request));
  } else if (url.pathname === '/planet' || /\/(styles|fonts|sprites)\//.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
