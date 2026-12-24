import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryCache } from '../../src/data/cache';
import { Budget, buildUrl, CEILINGS, estimateCost, NetworkError, PointClient, RateLimitedError, UpstreamError } from '../../src/data/point-client';

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

describe('cost estimate', () => {
  it('matches the weights Open-Meteo reports', () => {
    expect(estimateCost({ variables: 5, days: 16 })).toBeCloseTo(16 / 14, 6);
    expect(estimateCost({ variables: 20, days: 16 })).toBeCloseTo(2.2857, 3);
    expect(estimateCost({ variables: 5, models: 6, days: 16 })).toBeCloseTo(3.4286, 3);
    expect(estimateCost({ variables: 1, members: 51, days: 15 })).toBeCloseTo(5.4643, 3);
    expect(estimateCost({ locations: 100, variables: 3, days: 2 })).toBe(100);
  });
});

describe('budget ledger', () => {
  it('a 100-location request consumes 100 units and a request over the remaining hour budget waits', () => {
    let now = 1_000_000;
    const b = new Budget(new MemStorage(), () => now);
    b.record(100);
    expect(b.usage().hour).toBe(100);
    b.record(CEILINGS.hour - 100);
    now += 1000;
    const wait = b.waitFor(10);
    expect(wait).toBeGreaterThan(3000);
    expect(wait).toBeLessThanOrEqual(3600);
  });
  it('persists across instances', () => {
    const s = new MemStorage();
    new Budget(s).record(42);
    expect(new Budget(s).usage().day).toBe(42);
  });
});

function client(responses: (() => Response)[], storage = new MemStorage()) {
  let calls = 0;
  const c = new PointClient({
    cache: new MemoryCache(),
    storage,
    fetcher: async () => responses[Math.min(calls++, responses.length - 1)](),
    sleep: async () => {}
  });
  return { c, calls: () => calls };
}

describe('PointClient', () => {
  it('rejects a 429 with RateLimited(retry-after) and blocks queued calls', async () => {
    const { c, calls } = client([() => new Response('{}', { status: 429, headers: { 'retry-after': '30' } })]);
    const err = await c.get('https://x/a', { cost: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).retryAfterSeconds).toBe(30);
    expect(c.budget.waitFor(1)).toBeGreaterThanOrEqual(29);
    expect(calls()).toBe(1);
  });

  it('shares identical requests in flight and serves the cache afterwards', async () => {
    const { c, calls } = client([() => new Response(JSON.stringify({ v: 1 }), { headers: { 'x-ratelimit-cost': '1' } })]);
    const [a, b] = await Promise.all([c.get<{ v: number }>('https://x/b', { cost: 1 }), c.get<{ v: number }>('https://x/b', { cost: 1 })]);
    expect(a.data.v).toBe(1);
    expect(b.data.v).toBe(1);
    expect(calls()).toBe(1);
    await c.get('https://x/b', { cost: 1 });
    expect(calls()).toBe(1);
  });

  it('records the cost measured by the server', async () => {
    const { c } = client([() => new Response('{}', { headers: { 'x-ratelimit-cost': '5.46' } })]);
    await c.get('https://x/c', { cost: 2 });
    expect(c.budget.usage().hour).toBeCloseTo(5.46, 2);
  });

  it('surfaces upstream errors with their reason', async () => {
    const { c } = client([() => new Response(JSON.stringify({ error: true, reason: 'Paramètre invalide' }), { status: 400 })]);
    await expect(c.get('https://x/d', { cost: 1 })).rejects.toThrow('Paramètre invalide');
  });
});

