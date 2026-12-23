// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const SOURCE = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
const BASE = 'https://example.test/kornog/';

type Handler = (event: any) => void;

const norm = (x: string | Request) => new URL(typeof x === 'string' ? x : x.url, BASE).href;

class FakeCache {
  store = new Map<string, Response>();
  async match(req: string | Request, options?: CacheQueryOptions) {
    // As in browsers, a non-GET request matches nothing
    if (typeof req !== 'string' && req.method !== 'GET') return undefined;
    if (options?.ignoreSearch) {
      const bare = (u: string) => u.split('?')[0];
      return [...this.store].find(([u]) => bare(u) === bare(norm(req)))?.[1].clone();
    }
    const held = this.store.get(norm(req));
    // Stored by the page's own fetch, asked for by a <script crossorigin>: the Origin header differs
    if (held?.headers.get('Vary') === 'Origin' && !options?.ignoreVary) return undefined;
    return held?.clone();
  }
  async put(req: string | Request, res: Response) {
    this.store.set(norm(req), res);
  }
  async add(url: string) {
    this.store.set(norm(url), new Response('precached ' + url));
  }
  async addAll(urls: string[]) {
    for (const u of urls) await this.add(u);
  }
  async keys() {
    return [...this.store.keys()].map((url) => ({ url }));
  }
  async delete(req: string | Request) {
    return this.store.delete(norm(req));
  }
}

class FakeCaches {
  all = new Map<string, FakeCache>();
  async open(name: string) {
    if (!this.all.has(name)) this.all.set(name, new FakeCache());
    return this.all.get(name)!;
  }
  async keys() {
    return [...this.all.keys()];
  }
  async match(req: string | Request, options?: MultiCacheQueryOptions) {
    // Naming a cache never creates it
    if (options?.cacheName !== undefined) return this.all.get(options.cacheName)?.match(req, options);
    for (const cache of this.all.values()) {
      const hit = await cache.match(req, options);
      if (hit) return hit;
    }
    return undefined;
  }
  /** Every stored URL, to check that nothing was written. */
  entries() {
    return [...this.all.values()].flatMap((c) => [...c.store.keys()]);
  }
  async delete(name: string) {
    return this.all.delete(name);
  }
}

function load(fetchImpl: (req: Request, init?: RequestInit) => Promise<Response>) {
  const handlers: Record<string, Handler> = {};
  const caches = new FakeCaches();
  const self = {
    location: new URL('sw.js', BASE),
    addEventListener: (type: string, fn: Handler) => (handlers[type] = fn),
    skipWaiting: vi.fn(async () => undefined),
    clients: { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => []) }
  };
  const fetchMock = vi.fn(fetchImpl);
  new Function('self', 'caches', 'fetch', SOURCE)(self, caches, fetchMock);
  /** What the worker still does once it has answered. */
  let behind: Promise<unknown> | undefined;
  const dispatch = async (url: string, init: { method?: string; mode?: string; headers?: Record<string, string> } = {}) => {
    const request = new Request(url, { method: init.method ?? 'GET', headers: init.headers });
    if (init.mode) Object.defineProperty(request, 'mode', { value: init.mode });
    let promise: Promise<Response> | undefined;
    handlers.fetch({ request, waitUntil: (p: Promise<unknown>) => (behind = p), respondWith: (p: Promise<Response>) => (promise = p) });
    return promise ? { handled: true as const, response: await promise } : { handled: false as const, response: undefined };
  };
  const lifecycle = async (type: 'install' | 'activate') => {
    let promise: Promise<unknown> = Promise.resolve();
    handlers[type]({ waitUntil: (p: Promise<unknown>) => (promise = p) });
    await promise;
  };
  return { caches, self, fetchMock, dispatch, lifecycle, settled: () => behind };
}

const ok = (body = 'net', headers: Record<string, string> = {}) => new Response(body, { status: 200, headers });

