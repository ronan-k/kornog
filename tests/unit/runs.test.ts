import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeRun, mergeRuns, nearestStepIndex, omFileUrl, parseRunMeta, previousMainRun, runFromDescription, RunResolver, runSeams, stepHours, storedRunsProvider } from '../../src/data/runs';
import type { OfflineRunProvider, StoredRuns } from '../../src/data/runs';

function hours(ref: string, list: number[]) {
  const t0 = Date.parse(ref);
  return list.map((h) => new Date(t0 + h * 3_600_000).toISOString().slice(0, 16) + 'Z');
}
const range = (a: number, b: number, s: number) => Array.from({ length: Math.floor((b - a) / s) + 1 }, (_, i) => a + i * s);

const ifs06 = { completed: true, reference_time: '2026-12-19T06:00:00Z', valid_times: hours('2026-12-19T06:00Z', range(0, 144, 3)), variables: ['temperature_2m'] };
const ifs00 = { completed: true, reference_time: '2026-12-19T00:00:00Z', valid_times: hours('2026-12-19T00:00Z', [...range(0, 144, 3), ...range(150, 360, 6)]), variables: ['temperature_2m'] };

describe('run metadata', () => {
  it('rejects malformed documents instead of throwing later', () => {
    expect(() => parseRunMeta({})).toThrow();
    expect(() => parseRunMeta({ reference_time: 'x', valid_times: ['nope'], variables: [] })).toThrow();
  });

  it('an ECMWF 06Z run covers 3 h steps to +144 h; the 00Z run extends it to 360 h with 6 h steps', () => {
    const latest = parseRunMeta(ifs06);
    expect(latest.validTimes.length).toBe(49);
    const steps = mergeRuns(latest, parseRunMeta(ifs00));
    const last = steps[steps.length - 1];
    expect((last.time.getTime() - Date.parse('2026-12-19T00:00Z')) / 3.6e6).toBe(360);
    // +144 h after 06Z comes from 06Z; the 00Z run's +150 h is the same instant, so the next step is its +156 h
    const i144 = steps.findIndex((s) => s.time.toISOString() === '2026-12-25T06:00:00.000Z');
    expect(steps[i144].run.toISOString()).toBe('2026-12-19T06:00:00.000Z');
    expect(steps[i144 + 1].time.toISOString()).toBe('2026-12-25T12:00:00.000Z');
    expect(steps[i144 + 1].run.toISOString()).toBe('2026-12-19T00:00:00.000Z');
    expect(runSeams(steps)).toEqual([i144 + 1]);
    expect(omFileUrl('ecmwf_ifs025', steps[i144 + 1].run, steps[i144 + 1].time)).toContain('/ecmwf_ifs025/2026/12/19/0000Z/2026-12-25T1200.om');
  });

  it('step length follows the published spacing', () => {
    const steps = mergeRuns(parseRunMeta(ifs00));
    expect(stepHours(steps, 1)).toBe(3);
    expect(stepHours(steps, steps.length - 1)).toBe(6);
    expect(nearestStepIndex(steps, new Date('2026-12-19T04:00Z'))).toBe(1);
  });

  it('only non-main runs look for an extension', () => {
    expect(previousMainRun(new Date('2026-12-19T06:00Z'))?.toISOString()).toBe('2026-12-19T00:00:00.000Z');
    expect(previousMainRun(new Date('2026-12-19T18:00Z'))?.toISOString()).toBe('2026-12-19T12:00:00.000Z');
    expect(previousMainRun(new Date('2026-12-19T12:00Z'))).toBeUndefined();
  });
});