describe('PointClient and the end of a refusal', () => {
  const NOW = Date.UTC(2026, 11, 23, 18, 40);
  const refusing = (reason: string, storage = new MemStorage()) =>
    new PointClient({ cache: new MemoryCache(), storage, now: () => NOW, sleep: async () => {}, fetcher: async () => new Response(JSON.stringify({ error: true, reason }), { status: 429 }) });
  const until = async (c: PointClient) => ((await c.get('https://x/a', { cost: 1 }).catch((e) => e)) as RateLimitedError).until;

  it('is told from the quota that is spent: the day and the hour of the service are in UTC', async () => {
    expect(await until(refusing('Daily API request limit exceeded. Please try again tomorrow.'))).toBe(Date.UTC(2026, 11, 24));
    expect(await until(refusing('Hourly API request limit exceeded. Please try again in the next hour.'))).toBe(Date.UTC(2026, 11, 23, 19));
    expect(await until(refusing('Minutely API request limit exceeded. Please try again in one minute.'))).toBeUndefined();
  });

  it('is still known for the requests held back afterwards, after a reload too, and does not lengthen the wait', async () => {
    const storage = new MemStorage();
    const c = refusing('Daily API request limit exceeded. Please try again tomorrow.', storage);
    await until(c);
    const err = (await c.get('https://x/b', { cost: 1 }).catch((e) => e)) as RateLimitedError;
    expect(err.until).toBe(Date.UTC(2026, 11, 24));
    expect(err.retryAfterSeconds).toBe(60);
    expect(await until(refusing('', storage))).toBe(Date.UTC(2026, 11, 24));
  });

  it('a quiet request does not raise the notice', async () => {
    const c = refusing('Daily API request limit exceeded.');
    const told = vi.fn();
    c.onRateLimited(told);
    await c.get('https://x/a', { cost: 1, quiet: true }).catch(() => undefined);
    await c.get('https://x/b', { cost: 1, quiet: true }).catch(() => undefined);
    expect(told).not.toHaveBeenCalled();
  });
});

describe('PointClient storage', () => {
  it('a second client sharing the storage sees the ledger and the 429 block of the first', async () => {
    const storage = new MemStorage();
    const first = client([() => new Response('{}', { status: 429, headers: { 'retry-after': '30' } })], storage);
    await first.c.get('https://x/s', { cost: 3 }).catch(() => undefined);
    const second = new PointClient({ cache: new MemoryCache(), storage, fetcher: async () => new Response('{}'), sleep: async () => {} });
    expect(second.budget.usage().hour).toBeCloseTo(3, 5);
    expect(second.budget.waitFor(1)).toBeGreaterThanOrEqual(29);
  });
});

