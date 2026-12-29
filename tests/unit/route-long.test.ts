import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { KN_PER_MS } from '../../src/data/units';
import { DEFAULT_STATE } from '../../src/state/store';
import { SettingsStore } from '../../src/state/settings';
import { startRoute } from '../../src/tools/route';
import { Notices } from '../../src/ui/notices';
import { WaterRouter, type WaterAnswer } from '../../src/tools/routing/water-router';
import { until } from './route-helpers';

/** The passage plan, not the departures that share its look. */
const planOf = (host: HTMLElement) => host.querySelector('.plan:not(.departures)');

// No canvas here: the tool falls back to its table
vi.mock('../../src/panels/charts', async (load) => ({ ...(await load<typeof import('../../src/panels/charts')>()), loadUPlot: () => Promise.reject(new Error('no canvas')) }));

// Long routes in the route tool, without a map, on a fake forecast: 10 kn abeam, gusts 14 kn, waves 0.5 m, and from
// 18:00 UTC each day a faster but gusty evening (18 kn, gusts 31 kn).
const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 8, 20);
const A = { lat: 47.45, lon: -3.0 };
const B = { lat: 47.35, lon: -2.85 };
const day0 = Date.UTC(2026, 11, 22);

let waves: number | null = 0.5;
const asked: string[] = [];
/** No wind at all from this time on. */
let calmFrom = Infinity;
function forecast(url: string) {
  asked.push(url);
  const q = new URL(url).searchParams;
  const n = q.get('latitude')!.split(',').length;
  const vars = q.get('hourly')!.split(',');
  const time = Array.from({ length: 16 * 24 }, (_, i) => (day0 + i * H) / 1000);
  const value = (v: string, i: number) => {
    const evening = i % 24 >= 18;
    if (v === 'wave_height') return waves;
    // No current: it would carry the boat through the calm
    if (/^ocean_current/.test(v)) return null;
    if (/direction/.test(v)) return 45;
    if (/gusts/.test(v)) return (evening ? 31 : 14) / KN_PER_MS;
    if (/wind_speed/.test(v) && day0 + i * H >= calmFrom && day0 + i * H < calmFrom + 12 * H) return 0;
    if (/wind_speed/.test(v)) return (evening ? 18 : 10) / KN_PER_MS;
    return 9;
  };
  const one = { hourly: Object.fromEntries([['time', time], ...vars.map((v) => [v, time.map((_, i) => value(v, i))])]) };
  return Array.from({ length: n }, () => one);
}

function open(points: { lat: number; lon: number; name?: string }[] = [A, B]) {
  const settings = new SettingsStore({ getItem: () => null, setItem: () => undefined });
  settings.update({ units: { ...settings.get().units, speed: 'kt' } });
  const notices = new Notices();
  const host = document.createElement('div');
  const button = document.createElement('button');
  button.dataset.tool = 'route';
  document.body.append(host, notices.el, button);
  const ctx = {
    settings,
    notices,
    map: null,
    activeTool: null,
    announce: vi.fn(),
    store: { state: { ...DEFAULT_STATE }, get() { return this.state; }, update(p: object) { Object.assign(this.state, p); } },
    loading: { begin: vi.fn(), end: vi.fn() },
    client: { budget: { waitFor: () => 0, usage: () => ({ minute: 0, hour: 0, day: 0 }) }, get: async (url: string) => ({ data: forecast(url), stale: false, fetchedAt: NOW }) }
  } as unknown as AppContext;
  let stop = startRoute(ctx, host, points);
  button.addEventListener('click', () => (stop = startRoute(ctx, host)));
  const press = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
  const text = (sel: string) => (host.querySelector(sel)?.textContent ?? '').replace(/\s/g, ' ');
  return { ctx, host, settings, press, text, close: () => stop() };
}
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  localStorage.clear();
  // jsdom blobs cannot be read here, and the export links are not what is tested
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
  asked.length = 0;
  waves = 0.5;
  calmFrom = Infinity;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('a long route', () => {
  const CARNAC = { lat: 47.57, lon: -3.03 };
  const TUNIS = { lat: 36.82, lon: 10.32 };
  /** By Gibraltar, as the search of the oceans answers. */
  const byGibraltar: WaterAnswer = { ok: true, path: [{ ...CARNAC, user: 0 }, { lat: 43.5, lon: -10 }, { lat: 35.95, lon: -5.6 }, { lat: 37.6, lon: 9.8 }, { ...TUNIS, user: 1 }], snaps: [], unknown: false, crossed: [0], straightUnknown: false, marginKm: 0.5, zoneLegs: [], reduced: [], direct: [], cellKm: 0.1, fineZoom: 12, passages: ['gibraltar'] };
  const crossing = (t: ReturnType<typeof open>) => t.host.querySelector('[data-testid="route-ocean"]');
  const cards = (t: ReturnType<typeof open>) => [...t.host.querySelectorAll<HTMLElement>('.route-choice')].map((c) => c.dataset.choice);
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (u: string | URL) => (/openfreemap/.test(String(u)) ? new Response(JSON.stringify({ tiles: ['https://x/{z}/{x}/{y}'], maxzoom: 14 })) : Promise.reject(new TypeError('no network')))));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('short in a straight line but long by water is a crossing: one card, a period of arrival, calms waited out', async () => {
    vi.spyOn(WaterRouter.prototype, 'solve').mockResolvedValue(byGibraltar);
    calmFrom = NOW + 4 * 24 * H;
    const t = open([CARNAC, TUNIS]);
    await until(() => crossing(t));
    expect(cards(t)).toEqual(['short']);
    expect(t.text('.route-choice')).toMatch(/\d+ à \d+ jours/);
    expect(t.text('[data-testid="route-ocean"]')).toContain('Passe par le détroit de Gibraltar');
    expect(t.text('[data-testid="route-ocean"]')).toContain('Sans vent pour avancer');
    t.close();
  });
  it('that a calm stops is told as a crossing instead of « Impossible »', async () => {
    const lisbon = { lat: 38.6, lon: -9.4 };
    vi.spyOn(WaterRouter.prototype, 'solve').mockResolvedValue({ ...byGibraltar, path: [{ ...CARNAC, user: 0 }, { lat: 43.5, lon: -10 }, { ...lisbon, user: 1 }], passages: undefined });
    const fair = open([CARNAC, lisbon]);
    await until(() => planOf(fair.host));
    expect(crossing(fair)).toBeNull();
    fair.close();
    calmFrom = NOW + 2 * 24 * H;
    const t = open([CARNAC, lisbon]);
    await until(() => crossing(t));
    expect(t.host.querySelector('.route__option .state--error')).toBeNull();
    expect(cards(t)).toEqual(['short']);
    t.close();
  });
  it('a short route in a calm still says that the boat stops', async () => {
    calmFrom = NOW + H;
    const t = open();
    await until(() => t.host.querySelector('.route__option .state--error'));
    expect(t.text('.route__option .state--error')).toContain('Vent trop faible');
    t.close();
  });
});
