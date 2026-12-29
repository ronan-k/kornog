import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The sailor prepares the trip in Martinique (UTC-4), the route is in Europe
vi.hoisted(() => {
  process.env.TZ = 'America/Martinique';
});

import type { AppContext } from '../../src/app';
import { MemoryCache } from '../../src/data/cache';
import { PointClient } from '../../src/data/point-client';
import { KN_PER_MS } from '../../src/data/units';
import { DEFAULT_STATE } from '../../src/state/store';
import { SettingsStore } from '../../src/state/settings';
import { fetchRouteHourly, startRoute } from '../../src/tools/route';
import { recallZone, routeZone } from '../../src/tools/route-time';
import { Notices } from '../../src/ui/notices';
import { until } from './route-helpers';

vi.mock('../../src/panels/charts', async (load) => ({ ...(await load<typeof import('../../src/panels/charts')>()), loadUPlot: () => Promise.reject(new Error('no canvas')) }));

const H = 3_600_000;
/** 09:20 in Paris, 04:20 in Martinique. */
const NOW = Date.UTC(2026, 11, 22, 8, 20);
const A = { lat: 47.45, lon: -3.0 };
const B = { lat: 47.35, lon: -2.85 };
const day0 = Date.UTC(2026, 11, 21);
let zones = ['Europe/Paris', 'Europe/Paris'];

function answer(url: string) {
  const q = new URL(url).searchParams;
  const n = q.get('latitude')!.split(',').length;
  const time = Array.from({ length: 17 * 24 }, (_, i) => (day0 + i * H) / 1000);
  const value = (v: string) => (/ocean_current/.test(v) ? null : /wave/.test(v) ? 0.5 : /direction/.test(v) ? 45 : /gusts/.test(v) ? 14 / KN_PER_MS : /wind_speed/.test(v) ? 10 / KN_PER_MS : 9);
  const hourly = Object.fromEntries([['time', time], ...q.get('hourly')!.split(',').map((v) => [v, time.map(() => value(v))])]);
  return Array.from({ length: n }, (_, i) => ({ timezone: q.get('timezone') === 'auto' ? zones[i === n - 1 ? 1 : 0] : 'GMT', hourly }));
}