describe('PointClient resilience', () => {
  afterEach(() => vi.useRealTimers());

  /** A client whose cache already holds `data` for `url`, saved long enough ago to be past its TTL. */
  async function staleClient(fetcher: (url: string, init?: RequestInit) => Promise<Response>, url: string, extra: { sleep?: (ms: number) => Promise<void> } = {}) {
    const cache = new MemoryCache(() => 0);
    await cache.set(url, { v: 'old' });
    let calls = 0;
    const c = new PointClient({
      cache,
      storage: new MemStorage(),
      now: () => 10_000_000,
      fetcher: (u, i) => (calls++, fetcher(u, i)),
      sleep: extra.sleep ?? (async () => {})
    });
    return { c, calls: () => calls };
  }
  const ttl = { cost: 1, ttlMs: 1000 };

  it('refuses locally over the ceiling without calling the network', async () => {
    const { c, calls } = client([() => new Response('{}')]);
    const err = await c.get('https://x/q', { cost: CEILINGS.day + 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).local).toBe(true);
    expect(calls()).toBe(0);
  });

  it('says at once that the service refuses, instead of waiting in silence for up to a minute', async () => {
    const waits: number[] = [];
    const told: RateLimitedError[] = [];
    let status = 429;
    const c = new PointClient({ cache: new MemoryCache(), storage: new MemStorage(), fetcher: async () => new Response('{}', { status }), sleep: async (ms) => void waits.push(ms) });
    c.onRateLimited((e) => told.push(e));
    await c.get('https://x/first', { cost: 1 }).catch(() => undefined);
    status = 200;
    const err = (await c.get('https://x/second', { cost: 1 }).catch((e) => e)) as RateLimitedError;
    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err.local).toBe(false);
    expect(err.retryAfterSeconds).toBeGreaterThan(50);
    expect(waits).toEqual([]);
    expect(told).toHaveLength(2);
  });

  it('serves the stale entry when the local quota refuses', async () => {
    const { c, calls } = await staleClient(async () => new Response('{}'), 'https://x/q2');
    const r = await c.get<{ v: string }>('https://x/q2', { cost: CEILINGS.day + 1, ttlMs: 1000 });
    expect(r).toMatchObject({ data: { v: 'old' }, stale: true });
    expect(calls()).toBe(0);
  });

  it('serves the stale entry on a network error, else throws NetworkError', async () => {
    const boom = async () => {
      throw new TypeError('Failed to fetch');
    };
    const { c } = await staleClient(boom, 'https://x/n');
    expect(await c.get('https://x/n', ttl)).toMatchObject({ data: { v: 'old' }, stale: true });
    const fresh = new PointClient({ cache: new MemoryCache(), storage: new MemStorage(), fetcher: boom, sleep: async () => {} });
    await expect(fresh.get('https://x/n', ttl)).rejects.toBeInstanceOf(NetworkError);
  });

  it('serves the stale entry on a 5xx, else throws UpstreamError', async () => {
    const down = async () => new Response('oops', { status: 503 });
    const { c } = await staleClient(down, 'https://x/5');
    expect(await c.get('https://x/5', ttl)).toMatchObject({ data: { v: 'old' }, stale: true });
    const fresh = new PointClient({ cache: new MemoryCache(), storage: new MemStorage(), fetcher: down, sleep: async () => {} });
    await expect(fresh.get('https://x/5', ttl)).rejects.toBeInstanceOf(UpstreamError);
  });

  it('serves the stale entry when a 5xx body is not JSON', async () => {
    const { c } = await staleClient(async () => new Response('<html>', { status: 502 }), 'https://x/5b');
    expect(await c.get('https://x/5b', ttl)).toMatchObject({ stale: true });
  });

  it('refetches once the TTL has expired and keeps the fresh entry within it', async () => {
    let now = 0;
    let n = 0;
    const c = new PointClient({
      cache: new MemoryCache(() => now),
      storage: new MemStorage(),
      now: () => now,
      fetcher: async () => new Response(JSON.stringify({ n: ++n })),
      sleep: async () => {}
    });
    expect((await c.get<{ n: number }>('https://x/t', { cost: 1, ttlMs: 1000 })).data.n).toBe(1);
    now = 999;
    expect((await c.get<{ n: number }>('https://x/t', { cost: 1, ttlMs: 1000 })).data.n).toBe(1);
    now = 1001;
    expect((await c.get<{ n: number }>('https://x/t', { cost: 1, ttlMs: 1000 })).data.n).toBe(2);
  });

  it('a request joined by others is asked again for them, once, when the one who started it gives up', async () => {
    const asked: { signal: AbortSignal; answer: (r: Response) => void }[] = [];
    const c = new PointClient({
      cache: new MemoryCache(),
      storage: new MemStorage(),
      fetcher: (_u, init) => new Promise((answer, reject) => {
        const signal = init!.signal!;
        asked.push({ signal, answer });
        signal.addEventListener('abort', () => reject(signal.reason));
      })
    });
    const [first, third] = [new AbortController(), new AbortController()];
    const url = 'https://x/joined';
    const one = c.get(url, { cost: 1, signal: first.signal }).catch((e) => e.name);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const two = c.get(url, { cost: 1 });
    const three = c.get(url, { cost: 1, signal: third.signal }).catch((e) => e.name);
    const four = c.get(url, { cost: 1 });
    await new Promise((r) => setTimeout(r));
    third.abort();
    first.abort();
    expect(await one).toBe('AbortError');
    expect(await three).toBe('AbortError');
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    asked[1].answer(Response.json({ v: 1 }));
    expect((await two).data).toEqual({ v: 1 });
    expect((await four).data).toEqual({ v: 1 });
    expect(asked).toHaveLength(2);
  });

  it('lets a caller abort surface as AbortError, even with a stale entry', async () => {
    const ctl = new AbortController();
    const { c } = await staleClient(async () => {
      ctl.abort();
      throw new DOMException('Aborted', 'AbortError');
    }, 'https://x/a');
    await expect(c.get('https://x/a', { ...ttl, signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  const hang = (_u: string, init?: RequestInit) =>
    new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));

  it('treats a stalled request as a network error after 15 s', async () => {
    vi.useFakeTimers();
    const c = new PointClient({ cache: new MemoryCache(), storage: new MemStorage(), fetcher: hang, sleep: async () => {} });
    const p = c.get('https://x/h', { cost: 1 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await p).toBeInstanceOf(NetworkError);
  });

  it('waits longer for a service known to be slow', async () => {
    vi.useFakeTimers();
    const c = new PointClient({ cache: new MemoryCache(), storage: new MemStorage(), fetcher: hang, sleep: async () => {} });
    let end: unknown = null;
    void c.get('https://x/slow', { cost: 1, timeoutMs: 90_000 }).catch((e) => (end = e));
    await vi.advanceTimersByTimeAsync(80_000);
    expect(end).toBeNull();
    await vi.advanceTimersByTimeAsync(10_001);
    expect(end).toBeInstanceOf(NetworkError);
  });

  it('serves the stale entry when the request times out', async () => {
    vi.useFakeTimers();
    const { c } = await staleClient(hang, 'https://x/h2');
    const p = c.get('https://x/h2', ttl);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await p).toMatchObject({ data: { v: 'old' }, stale: true });
  });

  it('serves the stale entry when the body stalls after the headers (timeout during the read)', async () => {
    vi.useFakeTimers();
    const stalledBody = (_u: string, init?: RequestInit) =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Timeout', 'TimeoutError'))))
      } as unknown as Response);
    const { c } = await staleClient(stalledBody, 'https://x/b1');
    const p = c.get('https://x/b1', ttl);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await p).toMatchObject({ data: { v: 'old' }, stale: true });
    const fresh = new PointClient({ cache: new MemoryCache(), storage: new MemStorage(), fetcher: stalledBody, sleep: async () => {} });
    const q = fresh.get('https://x/b1', { cost: 1 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await q).toBeInstanceOf(NetworkError);
  });

  it('serves the stale entry when a 200 body is not valid JSON, else throws UpstreamError', async () => {
    const bad = async () => new Response('<html>truncated', { status: 200 });
    const { c } = await staleClient(bad, 'https://x/b2');
    expect(await c.get('https://x/b2', ttl)).toMatchObject({ data: { v: 'old' }, stale: true });
    const fresh = new PointClient({ cache: new MemoryCache(), storage: new MemStorage(), fetcher: bad, sleep: async () => {} });
    await expect(fresh.get('https://x/b2', { cost: 1 })).rejects.toBeInstanceOf(UpstreamError);
  });

  it('lets a caller abort during the body read surface as AbortError, even with a stale entry', async () => {
    const ctl = new AbortController();
    const { c } = await staleClient(async () => {
      return { ok: true, status: 200, headers: new Headers(), json: async () => { ctl.abort(); throw new DOMException('Aborted', 'AbortError'); } } as unknown as Response;
    }, 'https://x/b3');
    await expect(c.get('https://x/b3', { ...ttl, signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('keeps waiting for budget after a sleep that was not enough, then records', async () => {
    let now = 1_000_000;
    const storage = new MemStorage();
    const c = new PointClient({
      cache: new MemoryCache(),
      storage,
      now: () => now,
      fetcher: async () => new Response('{}'),
      sleep: async () => {
        sleeps++;
        now += sleeps === 1 ? 1000 : 61_000;
      }
    });
    let sleeps = 0;
    c.budget.record(CEILINGS.minute - 1);
    await c.get('https://x/w', { cost: 5 });
    expect(sleeps).toBe(2);
    expect(c.budget.usage().minute).toBeLessThanOrEqual(CEILINGS.minute);
  });
});

describe('buildUrl', () => {
  it('joins arrays with commas and skips empty values', () => {
    expect(buildUrl('https://a/b', { hourly: ['a', 'b'], x: undefined, n: 2 })).toBe('https://a/b?hourly=a,b&n=2');
  });
});

describe('estimateCost billing floor', () => {
  it('bills short requests as 14 days and counts variables in tens separately', () => {
    // 30 variables over 7 days: 3 × 1, not 3 × 0.5
    expect(estimateCost({ variables: 30, days: 7 })).toBe(3);
    expect(estimateCost({ variables: 5, days: 7 })).toBe(1);
    expect(estimateCost({ variables: 10, days: 16 })).toBeCloseTo(16 / 14, 6);
    expect(estimateCost({ locations: 4, variables: 20, days: 3 })).toBe(8);
  });
});

describe('PointClient offline', () => {
  it('marks even a fresh cached answer as an offline copy while there is no network', async () => {
    let offline = false;
    const cache = new MemoryCache();
    await cache.set('https://x/offline', { v: 1 });
    const c = new PointClient({ cache, fetcher: async () => new Response('{}'), offline: () => offline });
    expect((await c.get('https://x/offline', { cost: 1 })).stale).toBe(false);
    offline = true;
    const held = await c.get('https://x/offline', { cost: 1 });
    expect(held.stale).toBe(true);
    expect(held.fetchedAt).toBeGreaterThan(0);
  });
});