describe('RunResolver', () => {
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('merges the latest run with the previous complete main run', async () => {
    const r = new RunResolver((url) => (url.endsWith('latest.json') ? json(ifs06) : url.includes('/0000Z/meta.json') ? json(ifs00) : json({}, 404)));
    const runs = await r.resolve('ecmwf_ifs025');
    expect(runs?.steps.length).toBe(49 + 35);
    expect(runs?.extension?.reference.toISOString()).toBe('2026-12-19T00:00:00.000Z');
  });

  it('marks a malformed or missing domain unavailable instead of throwing', async () => {
    const r = new RunResolver(() => json({ nope: 1 }));
    expect(await r.resolve('x')).toBeNull();
    expect(r.state('x')?.status).toBe('unavailable');
  });

  it('does not cache a rejected fetch or a 5xx: the next resolve() retries', async () => {
    let mode: 'reject' | '503' | 'ok' = 'reject';
    const r = new RunResolver(() => (mode === 'reject' ? Promise.reject(new TypeError('Failed to fetch')) : mode === '503' ? json({}, 503) : json(ifs00)));
    expect(await r.resolve('d')).toBeNull();
    expect(r.state('d')).toBeUndefined();
    expect(r.transientFailure('d')).toBe('Failed to fetch');
    mode = '503';
    expect(await r.resolve('d')).toBeNull();
    expect(r.state('d')).toBeUndefined();
    expect(r.transientFailure('d')).toBe('HTTP 503');
    mode = 'ok';
    expect(await r.resolve('d')).not.toBeNull();
    expect(r.state('d')?.status).toBe('ready');
  });

  it('caches a 404, a 403 and an invalid document as unavailable', async () => {
    for (const status of [404, 403]) {
      let calls = 0;
      const r = new RunResolver(() => (calls++, json({}, status)));
      expect(await r.resolve('d')).toBeNull();
      expect(await r.resolve('d')).toBeNull();
      expect(calls).toBe(1);
      expect(r.state('d')?.status).toBe('unavailable');
      expect(r.transientFailure('d')).toBeUndefined();
    }
    const bad = new RunResolver(() => Promise.resolve(new Response('<html>', { status: 200 })));
    expect(await bad.resolve('d')).toBeNull();
    expect(bad.state('d')?.status).toBe('unavailable');
  });

  it('shares concurrent resolutions and holds newer runs until accepted', async () => {
    let calls = 0;
    let doc: unknown = ifs00;
    const r = new RunResolver(() => {
      calls++;
      return json(doc);
    });
    await Promise.all([r.resolve('d'), r.resolve('d')]);
    expect(calls).toBe(1);
    doc = { ...ifs00, reference_time: '2026-12-19T12:00:00Z', valid_times: hours('2026-12-19T12:00Z', range(0, 144, 3)) };
    const seen: string[] = [];
    r.onNewRun((d) => seen.push(d));
    await r.poll(['d']);
    expect(seen).toEqual(['d']);
    expect(r.get('d')?.latest.reference.toISOString()).toBe('2026-12-19T00:00:00.000Z');
    r.acceptPending(['d']);
    expect(r.get('d')?.latest.reference.toISOString()).toBe('2026-12-19T12:00:00.000Z');
  });

  describe('stalled network', () => {
    afterEach(() => vi.useRealTimers());
    const hang = (_u: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));

    it('a stalled latest.json fails after 10 s without being cached, so the next resolve() retries', async () => {
      vi.useFakeTimers();
      let stall = true;
      const r = new RunResolver((u, i) => (stall ? hang(u, i) : json(ifs00)));
      const p = r.resolve('d');
      expect(r.state('d')?.status).toBe('loading');
      await vi.advanceTimersByTimeAsync(10_001);
      expect(await p).toBeNull();
      expect(r.state('d')).toBeUndefined();
      expect(r.transientFailure('d')).toBeDefined();
      stall = false;
      expect(await r.resolve('d')).not.toBeNull();
      expect(r.transientFailure('d')).toBeUndefined();
    });

    it('a caller abort still leaves the domain retryable, not unavailable', async () => {
      const ctl = new AbortController();
      const r = new RunResolver(hang);
      const p = r.resolve('d', ctl.signal);
      ctl.abort();
      expect(await p).toBeNull();
      expect(r.state('d')).toBeUndefined();
    });

    it('poll gives up silently on a stalled latest.json', async () => {
      vi.useFakeTimers();
      let stall = false;
      const r = new RunResolver((u, i) => (stall ? hang(u, i) : json(ifs00)));
      await r.resolve('d');
      stall = true;
      const p = r.poll(['d']);
      await vi.advanceTimersByTimeAsync(10_001);
      await expect(p).resolves.toBeUndefined();
      expect(r.hasPending('d')).toBe(false);
    });
  });
});

