// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createObserved } from '../../src/panels/observed';
import type { AppContext } from '../../src/app';
import type { Reading, Station } from '../../src/data/observations';
import { DEFAULT_UNITS } from '../../src/data/units';

const NOW = Date.parse('2026-12-23T09:00:00Z') / 1000;
const PLACE = { lat: 47.55, lon: -3.12 };
const station = (over: Partial<Station> = {}): Station => ({ id: 'pioupiou-1', name: 'Locmaria', provider: 'openwindmap', lat: 47.58, lon: -3.12, alt: 8, peak: false, tz: 'Europe/Paris', time: NOW - 360, direction: 225, speed: 16 * 0.514444, gust: 22 * 0.514444, ...over });
const HISTORY: Reading[] = [0, 1, 2, 3].map((i) => ({ time: NOW - 3600 * 3 + i * 3000, speed: 5 + i, gust: 8 + i, direction: 225 }));

const ctx = (offline = false) =>
  ({
    settings: { get: () => ({ units: DEFAULT_UNITS }), subscribe: () => () => {} },
    store: { get: () => ({ palette: 'default' }) },
    connectivity: { state: offline ? 'offline' : 'online', browserOffline: offline, subscribe: () => () => {} }
  }) as unknown as AppContext;

const made: { destroy: () => void }[] = [];
afterEach(() => made.splice(0).forEach((m) => m.destroy()));

function block(stations: Station[] | Error, opts: { offline?: boolean; forecast?: number | null } = {}) {
  const client = {
    around: vi.fn(async () => {
      if (stations instanceof Error) throw stations;
      return stations;
    }),
    history: vi.fn(async () => HISTORY)
  };
  const forecast = vi.fn(async () => (opts.forecast === null ? null : { time: [NOW - 7200, NOW - 3600, NOW, NOW + 3600], speed: [0, 1, 2, 3].map(() => (opts.forecast ?? 12) * 0.514444) }));
  const b = createObserved(ctx(opts.offline), PLACE, { client, forecast, clock: () => NOW * 1000, visible: () => true });
  made.push(b);
  document.body.replaceChildren(b.el);
  return { ...b, client, forecast, text: () => b.el.textContent!.replace(/\s+/g, ' ') };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the « Observé » block', () => {
  it('gives mean, gust, direction, time, distance and the comparison with the forecast of the same hour', async () => {
    const b = block([station()]);
    await settle();
    await settle();
    const t = b.text();
    expect(t).toContain('Observé');
    expect(t).toContain('16 nd');
    expect(t).toContain('rafales 22 nd');
    expect(t).toContain('SO');
    expect(t).toContain('Locmaria');
    expect(t).toContain('3,3 km');
    expect(t).toContain('il y a 6 min');
    expect(t).toContain('09:54');
    expect(t).toContain('Prévu 12 nd, observé 16 nd');
    expect(t).toContain('plus fort que prévu');
    expect(b.el.querySelector('svg.observed__trend')!.getAttribute('aria-label')).toMatch(/3 dernières heures/);
    expect(b.el.querySelector('a[href="https://openwindmap.org"]')).not.toBeNull();
  });

  it('a redraw keeps the keyboard where it was', async () => {
    const b = block([station()]);
    await settle();
    await settle();
    b.el.querySelector('a')!.focus();
    window.dispatchEvent(new Event('online'));
    await settle();
    await settle();
    expect(document.activeElement).toBe(b.el.querySelector('a'));
  });

  it('says a stale measure is stale and a high station is high', async () => {
    const b = block([station({ time: NOW - 2400, alt: 420 })]);
    await settle();
    await settle();
    expect(b.text()).toContain('Mesure ancienne');
    expect(b.text()).toContain('420 m');
    expect(b.text()).toContain('En hauteur');
  });

  it('lists up to three stations', async () => {
    const b = block([1, 2, 3, 4].map((i) => station({ id: `s${i}`, name: `Station ${i}`, lat: 47.55 + i / 50 })));
    await settle();
    await settle();
    expect(b.text()).toContain('Station 3');
    expect(b.text()).not.toContain('Station 4');
  });

  it('says there is nothing near, without a zero', async () => {
    const b = block([]);
    await settle();
    expect(b.text()).toContain('Aucune station à moins de 40 km');
    expect(b.text()).not.toMatch(/\d+ nd/);
  });

  it('offers to try again when the source fails', async () => {
    const b = block(new Error('down'));
    await settle();
    expect(b.text()).toContain('indisponibles');
    b.el.querySelector<HTMLButtonElement>('button')!.click();
    await settle();
    expect(b.client.around).toHaveBeenCalledTimes(2);
  });

  it('without a network asks nothing and says so', async () => {
    const b = block([station()], { offline: true });
    await settle();
    expect(b.text()).toContain('Pas d’observation sans réseau');
    expect(b.client.around).not.toHaveBeenCalled();
  });

  it('keeps the observation when the forecast is missing', async () => {
    const b = block([station()], { forecast: null });
    await settle();
    await settle();
    expect(b.text()).toContain('16 nd');
    expect(b.text()).not.toContain('Prévu');
  });
});
