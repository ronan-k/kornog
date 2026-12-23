// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { defaultOmProtocolSettings, getProtocolInstance, type Domain } from '@openmeteo/weather-map-layer';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OM_BLOCK_BYTES } from '../../src/data/early';
import { boundsOfView, FirstViews, onFullGrid, rangesInView, SmallBlocks, viewParts } from '../../src/layers/first-view';

const domain = (value: string) => (defaultOmProtocolSettings.domainOptions as Domain[]).find((d) => d.value === value)!;
/** A phone over France, as the app opens. */
const FRANCE = boundsOfView({ lat: 46.5, lon: 2.5, zoom: 4.6, bearing: 0 }, 390, 844);

describe('what is in view', () => {
  it('is worked out before the map exists', () => {
    expect(FRANCE.map((n) => Math.round(n))).toEqual([-3, 37, 8, 54]);
  });

  it('is cut in two at the antimeridian, and one whole turn at most', () => {
    expect(viewParts([170, -10, 190, 10], 0)).toEqual([[170, -10, 180, 10], [-180, -10, -170, 10]]);
    expect(viewParts([530, -10, 540, 10], 0)).toEqual([[170, -10, 180, 10]]);
    expect(viewParts([-300, -80, 300, 80], 0)).toEqual([[-180, -80, 180, 80]]);
  });

  it('is a small part of a world grid, and none of a view of the world', () => {
    const ranges = rangesInView(domain('ecmwf_ifs025'), FRANCE)!;
    expect(ranges).toHaveLength(1);
    const [y, x] = ranges[0];
    expect((y.end - y.start) * (x.end - x.start)).toBeLessThan(0.01 * 1440 * 721);
    expect(rangesInView(domain('ecmwf_ifs025'), [-180, -80, 180, 80])).toBeNull();
    expect(rangesInView(domain('ecmwf_ifs025'), [170, -10, 190, 10])).toHaveLength(2);
  });

  it('is nothing where a regional model does not reach', () => {
    expect(rangesInView(domain('meteofrance_arome_france0025'), [100, 0, 110, 10])).toBeNull();
  });
});

it('the grid around the view is unknown, never calm', () => {
  const full = onFullGrid([{ ranges: [{ start: 1, end: 3 }, { start: 2, end: 4 }], values: Float32Array.of(1, 2, 3, 4) }], 5, 4);
  expect([...full]).toEqual([NaN, NaN, NaN, NaN, NaN, NaN, NaN, 1, 2, NaN, NaN, NaN, 3, 4, NaN, NaN, NaN, NaN, NaN, NaN]);
});

describe('SmallBlocks', () => {
  const KB = 1024;
  const SIZE = 1000 * KB + 7;
  function make(fail = false) {
    const asked: string[] = [];
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const range = (init!.headers as Record<string, string>).Range;
      asked.push(range);
      if (fail) throw new TypeError('network');
      const [from, to] = range.slice(6).split('-').map(Number);
      return new Response(Uint8Array.from({ length: to - from + 1 }, (_, i) => (from + i) % 251));
    });
    const blocks = new SmallBlocks(fetch);
    blocks.setTail('f', { size: SIZE, bytes: Uint8Array.from({ length: 256 * KB }, (_, i) => (SIZE - 256 * KB + i) % 251) });
    return { blocks, asked };
  }
  const start = (block: number) => SIZE - (block + 1) * 8 * KB;

  it('reads the index from the tail, without a request', async () => {
    const { blocks, asked } = make();
    expect((await blocks.get('f/block/31'))[0]).toBe(start(31) % 251);
    expect(asked).toEqual([]);
    expect(await blocks.size('f/block/0')).toBe(SIZE);
  });

  it('joins the close blocks asked for together, and gives each its own bytes', async () => {
    const { blocks, asked } = make();
    const got = await Promise.all([40, 42, 80, 41].map((b) => blocks.get(`f/block/${b}`)));
    expect(asked).toEqual([`bytes=${start(42)}-${start(39) - 1}`, `bytes=${start(80)}-${start(79) - 1}`]);
    expect(got.map((b) => b[0])).toEqual([40, 42, 80, 41].map((b) => start(b) % 251));
    await blocks.get('f/block/41');
    expect(asked).toHaveLength(2);
  });

  it('asks again for what failed', async () => {
    const { blocks, asked } = make(true);
    await expect(blocks.get('f/block/40')).rejects.toThrow('network');
    await expect(blocks.get('f/block/40')).rejects.toThrow('network');
    expect(asked).toHaveLength(2);
  });
});