describe('RunResolver with a saved region', () => {
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const offlineFetch = () => Promise.reject(new TypeError('Failed to fetch'));
  const savedAt = Date.parse('2026-12-19T08:00Z');
  const stored: StoredRuns = { latest: describeRun(parseRunMeta(ifs00)), savedAt };
  const provider = (runs: StoredRuns = stored): OfflineRunProvider => ({ runsFor: (d) => (d === 'd' ? runs : undefined) });
  const iso = (times: Date[]) => times.map((t) => t.toISOString());

  it('converts a run to its stored description and back', () => {
    const meta = parseRunMeta(ifs06);
    expect(runFromDescription(describeRun(meta))).toEqual(meta);
  });

  it('answers a rejected fetch with the stored run, flagged with the download time', async () => {
    const r = new RunResolver(offlineFetch, provider());
    const runs = await r.resolve('d');
    expect(iso(runs?.steps.map((s) => s.time) ?? [])).toEqual(stored.latest.validTimes);
    expect(runs?.offline).toEqual({ savedAt });
    expect([...(runs?.variables ?? [])]).toEqual(['temperature_2m']);
    expect(r.get('d')).toBe(runs);
    expect(r.transientFailure('d')).toBeUndefined();
  });

  it('also answers a 5xx and a timeout with the stored run', async () => {
    expect((await new RunResolver(() => json({}, 503), provider()).resolve('d'))?.offline).toEqual({ savedAt });
    const timeout = () => Promise.reject(new DOMException('Timeout', 'TimeoutError'));
    expect((await new RunResolver(timeout, provider()).resolve('d'))?.offline).toEqual({ savedAt });
  });

  it('keeps the current behaviour for a domain with no stored run or an unreadable one', async () => {
    const unreadable = provider({ latest: { ...stored.latest, validTimes: [] }, savedAt });
    for (const [domain, offline] of [['other', provider()], ['d', unreadable]] as const) {
      const r = new RunResolver(offlineFetch, offline);
      expect(await r.resolve(domain)).toBeNull();
      expect(r.state(domain)).toBeUndefined();
      expect(r.transientFailure(domain)).toBe('Failed to fetch');
    }
  });

  it('keeps a 404 and an invalid document as unavailable', async () => {
    for (const fetcher of [() => json({}, 404), () => json({ nope: 1 })]) {
      const r = new RunResolver(fetcher, provider());
      expect(await r.resolve('d')).toBeNull();
      expect(r.state('d')?.status).toBe('unavailable');
    }
  });

  it('does not answer a caller abort with the stored run', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const r = new RunResolver(offlineFetch, provider());
    expect(await r.resolve('d', ctl.signal)).toBeNull();
    expect(r.state('d')).toBeUndefined();
  });

  it('rebuilds the same merged steps as mergeRuns when an extension run is stored', async () => {
    const latest = parseRunMeta(ifs06);
    const extension = parseRunMeta(ifs00);
    const r = new RunResolver(offlineFetch, provider({ latest: describeRun(latest), extension: describeRun(extension), savedAt }));
    const runs = await r.resolve('d');
    expect(runs?.steps).toEqual(mergeRuns(latest, extension));
    expect(runs?.extension).toEqual(extension);
  });

  it('dropping flagged states makes only those domains go to the network again', async () => {
    let online = false;
    const calls: string[] = [];
    const r = new RunResolver((url) => {
      calls.push(url);
      return online || url.includes('/live/') ? json(ifs00) : offlineFetch();
    }, provider());
    await r.resolve('d');
    await r.resolve('live');
    online = true;
    calls.length = 0;
    expect((await r.resolve('d'))?.offline).toBeDefined();
    expect(r.dropOffline()).toEqual(['d']);
    expect((await r.resolve('d'))?.offline).toBeUndefined();
    await r.resolve('live');
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain('/d/latest.json');
  });

  it('does not keep a flag from a request still failing when the states were dropped', async () => {
    let fail: (e: Error) => void = () => undefined;
    const r = new RunResolver(() => new Promise<Response>((_, reject) => (fail = reject)), provider());
    const p = r.resolve('d');
    r.dropOffline();
    fail(new TypeError('Failed to fetch'));
    expect((await p)?.offline).toEqual({ savedAt });
    expect(r.state('d')).toBeUndefined();
  });

  it('poll on a flagged domain offers a newer run when one appears', async () => {
    let online = false;
    const newer = { ...ifs00, reference_time: '2026-12-19T12:00:00Z', valid_times: hours('2026-12-19T12:00Z', range(0, 144, 3)) };
    const r = new RunResolver(() => (online ? json(newer) : offlineFetch()), provider());
    await r.resolve('d');
    await r.poll(['d']);
    expect(r.hasPending('d')).toBe(false);
    online = true;
    await r.poll(['d']);
    expect(r.hasPending('d')).toBe(true);
    r.acceptPending(['d']);
    expect(r.get('d')?.latest.reference.toISOString()).toBe('2026-12-19T12:00:00.000Z');
    expect(r.get('d')?.offline).toBeUndefined();
  });

  it('takes the source of the domain and the download time from the region index', () => {
    const source = { kind: 'atmosphere' as const, modelId: 'm', domain: 'd', latest: stored.latest, files: [] };
    const p = storedRunsProvider({ regionForDomain: (d) => (d === 'd' ? { savedAt, sources: [{ ...source, domain: 'x' }, source] } : undefined) });
    expect(p.runsFor('d')).toEqual({ latest: stored.latest, extension: undefined, savedAt });
    expect(p.runsFor('other')).toBeUndefined();
  });
});
