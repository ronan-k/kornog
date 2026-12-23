// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A published site that changes version, and a phone whose network can be cut at any request. */
const SOURCE = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
const BASE = 'https://example.test/kornog/';
const PAGE = BASE + 'index.html';
const href = (x: string | { url: string }) => new URL(typeof x === 'string' ? x : x.url, BASE).href;
const files = (v: number) => [`main-${v}.js`, `map-${v}.js`, `worker-${v}.js`, `chart-${v}.js`].map((f) => `${BASE}assets/${f}`);
/** The page names what it loads at once, and in its list the files asked for later. */
const html = (v: number) =>
  `<html data-v="${v}"><meta name="kornog-files" content="${files(v).map((f) => f.replace(BASE, './')).join(' ')}"><script src="./assets/main-${v}.js"></script></html>`;

class Cache {
  store = new Map<string, Response>();
  constructor(private world: World) {}
  match = async (r: string | Request) => this.store.get(href(r))?.clone();
  put = async (r: string | Request, res: Response) => {
    if (this.world.full(href(r))) throw new DOMException('full', 'QuotaExceededError');
    this.store.delete(href(r));
    this.store.set(href(r), res);
  };
  add = async (u: string) => {
    const r = await this.world.net(u);
    if (!r.ok) throw new TypeError('bad');
    await this.put(u, r);
  };
  addAll = async (l: string[]) => void (await Promise.all(l.map(this.add)));
  delete = async (r: string | Request) => this.store.delete(href(r));
  keys = async () => [...this.store.keys()].map((url) => ({ url }));
}

class World {
  version = 1;
  /** Requests that still get through. */
  left = Infinity;
  asked: string[] = [];
  full: (url: string) => boolean = () => false;
  answer: (url: string) => Response | undefined = () => undefined;
  clients: { id: string; url: string }[] = [];
  stores = new Map<string, Cache>();
  handlers: Record<string, (e: unknown) => void> = {};
  private waiting: Promise<unknown>[] = [];

  net = async (r: string | Request): Promise<Response> => {
    const url = href(r);
    if (this.left <= 0) throw new TypeError('offline');
    this.left--;
    this.asked.push(url);
    const custom = this.answer(url);
    if (custom) return custom;
    if (!url.includes('/assets/')) return new Response(/\.(svg|png|webmanifest)$/.test(url) ? 'file' : html(this.version));
    return files(this.version).includes(url) ? new Response(`code of ${url}`) : new Response('', { status: 404 });
  };
  open = async (name: string) => {
    if (!this.stores.has(name)) this.stores.set(name, new Cache(this));
    return this.stores.get(name)!;
  };
  /** The worker starts, or starts again: it forgets everything but the caches. */
  boot() {
    const self = {
      location: new URL('sw.js', BASE),
      addEventListener: (t: string, f: (e: unknown) => void) => (this.handlers[t] = f),
      skipWaiting: async () => undefined,
      clients: { claim: async () => undefined, matchAll: async () => this.clients }
    };
    const caches = { open: this.open, keys: async () => [...this.stores.keys()], delete: async (n: string) => this.stores.delete(n), match: async () => undefined };
    new Function('self', 'caches', 'fetch', SOURCE)(self, caches, this.net);
  }
  async install() {
    this.handlers.install({ waitUntil: (p: Promise<unknown>) => this.waiting.push(p) });
    await this.settle();
  }
  async get(url: string, mode = 'cors', ids: { clientId?: string; resultingClientId?: string } = {}): Promise<string> {
    let answer: Promise<Response> | undefined;
    this.handlers.fetch({ request: { url: href(url), method: 'GET', mode }, ...ids, waitUntil: (p: Promise<unknown>) => this.waiting.push(p), respondWith: (p: Promise<Response>) => (answer = p) });
    return (await answer!).text();
  }
  /** Opens the app: its page and what the page loads at once. Rejects when it cannot start. */
  async start(address = './', id = 'tab') {
    this.clients = [...this.clients.filter((c) => c.id !== id), { id, url: href(address) }];
    const page = await this.get(address, 'navigate', { resultingClientId: id });
    const v = Number(/data-v="(\d+)"/.exec(page)![1]);
    for (const f of files(v).slice(0, 2)) if (!(await this.get(f, 'cors', { clientId: id })).startsWith('code of')) throw new Error(`no ${f}`);
    return v;
  }
  /** Time enough for what the worker does behind the page. */
  async settle() {
    const all = Promise.allSettled(this.waiting.splice(0));
    await vi.advanceTimersByTimeAsync(20_000);
    await all;
  }
  held = () => [...(this.stores.get('kornog-shell-v2')?.store.keys() ?? [])];
  assets = () => this.held().filter((u) => u.includes('/assets/')).sort();
}

let w: World;
beforeEach(async () => {
  vi.useFakeTimers();
  w = new World();
  w.boot();
  await w.install();
});
afterEach(() => vi.useRealTimers());

const offlineStart = async (address?: string) => {
  w.left = 0;
  w.boot();
  return w.start(address);
};

