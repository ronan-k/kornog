import type { BrowserContext, Page, Route } from '@playwright/test';
import { PbfWriter } from 'pbf';

// A basemap service of our own: water on the west of 4.7° W, land on the east, as vector tiles.

const COAST_LON = -4.7;
const EXTENT = 4096;

function waterTile(z: number, x: number): Buffer {
  const coast = Math.max(-64, Math.min(EXTENT + 64, Math.round((((COAST_LON + 180) / 360) * 2 ** z - x) * EXTENT)));
  const zz = (n: number) => (n << 1) ^ (n >> 31);
  const wet = coast > -64;
  const edge = wet ? coast : EXTENT + 64;
  const pbf = new PbfWriter();
  pbf.writeMessage(3, (_: null, l) => {
    l.writeVarintField(15, 2);
    // A tile of land has something in it too: an empty one is no answer
    l.writeStringField(1, wet ? 'water' : 'landcover');
    l.writeVarintField(5, EXTENT);
    l.writeMessage(2, (__: null, w) => {
      w.writePackedVarint(2, [0, 0]);
      w.writeVarintField(3, 3);
      w.writePackedVarint(4, [9, zz(-64), zz(-64), 26, zz(edge + 64), zz(0), zz(0), zz(EXTENT + 128), zz(-edge - 64), zz(0), 15]);
    }, null);
    l.writeStringField(3, 'class');
    l.writeMessage(4, (__: null, w) => w.writeStringField(1, 'ocean'), null);
  }, null);
  return Buffer.from(pbf.finish());
}

const style = (name: string) => ({
  version: 8,
  name,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#eee' } },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-color': '#acd' } },
    { id: 'boundary_real', type: 'line', source: 'openmaptiles', 'source-layer': 'boundary' }
  ]
});

export interface BasemapMock {
  /** What is asked of the service, by kind. */
  asked: { style: number; tiles: string[] };
  /** Seconds before the style answers; Infinity: never. */
  styleDelay: number;
  /** Whether tiles and their address answer. */
  tiles: boolean;
}

export async function mockBasemap(on: Page | BrowserContext, given: Partial<BasemapMock> = {}): Promise<BasemapMock> {
  const mock: BasemapMock = { asked: { style: 0, tiles: [] }, styleDelay: 0, tiles: true, ...given };
  const json = (route: Route, body: unknown) => route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) }).catch(() => {});
  await on.route('https://tiles.openfreemap.org/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/styles/')) {
      mock.asked.style++;
      if (mock.styleDelay === Infinity) return;
      await new Promise((r) => setTimeout(r, mock.styleDelay * 1000));
      return json(route, style(path));
    }
    if (!mock.tiles) return;
    if (path === '/planet') return json(route, { tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/planet/mock/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14, attribution: 'mock' });
    const t = /^\/planet\/mock\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(path);
    if (t) {
      mock.asked.tiles.push(`${t[1]}/${t[2]}/${t[3]}`);
      return route.fulfill({ contentType: 'application/x-protobuf', headers: { 'access-control-allow-origin': '*' }, body: waterTile(Number(t[1]), Number(t[2])) }).catch(() => {});
    }
    if (path.endsWith('.json')) return json(route, {});
    return route.fulfill({ status: 200, contentType: 'application/x-protobuf', headers: { 'access-control-allow-origin': '*' }, body: '' }).catch(() => {});
  });
  return mock;
}

/** 12 kn from the west everywhere, from yesterday on; what the forecast was asked, in order. */
export async function mockForecast(on: Page | BrowserContext): Promise<string[]> {
  const asked: string[] = [];
  const H = 3600;
  await on.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    asked.push(route.request().url());
    const url = new URL(route.request().url());
    const now = Math.floor(Date.now() / 1000 / H) * H;
    const time = Array.from({ length: 16 * 24 }, (_, i) => now - 24 * H + i * H);
    const value = (n: string) => (/current/.test(n) ? 0 : /direction/.test(n) ? 270 : /gusts/.test(n) ? 8 : /wind_speed/.test(n) ? 6.2 : /pressure/.test(n) ? 1015 : /height/.test(n) ? 0.8 : /period/.test(n) ? 8 : 5);
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const models = (url.searchParams.get('models') ?? '').split(',').filter(Boolean);
    const keys = models.length > 1 ? vars.flatMap((v) => models.map((m) => `${v}_${m}`)) : vars;
    const lats = (url.searchParams.get('latitude') ?? '0').split(',').map(Number);
    const all = lats.map((latitude) => ({ latitude, longitude: 0, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: Object.fromEntries([['time', time], ...keys.map((k) => [k, time.map(() => value(k))])]) }));
    return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(all.length > 1 ? all : all[0]) });
  });
  return asked;
}
