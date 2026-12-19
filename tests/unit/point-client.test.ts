import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../../src/data/cache';
import { Budget, buildUrl, CEILINGS, estimateCost, PointClient, RateLimitedError } from '../../src/data/point-client';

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
    expect(estimateCost({ variables: 5, days: 16 })).toBe(1);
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

describe('buildUrl', () => {
  it('joins arrays with commas and skips empty values', () => {
    expect(buildUrl('https://a/b', { hourly: ['a', 'b'], x: undefined, n: 2 })).toBe('https://a/b?hourly=a,b&n=2');
  });
});