describe('an update of the app', () => {
  it('holds every file of the version opened, those asked for later included', async () => {
    await w.start();
    await w.settle();
    expect(w.assets()).toEqual(files(1).sort());
    expect(await offlineStart()).toBe(1);
  });

  it('leaves a phone that starts offline wherever the network is cut', async () => {
    for (let cut = 0; cut <= 12; cut++) {
      w = new World();
      w.boot();
      await w.install();
      await w.start();
      await w.settle();
      w.version = 2;
      w.left = cut;
      await w.start().catch(() => undefined);
      await w.settle();
      const v = await offlineStart();
      expect([1, 2], `cut after ${cut}`).toContain(v);
      for (const f of files(v)) expect(await w.get(f), `cut after ${cut}`).toContain('code of');
      if (cut === 12) expect(v).toBe(2);
    }
  });

  it('goes on where it was cut, and to a version newer still', async () => {
    await w.start();
    await w.settle();
    w.version = 2;
    w.left = 3;
    await w.start();
    await w.settle();
    w.left = Infinity;
    w.version = 3;
    w.boot();
    await w.start();
    await w.settle();
    expect(w.assets()).toEqual(files(3).sort());
    expect(await offlineStart()).toBe(3);
  });

  it('is not taken when the phone has no room for it', async () => {
    await w.start();
    await w.settle();
    w.version = 2;
    w.full = (u) => u.includes('worker-2');
    await w.start();
    await w.settle();
    expect(await offlineStart()).toBe(1);
  });

  it('a new worker does not put its page before the files', async () => {
    await w.start();
    await w.settle();
    w.version = 2;
    w.boot();
    await w.install();
    expect(await offlineStart()).toBe(1);
  });

  it('a page that is not the app (the sign-in page of a harbour network) does not take its place', async () => {
    await w.start();
    await w.settle();
    w.answer = (u) => (u.includes('/assets/') ? undefined : new Response('<html>Welcome to the marina</html>'));
    await w.get('./', 'navigate');
    await w.settle();
    w.answer = () => undefined;
    expect(await offlineStart()).toBe(1);
  });

  it('is held when the page asks for it, without a navigation', async () => {
    await w.start();
    await w.settle();
    w.version = 2;
    await w.get('./index.html', 'cors', { clientId: 'tab' });
    await w.settle();
    expect(await offlineStart()).toBe(2);
  });
});

describe('what the worker keeps of the app', () => {
  it('is one page, whatever the address it was opened at', async () => {
    for (let i = 0; i < 20; i++) await w.start(`./?c=48,-4,${i}`);
    await w.settle();
    expect(w.held().filter((u) => /\/kornog\/(index\.html)?(\?|$)/.test(u))).toEqual([PAGE]);
    expect(await offlineStart('./?c=1,2,3')).toBe(1);
  });

  it('is the files of the current version, once it is whole', async () => {
    await w.start();
    await w.settle();
    w.version = 2;
    await w.start();
    expect(w.assets()).toEqual(expect.arrayContaining(files(1)));
    await w.settle();
    expect(w.assets()).toEqual(files(2).sort());
  });

  it('is also the files of an older version while another tab is open, until the app starts alone', async () => {
    await w.start('./', 'old tab');
    await w.settle();
    w.version = 2;
    await w.start('./', 'new tab');
    await w.settle();
    expect(await w.get(files(1)[3], 'cors', { clientId: 'old tab' })).toContain('code of');
    // Another site of the same host is not a tab of the app
    w.clients = [{ id: 'other', url: 'https://example.test/blog/' }];
    await w.start('./', 'new tab');
    await w.settle();
    expect(w.assets()).toEqual(files(2).sort());
  });

  it('is not cut down on the word of a page that may itself be older', async () => {
    await w.start();
    await w.settle();
    w.version = 2;
    await w.get('./index.html', 'cors', { clientId: 'tab' });
    await w.settle();
    expect(w.assets()).toEqual(expect.arrayContaining(files(1)));
  });
});

describe('a phone that comes from the worker of before', () => {
  /** It wrote the page at each address, before the files. */
  const legacy = async (address: string, v: number, withFiles: boolean) => {
    const c = await w.open('kornog-shell-v2');
    await c.put(address, new Response(html(v)));
    if (withFiles) for (const f of files(v)) await c.put(f, new Response(`code of ${f}`));
  };
  beforeEach(() => {
    w = new World();
    w.boot();
  });

  it('starts offline on the last version it holds whole', async () => {
    await legacy('./index.html', 1, true);
    await legacy('./?c=48,-4,9', 2, true);
    await legacy('./', 3, false);
    w.version = 3;
    await w.install();
    expect(await offlineStart()).toBe(2);
  });

  it('is left with one page and one set of files after a start with network', async () => {
    await legacy('./index.html', 1, true);
    await legacy('./?c=48,-4,9', 2, true);
    w.version = 3;
    await w.install();
    await w.start();
    await w.settle();
    expect(w.assets()).toEqual(files(3).sort());
    expect(w.held().filter((u) => !u.includes('/assets/') && !/\.(svg|png|webmanifest)$/.test(u))).toEqual([PAGE]);
  });
});