describe('FirstViews with the real reader', () => {
  // A published file (ECMWF ensemble, CC BY 4.0) emptied of everything but its index and Brittany
  const bytes = new Uint8Array(gunzipSync(readFileSync(resolve(__dirname, '../fixtures/om/precipitation-probability.view.om.gz'))));
  const FILE = 'https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs025_ensemble/2026/12/22/1800Z/2026-12-22T2100.om';
  const URL_ = `om://${FILE}?variable=precipitation_probability`;
  const BRITTANY: [number, number, number, number] = [-6, 46.5, -2, 49.5];
  const wasm = readFileSync(resolve(__dirname, '../../node_modules/@openmeteo/weather-map-layer/dist/om_file_format.web.wasm'));
  const held = new Map<string, number>();
  const blocks = {
    keyKind: 'string' as const,
    blockSize: () => OM_BLOCK_BYTES,
    size: async (key: string) => held.get(key),
    get: async (key: string, read: () => Promise<Uint8Array>, size?: number) => {
      const data = await read();
      held.set(key, size!);
      return data;
    },
    prefetch: async () => undefined,
    clear: () => undefined
  };
  const requests: string[] = [];
  const serve = async (url: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${url.split('/').pop()}`);
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-length': String(bytes.length) } });
    const [from, to] = (init!.headers as Record<string, string>).Range.slice(6).split('-').map(Number);
    return new Response(bytes.slice(from, to + 1), { status: 206 });
  };
  const settings = { ...defaultOmProtocolSettings, fileReaderConfig: { ...defaultOmProtocolSettings.fileReaderConfig, cache: blocks } };
  let views: FirstViews;

  beforeAll(() => {
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => (String(url).includes('.wasm') ? new Response(wasm, { headers: { 'content-type': 'application/wasm' } }) : serve(String(url), init)));
    views = new FirstViews({ settings: settings as never, blocks: blocks as never, fetch: serve });
  });
  afterAll(() => vi.unstubAllGlobals());

  it('gives the values of the view on the full grid, asking for the size of the file once', async () => {
    const view = await views.open(URL_, BRITTANY);
    expect(view).toMatch(/^om:\/\/.*T2100\.view\d+\.om\?variable=precipitation_probability$/);
    const reader = getProtocolInstance(settings as never).omFileReader;
    const { values } = await reader.readVariable(view!.slice(5).split('?')[0], 'precipitation_probability');
    expect(values).toHaveLength(721 * 1440);
    expect([...values!.subarray(552 * 1440 + 700, 552 * 1440 + 708)]).toEqual([98, 98, 96, 92, 88, 61, 27, 2]);
    expect(values![100 * 1440 + 100]).toBeNaN();
    // The library knows the size it would otherwise ask for on its own
    expect(requests.filter((r) => r.startsWith('HEAD'))).toHaveLength(1);
  });

  it('gives the same view while the map stays inside, another when it leaves', async () => {
    const first = await views.open(URL_, BRITTANY);
    expect(await views.open(URL_, [-5.8, 46.6, -1.8, 49.6])).toBe(first);
    expect(await views.open(URL_, [10, 40, 14, 43])).not.toBe(first);
  });

  it('still shows the view first when the preparation of a file was cut short, from the index it left', async () => {
    const other = FILE.replace('T2100', 'T2200');
    const cut = new AbortController();
    const ahead = views.ahead(other, 'precipitation_probability', cut.signal);
    held.set(`${other}/block/0`, bytes.length);
    cut.abort();
    await ahead.catch(() => undefined);
    requests.length = 0;
    const view = await views.open(URL_.replace('T2100', 'T2200'), BRITTANY);
    expect(view).not.toBeNull();
    const { values } = await getProtocolInstance(settings as never).omFileReader.readVariable(view!.slice(5).split('?')[0], 'precipitation_probability');
    expect(values![552 * 1440 + 700]).toBe(98);
    expect(requests.filter((r) => r.startsWith('HEAD'))).toEqual([]);
  });

  it('steps aside once the whole field is on the device', async () => {
    await views.warm(URL_);
    expect(held.has(`${FILE}/block/0`)).toBe(true);
    expect(await views.open(URL_, BRITTANY)).toBeNull();
  });
});
