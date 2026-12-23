// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { defaultOmProtocolSettings, type Domain } from '@openmeteo/weather-map-layer';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { OM_BLOCK_BYTES } from '../../src/data/early';
import { cellsAround, PointReader } from '../../src/layers/point-read';

// A published file (ECMWF ensemble, CC BY 4.0) emptied of everything but its index and Brittany
const bytes = new Uint8Array(gunzipSync(readFileSync(resolve(__dirname, '../fixtures/om/precipitation-probability.view.om.gz'))));
const FILE = 'https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs025_ensemble/2026/12/22/1800Z/2026-12-22T2100.om';
const DOMAIN = 'ecmwf_ifs025_ensemble';
const wasm = readFileSync(resolve(__dirname, '../../node_modules/@openmeteo/weather-map-layer/dist/om_file_format.web.wasm'));
let asked: { method: string; bytes: number }[] = [];
const serve = async (_url: string, init?: RequestInit) => {
  if (init?.signal?.aborted) throw init.signal.reason;
  if (init?.method === 'HEAD') {
    asked.push({ method: 'HEAD', bytes: 0 });
    return new Response(null, { headers: { 'content-length': String(bytes.length) } });
  }
  const [from, to] = (init!.headers as Record<string, string>).Range.slice(6).split('-').map(Number);
  asked.push({ method: 'GET', bytes: to - from + 1 });
  return new Response(bytes.slice(from, to + 1), { status: 206 });
};
const never = () => new AbortController().signal;

beforeAll(() => {
  vi.stubGlobal('fetch', async () => new Response(wasm, { headers: { 'content-type': 'application/wasm' } }));
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => (asked = []));

it('reads the value of one place with a few small requests', async () => {
  const [v] = await new PointReader(serve, never()).read(DOMAIN, FILE, ['precipitation_probability'], 48, -4);
  expect(v).toEqual({ value: 88, direction: null });
  expect(asked.filter((a) => a.method === 'HEAD')).toHaveLength(1);
  expect(asked.reduce((n, a) => n + a.bytes, 0)).toBeLessThan(80 * 1024);
});

it('takes the index from the cache of the map when it is there', async () => {
  const tail = bytes.slice(-OM_BLOCK_BYTES);
  const held = { keyKind: 'string' as const, blockSize: () => OM_BLOCK_BYTES, size: async () => bytes.length, get: async () => tail, prefetch: async () => undefined, clear: () => undefined };
  const [v] = await new PointReader(serve, never(), held as never).read(DOMAIN, FILE, ['precipitation_probability'], 48, -4);
  expect(v.value).toBe(88);
  expect(asked.filter((a) => a.method === 'HEAD')).toHaveLength(0);
});

it('knows nothing outside the grid, and asks for nothing', async () => {
  const [v] = await new PointReader(serve, never()).read('meteofrance_arome_france0025', FILE, ['wind_speed_10m'], 0, 100);
  expect(v).toEqual({ value: null, direction: null });
  expect(asked).toEqual([]);
});

it('ends with its signal', async () => {
  const ctl = new AbortController();
  ctl.abort(new Error('closed'));
  await expect(new PointReader(serve, ctl.signal).read(DOMAIN, FILE, ['precipitation_probability'], 48, -4)).rejects.toThrow();
  expect(asked).toEqual([]);
});

it('takes a handful of cells, on world, projected and gaussian grids', () => {
  const domain = (v: string) => (defaultOmProtocolSettings.domainOptions as Domain[]).find((d) => d.value === v)!;
  const count = (v: string) => cellsAround(domain(v), 50.7, -1.3)!.reduce((n, r) => n * (r.end - r.start), 1);
  expect(count('ecmwf_ifs025')).toBeLessThan(40);
  expect(count('ukmo_uk_deterministic_2km')).toBeLessThan(60);
  // Whole circles of latitude: its cells are numbered along them
  expect(count('ecmwf_ifs')).toBeLessThan(40_000);
});