describe('service worker: isolation headers', () => {
  it('adds COOP and COEP to a same-origin response', async () => {
    const sw = load(async () => ok('hello'));
    const { response } = await sw.dispatch(BASE + 'index.html', { mode: 'navigate' });
    expect(response!.headers.get('Cross-Origin-Embedder-Policy')).toBe('credentialless');
    expect(response!.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(await response!.text()).toBe('hello');
  });

  it('passes an opaque or status 0 response through untouched', async () => {
    const opaque = { status: 0, type: 'opaque', headers: new Headers() } as unknown as Response;
    const sw = load(async () => ({ ...opaque, ok: false, clone: () => opaque }) as unknown as Response);
    const { response } = await sw.dispatch(BASE + 'assets/x-1.js');
    expect((response as any).type).toBe('opaque');
    expect(response!.headers.get('Cross-Origin-Embedder-Policy')).toBeNull();
  });

  it('ignores non-GET requests', async () => {
    const sw = load(async () => ok());
    const r = await sw.dispatch(BASE + 'index.html', { method: 'POST' });
    expect(r.handled).toBe(false);
  });
});

describe('service worker: network-first', () => {
  it('falls back to the cached copy when offline', async () => {
    const sw = load(async () => {
      throw new TypeError('offline');
    });
    const cache = await sw.caches.open('kornog-shell-v2');
    await cache.put(BASE + 'index.html', new Response('cached page'));
    const { response } = await sw.dispatch(BASE + 'index.html', { mode: 'navigate' });
    expect(await response!.text()).toBe('cached page');
    expect(response!.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
  });

  it('rejects when offline and nothing is cached', async () => {
    const sw = load(async () => {
      throw new TypeError('offline');
    });
    await sw.caches.open('kornog-shell-v2');
    await expect(sw.dispatch(BASE + 'other.html', { mode: 'navigate' })).rejects.toThrow('offline');
  });

  it('falls back to the cache once the 1.5 s timeout aborts a slow network', async () => {
    vi.useFakeTimers();
    try {
      const sw = load(
        (_req, init) =>
          new Promise<Response>((_res, rej) => {
            init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
          })
      );
      const cache = await sw.caches.open('kornog-shell-v2');
      await cache.put(BASE + 'index.html', new Response('cached page'));
      const pending = sw.dispatch(BASE + 'index.html', { mode: 'navigate' });
      await vi.advanceTimersByTimeAsync(1400);
      let settled = false;
      void pending.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      const { response } = await pending;
      expect(await response!.text()).toBe('cached page');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stores the page of the network, with its files, in the shell cache', async () => {
    vi.useFakeTimers();
    try {
      const page = '<script src="./assets/app-1.js"></script>';
      const sw = load(async (req) => ok(norm(req) === BASE + 'index.html' ? page : 'code'));
      await sw.dispatch(BASE + 'index.html', { mode: 'navigate' });
      await vi.advanceTimersByTimeAsync(10_000);
      await sw.settled();
      const cache = await sw.caches.open('kornog-shell-v2');
      expect(await (await cache.match(BASE + 'index.html'))!.text()).toBe(page);
      expect(await (await cache.match(BASE + 'assets/app-1.js'))!.text()).toBe('code');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stores another file of the site as it comes', async () => {
    const sw = load(async () => ok('fresh'));
    await sw.dispatch(BASE + 'boats/list.json');
    const cache = await sw.caches.open('kornog-shell-v2');
    expect(await (await cache.match(BASE + 'boats/list.json'))!.text()).toBe('fresh');
  });
});

describe('service worker: routing', () => {
  it('serves /assets/ cache-first without touching the network on a hit', async () => {
    const sw = load(async () => ok('net'));
    const cache = await sw.caches.open('kornog-shell-v2');
    await cache.put(BASE + 'assets/app-abc.js', new Response('cached js'));
    const { response } = await sw.dispatch(BASE + 'assets/app-abc.js');
    expect(await response!.text()).toBe('cached js');
    expect(sw.fetchMock).not.toHaveBeenCalled();
  });

  it('fetches and caches an /assets/ miss', async () => {
    const sw = load(async () => ok('net js'));
    const { response } = await sw.dispatch(BASE + 'assets/app-new.js');
    expect(await response!.text()).toBe('net js');
    const cache = await sw.caches.open('kornog-shell-v2');
    expect(await (await cache.match(BASE + 'assets/app-new.js'))!.text()).toBe('net js');
  });

  it('serves the basemap style stale-while-revalidate', async () => {
    const sw = load(async () => ok('new style'));
    const url = 'https://tiles.openfreemap.org/styles/liberty';
    const cache = await sw.caches.open('kornog-basemap-v1');
    await cache.put(url, new Response('old style'));
    const { response } = await sw.dispatch(url);
    expect(await response!.text()).toBe('old style');
    await vi.waitFor(async () => expect(await (await cache.match(url))!.text()).toBe('new style'));
  });

  it('handles glyphs and sprites on the basemap host the same way', async () => {
    const sw = load(async () => ok('x'));
    expect((await sw.dispatch('https://tiles.openfreemap.org/fonts/a/0-255.pbf')).handled).toBe(true);
    expect((await sw.dispatch('https://tiles.openfreemap.org/sprites/ofm/sprite.json')).handled).toBe(true);
  });

  it('leaves other cross-origin hosts and other openfreemap paths alone', async () => {
    const sw = load(async () => ok('x'));
    expect((await sw.dispatch('https://tiles.openfreemap.org/other/0.pbf')).handled).toBe(false);
    expect((await sw.dispatch('https://api.open-meteo.com/v1/forecast')).handled).toBe(false);
    expect((await sw.dispatch('https://other.test/styles/liberty')).handled).toBe(false);
    expect(sw.fetchMock).not.toHaveBeenCalled();
  });
});

describe('service worker: activation', () => {
  it('removes only stale shell and basemap caches and keeps the weather block cache', async () => {
    const sw = load(async () => ok());
    for (const name of ['kornog-shell-v1', 'kornog-shell-v2', 'kornog-basemap-v0', 'kornog-basemap-v1', 'kornog-om-256k', 'other-app']) {
      await sw.caches.open(name);
    }
    await sw.lifecycle('activate');
    expect(await sw.caches.keys()).toEqual(['kornog-shell-v2', 'kornog-basemap-v1', 'kornog-om-256k', 'other-app']);
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });

  it('precaches the shell and takes over on install', async () => {
    const sw = load(async () => ok());
    await sw.lifecycle('install');
    const cache = await sw.caches.open('kornog-shell-v2');
    expect(await cache.match('./index.html')).toBeDefined();
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });
});

describe('service worker: offline fallback (current behaviour)', () => {
  it('answers an offline non-page same-origin request with the cached index.html', async () => {
    const sw = load(async () => {
      throw new TypeError('offline');
    });
    const cache = await sw.caches.open('kornog-shell-v2');
    await cache.put('./index.html', new Response('<html>'));
    const { response } = await sw.dispatch(BASE + 'data.json');
    expect(await response!.text()).toBe('<html>');
  });
});

const offline = async (): Promise<Response> => {
  throw new TypeError('offline');
};

describe('service worker: basemap offline', () => {
  const tile = 'https://tiles.openfreemap.org/planet/20260101_001001_pt/8/125/88.pbf';
  const relief = 'https://tiles.openfreemap.org/natural_earth/ne2sr/3/3/2.png';
  const tileJson = 'https://tiles.openfreemap.org/planet';

  it('returns a tile held by a region without a network call', async () => {
    const sw = load(async () => ok('net'));
    const region = await sw.caches.open('kornog-offline-x');
    await region.put(tile, new Response('held tile'));
    await region.put(relief, new Response('held relief'));
    expect(await (await sw.dispatch(tile)).response!.text()).toBe('held tile');
    expect(await (await sw.dispatch(relief)).response!.text()).toBe('held relief');
    expect(sw.fetchMock).not.toHaveBeenCalled();
  });

  it('fetches a tile held nowhere and writes it to no cache', async () => {
    const sw = load(async () => ok('net tile'));
    await sw.caches.open('kornog-offline-x');
    await sw.caches.open('kornog-basemap-v1');
    expect(await (await sw.dispatch(tile)).response!.text()).toBe('net tile');
    expect(await (await sw.dispatch(relief)).response!.text()).toBe('net tile');
    expect(sw.fetchMock).toHaveBeenCalledTimes(2);
    expect(sw.caches.entries()).toEqual([]);
  });

  it('serves the TileJSON from the basemap cache when the network fails', async () => {
    const sw = load(offline);
    await (await sw.caches.open('kornog-offline-x')).put(tileJson, new Response('region json'));
    await (await sw.caches.open('kornog-basemap-v1')).put(tileJson, new Response('basemap json'));
    expect(await (await sw.dispatch(tileJson)).response!.text()).toBe('basemap json');
  });

  it('serves the TileJSON from a region cache when the basemap cache has no entry', async () => {
    const sw = load(offline);
    await (await sw.caches.open('kornog-offline-x')).put(tileJson, new Response('region json'));
    expect(await (await sw.dispatch(tileJson)).response!.text()).toBe('region json');
  });

  it('serves a region copy at once when the network never answers', async () => {
    const sw = load(() => new Promise<Response>(() => {}));
    await (await sw.caches.open('kornog-offline-x')).put(tileJson, new Response('region json'));
    expect(await (await sw.dispatch(tileJson)).response!.text()).toBe('region json');
  });

  it('rejects when the network fails and no cache holds the asset', async () => {
    const sw = load(offline);
    await expect(sw.dispatch(tileJson)).rejects.toThrow('offline');
  });
});

describe('service worker: a cache lookup that fails', () => {
  const broken = async () => {
    throw new Error('storage');
  };

  it.each([
    ['a tile', 'https://tiles.openfreemap.org/planet/v1/8/125/88.pbf'],
    ['the TileJSON', 'https://tiles.openfreemap.org/planet']
  ])('takes %s from the network', async (_what, url) => {
    const sw = load(async () => ok('net'));
    sw.caches.match = broken;
    expect(await (await sw.dispatch(url)).response!.text()).toBe('net');
  });
});

describe('service worker: weather file size', () => {
  const file = 'https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs025/2026/12/22/0000Z/2026-12-22T0300.om';
  const modified = 'Tue, 22 Dec 2026 06:00:00 GMT';
  const metadata = () => new Response(null, { headers: { 'X-Kornog-File-Size': '123456', 'X-Kornog-Last-Modified': modified } });

  it('returns the network response untouched when no region holds the file', async () => {
    const answer = ok('', { 'Content-Length': '99' });
    const sw = load(async () => answer);
    await sw.caches.open('kornog-offline-x');
    const { response } = await sw.dispatch(file, { method: 'HEAD' });
    expect(response).toBe(answer);
    expect(sw.fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['up', async () => ok('net', { 'Content-Length': '1' })],
    ['down', offline],
    ['never answering', () => new Promise<Response>(() => {})]
  ])('answers from the region without a network call, network %s', async (_state, network) => {
    const sw = load(network);
    await sw.caches.open('kornog-offline-empty');
    await (await sw.caches.open('kornog-offline-x')).put(file, metadata());
    const { response } = await sw.dispatch(file, { method: 'HEAD' });
    expect(response!.status).toBe(200);
    expect(response!.headers.get('Content-Length')).toBe('123456');
    expect(response!.headers.get('Last-Modified')).toBe(modified);
    expect(await response!.text()).toBe('');
    expect(sw.fetchMock).not.toHaveBeenCalled();
  });

  it('ignores an entry held outside the region caches', async () => {
    const sw = load(offline);
    await (await sw.caches.open('kornog-om-256k')).put(file, metadata());
    await expect(sw.dispatch(file, { method: 'HEAD' })).rejects.toThrow('offline');
  });

  it('rejects when the network is down and no region holds the file', async () => {
    const sw = load(offline);
    await expect(sw.dispatch(file, { method: 'HEAD' })).rejects.toThrow('offline');
  });

  it('does not re-create a region cache deleted while it is being looked up', async () => {
    const sw = load(async () => ok('net'));
    sw.caches.keys = async () => ['kornog-offline-gone'];
    await sw.dispatch(file, { method: 'HEAD' });
    expect(sw.caches.all.has('kornog-offline-gone')).toBe(false);
  });

  it('does not handle a range request on a weather file', async () => {
    const sw = load(async () => ok());
    await (await sw.caches.open('kornog-offline-x')).put(file, metadata());
    const r = await sw.dispatch(file, { headers: { Range: 'bytes=0-99' } });
    expect(r.handled).toBe(false);
    expect(sw.fetchMock).not.toHaveBeenCalled();
  });
});

describe('service worker: region caches', () => {
  it('keeps region and weather block caches on activation', async () => {
    const sw = load(async () => ok());
    for (const name of ['kornog-offline-x', 'kornog-om-256k', 'kornog-shell-v1']) await sw.caches.open(name);
    await sw.lifecycle('activate');
    expect(await sw.caches.keys()).toEqual(['kornog-offline-x', 'kornog-om-256k']);
  });
});

describe('service worker: hashed assets', () => {
  it('are found whatever the server says they vary with', async () => {
    const sw = load(async () => {
      throw new TypeError('offline');
    });
    await (await sw.caches.open('kornog-shell-v2')).put(BASE + 'assets/index-1.js', ok('code', { Vary: 'Origin' }));
    expect(await (await sw.dispatch(BASE + 'assets/index-1.js')).response!.text()).toBe('code');
  });
});

describe('service worker: files of sea marks', () => {
  const FILE = BASE + 'seamarks/48_-5.json?d=2026-12-22';
  const down = async (): Promise<Response> => {
    throw new TypeError('offline');
  };

  it('keeps each one read, then answers without the network', async () => {
    let up = true;
    const sw = load(async () => (up ? ok('marks') : down()));
    await sw.dispatch(FILE);
    up = false;
    expect(await (await sw.dispatch(FILE)).response!.text()).toBe('marks');
    expect(sw.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('finds them in a saved region, even dated otherwise', async () => {
    const sw = load(down);
    await (await sw.caches.open('kornog-offline-r1')).put(BASE + 'seamarks/48_-5.json?d=2026-01-01', new Response('older marks'));
    expect(await (await sw.dispatch(FILE)).response!.text()).toBe('older marks');
  });

  it('never answers with the app page in their place', async () => {
    const sw = load(down);
    await (await sw.caches.open('kornog-shell-v2')).put(BASE + 'index.html', new Response('page'));
    await expect(sw.dispatch(FILE)).rejects.toThrow();
  });
});