let close = () => {};
function open(route: object | null = null, points: typeof A[] | undefined = route ? undefined : [A, B]) {
  const settings = new SettingsStore({ getItem: () => null, setItem: () => undefined });
  settings.update({ units: { ...settings.get().units, speed: 'kt' } });
  const notices = new Notices();
  const host = document.createElement('div');
  document.body.append(host, notices.el);
  let let_go: () => void = () => {};
  const gate = { hold: false, open: () => let_go() };
  const ctx = {
    settings, notices, map: null, activeTool: null, announce: vi.fn(),
    store: { state: { ...DEFAULT_STATE, route }, get() { return this.state; }, update(p: object) { Object.assign(this.state, p); } },
    loading: { begin: vi.fn(), end: vi.fn() },
    client: { budget: { waitFor: () => 0, usage: () => ({ minute: 0, hour: 0, day: 0 }) }, get: async (url: string) => {
      if (gate.hold) await new Promise<void>((r) => (let_go = () => ((gate.hold = false), r())));
      return { data: answer(url), stale: false, fetchedAt: NOW };
    } }
  } as unknown as AppContext;
  close = startRoute(ctx, host, points);
  const text = (sel: string) => (host.querySelector(sel)?.textContent ?? '').replace(/\s/g, ' ');
  const press = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
  const planned = () => until(() => host.querySelector('.plan:not(.departures)'));
  const input = host.querySelector<HTMLInputElement>('.route__setup input[type="datetime-local"]')!;
  const type = (el: HTMLInputElement, v: string) => {
    el.value = v;
    el.dispatchEvent(new Event('change'));
  };
  return { ctx, host, gate, text, press, planned, input, type, departure: () => (ctx.store.get() as { route: { departure?: string } }).route.departure };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  localStorage.clear();
  zones = ['Europe/Paris', 'Europe/Paris'];
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
});
afterEach(() => {
  close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('a route in Europe planned from Martinique', () => {
  it('is told by its own clock, and says so', async () => {
    const t = open();
    await t.planned();
    expect(t.text('.plan__stats')).toContain('mar. 22 09:20');
    expect(t.text('[data-testid="route-zone"]')).toMatch(/^Heures de la route : heure d’Europe centrale, 5 h de plus/);
    expect(t.text('.plan__stats')).not.toContain('heure locale');
    close();
    expect(routeZone()).toBe('America/Martinique');
  });

  it('an hour typed before the zone is known keeps its figures, read over there', async () => {
    const t = open();
    t.gate.hold = true;
    t.press('Choisir');
    t.type(t.input, '2026-12-23T08:00');
    expect(t.departure()).toBe('2026-12-23T12:00:00.000Z');
    await new Promise((r) => setTimeout(r, 900));
    t.gate.open();
    await t.planned();
    expect(t.input.value).toBe('2026-12-23T08:00');
    expect(t.departure()).toBe('2026-12-23T07:00:00.000Z');
    expect(t.text('.plan__stats')).toContain('mer. 23 08:00');
  });

  it('a shared link keeps its instant; once the place is known its hour is right from the start', async () => {
    const link = { points: [A, B], departure: '2026-12-23T07:00:00.000Z' };
    const t = open(link);
    await t.planned();
    expect(t.departure()).toBe('2026-12-23T07:00:00.000Z');
    expect(t.input.value).toBe('2026-12-23T08:00');
    close();
    document.body.replaceChildren();
    const again = open(link);
    expect(again.input.value).toBe('2026-12-23T08:00');
    expect(recallZone(A)).toBe('Europe/Paris');
  });

  it('« Arriver avant » 18:00 is 18:00 at the place', async () => {
    const t = open();
    t.press('Arriver avant');
    const by = t.host.querySelector<HTMLInputElement>('.arrive input')!;
    expect(by.value).toBe('2026-12-22T18:00');
    await t.planned();
    expect(by.value).toBe('2026-12-22T18:00');
    const [, hh, mm] = /Dernier départ dans vos limites : (\d\d):(\d\d)/.exec(t.text('[data-testid="route-arrive-note"]'))!;
    expect(new Date(t.departure()!).getTime()).toBe(Date.UTC(2026, 11, 22, Number(hh) - 1, Number(mm)));
    expect(Number(hh)).toBeGreaterThan(14);
  });

  it('one zone to another: the hours are those of the start, with the local hour of arrival', async () => {
    zones = ['Europe/Paris', 'Europe/London'];
    const t = open({ points: [A, B], departure: '2026-12-23T07:00:00.000Z' });
    await t.planned();
    const [, eta, local] = /23 (\d\d:\d\d)(\d\d:\d\d) heure locale/.exec(t.text('.plan__stats'))!;
    expect(Number(eta.slice(0, 2)) - Number(local.slice(0, 2))).toBe(1);
    t.press('Fiche de bord, à imprimer');
    const sheet = document.querySelector('dialog .board')!.textContent!.replace(/\s/g, ' ');
    expect(sheet).toContain('heure d’Europe centrale (UTC+1)');
    expect(sheet).toContain(`${local} heure locale`);
    document.querySelector('dialog')!.remove();
    t.press('Prévenir quelqu’un à terre');
    await until(() => document.querySelector('.shore__text'));
    const shore = document.querySelector('.shore__text')!.textContent!;
    expect(shore).toContain('à 08:00');
    expect(shore).toContain(`vers ${eta} (${local} heure locale)`);
    expect(shore).toContain('Heures données en UTC+1');
    const alarm = document.querySelector<HTMLInputElement>('.shore input[type="datetime-local"]')!;
    expect(Number(alarm.value.slice(11, 13))).toBe(Number(eta.slice(0, 2)) + 3);
  });

  it('the departures compared and the best one are in the same clock', async () => {
    const t = open();
    await t.planned();
    t.press('Meilleur départ');
    await until(() => t.host.querySelector('.departures'));
    const first = t.text('.departures');
    expect(first).toMatch(/mar\. 22 10:00/);
    expect(first).not.toMatch(/mar\. 22 05:00/);
    // The sun sets a little after five in the afternoon there, not at noon
    expect(t.text('.plan__light')).toMatch(/Coucher du soleil à 17:/);
  });
});

it('the days asked cover the passage wherever midnight falls', async () => {
  for (const [now, from, to] of [[NOW, NOW, NOW + 30 * H], [Date.UTC(2026, 11, 22, 23, 50), Date.UTC(2026, 11, 23, 2), Date.UTC(2026, 11, 25, 1)], [Date.UTC(2026, 11, 22, 0, 10), Date.UTC(2026, 11, 21, 22), Date.UTC(2026, 11, 22, 23)]]) {
    let url = '';
    const client = new PointClient({ cache: new MemoryCache(), now: () => now, fetcher: async (u) => ((url = u), new Response('{"timezone":"Europe/Paris"}')) });
    expect((await fetchRouteHourly(client, [A], from, to, now)).zones.start).toBe('Europe/Paris');
    const q = new URL(url).searchParams;
    for (let offset = -11; offset <= 14; offset++) {
      const midnight = Math.floor((now + offset * H) / (24 * H)) * 24 * H - offset * H;
      expect(midnight - Number(q.get('past_days') ?? 0) * 24 * H).toBeLessThanOrEqual(from);
      expect(midnight + Number(q.get('forecast_days')) * 24 * H - H).toBeGreaterThanOrEqual(to);
    }
  }
});
