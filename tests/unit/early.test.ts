// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EarlyWeather, hedged, HEDGE_MS, OM_BLOCK_BYTES, readTail, type EarlyStart } from '../../src/data/early';

const BASE = 'https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs025';
const NOW = Date.parse('2026-12-23T09:12:00Z');

const run = (reference: string, hours: number, step = 3) => ({
  reference_time: reference,
  valid_times: Array.from({ length: hours / step + 1 }, (_, i) => new Date(Date.parse(reference) + i * step * 3_600_000).toISOString()),
  variables: ['wind_u_component_10m', 'wind_v_component_10m'],
  completed: true
});

/** A server of files made of their own positions (byte = position modulo 251). */
function server(sizes: Record<string, number>, json: Record<string, unknown>) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (json[url]) return new Response(JSON.stringify(json[url]));
    const size = sizes[url];
    if (size === undefined) return new Response(null, { status: 404 });
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-length': String(size) } });
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec((init?.headers as Record<string, string>).Range)!.map(Number);
    return new Response(Uint8Array.from({ length: to - from + 1 }, (_, i) => (from + i) % 251), { status: 206 });
  });
}

beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('hedged', () => {
  it('asks once when the answer comes in time', async () => {
    const ask = vi.fn(async () => 'a');
    await expect(hedged(ask)).resolves.toBe('a');
    await vi.advanceTimersByTimeAsync(HEDGE_MS * 2);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks again when nothing comes, takes the first answer and gives up the other', async () => {
    const signals: AbortSignal[] = [];
    const ask = vi.fn((s: AbortSignal) => {
      signals.push(s);
      return signals.length === 1 ? new Promise<string>(() => undefined) : Promise.resolve('second');
    });
    const answer = hedged(ask);
    await vi.advanceTimersByTimeAsync(HEDGE_MS);
    await expect(answer).resolves.toBe('second');
    expect(signals.map((s) => s.aborted)).toEqual([true, false]);
  });

  it('fails at once with a refusal, and when the caller gives up', async () => {
    await expect(hedged(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    const ctl = new AbortController();
    const waiting = hedged(() => new Promise(() => undefined), ctl.signal);
    ctl.abort(new Error('left'));
    await expect(waiting).rejects.toThrow('left');
  });
});

describe('readTail', () => {
  it('is exactly the last block of the block cache', async () => {
    const size = 1_000_003;
    const tail = await readTail(server({ f: size }, {}), 'f', size);
    expect(tail.bytes.length).toBe(OM_BLOCK_BYTES);
    expect([...tail.bytes].every((b, i) => b === (size - OM_BLOCK_BYTES + i) % 251)).toBe(true);
  });

  it('is the whole of a short file', async () => {
    expect((await readTail(server({ f: 1000 }, {}), 'f', 1000)).bytes.length).toBe(1000);
  });
});

describe('EarlyWeather', () => {
  const file = `${BASE}/2026/12/23/0000Z/2026-12-23T0900.om`;
  const latest = `${BASE}/latest.json`;

  it('reads the end of the file valid now, and answers the run index once', async () => {
    const fetch = server({ [file]: 500_000 }, { [latest]: run('2026-12-23T00:00:00Z', 360) });
    const early = new EarlyWeather({ fetch });
    expect(await early.begin('ecmwf_ifs025', null)).toEqual({ domain: 'ecmwf_ifs025', url: file });
    expect((await early.tail(file))?.size).toBe(500_000);
    const asked = () => fetch.mock.calls.filter(([u]) => u === latest).length;
    expect(((await (await early.fetcher(latest)).json()) as { reference_time: string }).reference_time).toBe('2026-12-23T00:00:00Z');
    expect(asked()).toBe(1);
    // A later question (is there a newer run?) must reach the server
    await early.fetcher(latest);
    expect(asked()).toBe(2);
  });

  it('takes over what the page started, without asking again', async () => {
    const fetch = server({ [file]: 500_000 }, {});
    const start: EarlyStart = { runs: { [latest]: Promise.resolve(new Response(JSON.stringify(run('2026-12-23T00:00:00Z', 360)))) }, sizes: { [file]: Promise.resolve(500_000) } };
    const early = new EarlyWeather({ fetch, start });
    await early.begin('ecmwf_ifs025', null);
    await early.tail(file);
    expect(fetch.mock.calls.every(([u, i]) => u === file && i?.method !== 'HEAD')).toBe(true);
  });

  it('asks for the previous long run at the same time, for the timeline', async () => {
    const meta = `${BASE}/2026/12/23/0000Z/meta.json`;
    const fetch = server({}, { [latest]: run('2026-12-23T06:00:00Z', 144), [meta]: run('2026-12-23T00:00:00Z', 360) });
    const early = new EarlyWeather({ fetch });
    await early.begin('ecmwf_ifs025', null);
    expect((await early.fetcher(meta)).ok).toBe(true);
    expect(fetch.mock.calls.filter(([u]) => u === meta)).toHaveLength(1);
  });

  it('leaves alone a file already on the device, and an hour past the end of the run', async () => {
    const fetch = server({ [file]: 500_000 }, { [latest]: run('2026-12-23T00:00:00Z', 48) });
    const held = new EarlyWeather({ fetch, held: async () => true });
    await held.begin('ecmwf_ifs025', null);
    expect(held.tail(file)).toBeUndefined();
    expect(await new EarlyWeather({ fetch }).begin('ecmwf_ifs025', '2026-12-30T00:00:00Z')).toBeNull();
    expect(fetch.mock.calls.every(([u]) => u === latest)).toBe(true);
  });

  it('a head start that failed is asked again, and never throws', async () => {
    const fetch = server({}, { [latest]: run('2026-12-23T00:00:00Z', 360) });
    const start: EarlyStart = { runs: { [latest]: Promise.reject(new TypeError('offline')) }, sizes: {} };
    const early = new EarlyWeather({ fetch, start });
    expect(await early.begin('ecmwf_ifs025', null)).toBeNull();
    expect((await early.fetcher(latest)).ok).toBe(true);
  });
});

describe('inline script of the page', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync(resolve(__dirname, '../../index.html'), 'utf8'))![1];
  const start = (search: string, onLine = true) => {
    const page: { __kornogEarly?: EarlyStart } = {};
    const fetch = vi.fn(async () => new Response(null, { headers: { 'content-length': '7' } }));
    new Function('window', 'location', 'navigator', 'fetch', script)(page, { search }, { onLine }, fetch);
    return { early: page.__kornogEarly, fetch };
  };

  it('asks for the runs and for the files the map would show', async () => {
    const { early } = start('');
    expect(Object.keys(early!.runs)).toEqual([`${BASE}/latest.json`]);
    expect(Object.keys(early!.sizes)).toEqual([`${BASE}/2026/12/23/0000Z/2026-12-23T0900.om`, `${BASE}/2026/12/22/1800Z/2026-12-23T0900.om`]);
    expect(await Object.values(early!.sizes)[0]).toBe(7);
  });

  it.each([
    ['2026-12-23T10:30Z', '0900'],
    ['2026-12-23T10:31Z', '1200'],
    ['2026-12-23T11:00Z', '1200']
  ])('chooses the step of %s as the map does', (t, hour) => {
    expect(Object.keys(start(`?t=${t}`).early!.sizes)[0]).toContain(`2026-12-23T${hour}.om`);
  });

  it('asks for nothing offline or when another model is shown', () => {
    for (const { fetch } of [start('', false), start('?couche=waves&modele=mf_wave'), start('?couche=waves'), start('?modele=arome')]) expect(fetch).not.toHaveBeenCalled();
    expect(start('?couche=wind&modele=ecmwf_ifs').fetch).toHaveBeenCalled();
  });
});
