import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { NextEvent } from '../../src/ui/next-event';

const NOW = Date.parse('2026-12-23T10:20:00Z');
const plain = (s: string | null) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ');

function setup(get: ReturnType<typeof vi.fn>, fixT: number | null = NOW) {
  const live = { state: { status: 'active', fix: fixT === null ? null : { lat: 47.2, lon: -4.2, t: fixT, accuracy: 5 }, motion: null } };
  const ctx = { client: { get }, settings: { get: () => ({ window: { windMax: 10, gustMax: 13 }, windowChosen: true, units: DEFAULT_UNITS }) } };
  return new NextEvent(ctx as never, live as never, () => null, 'next');
}
const time = Array.from({ length: 48 }, (_, i) => Math.floor(NOW / 3_600_000) * 3600 + (i - 6) * 3600);
const answer = (gust: number) => ({ data: { timezone: 'Europe/Paris', hourly: { time, wind_speed_10m: time.map(() => 5), wind_gusts_10m: time.map(() => gust) } }, fetchedAt: NOW, stale: false });
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

describe('the next-event line', () => {
  it('goes from loading to what the forecast says, and opens its list on a tap', async () => {
    const e = setup(vi.fn(async (url: string) => (url.includes('models') ? Promise.reject(new Error('no')) : answer(15.4))));
    e.update();
    expect(e.el.textContent).toContain('chargement');
    await settle();
    expect(plain(e.el.querySelector('strong')!.textContent)).toContain('Rafales prévues à 30 nd en ce moment');
    const button = e.el.querySelector('button')!;
    const list = e.el.querySelector('ul')!;
    expect(list.hidden).toBe(true);
    button.click();
    expect(list.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(list.textContent).toContain('Coucher du soleil');
  });

  it('says so when the forecast fails, and asks again only five minutes later', async () => {
    const get = vi.fn(async () => Promise.reject(new Error('offline')));
    const e = setup(get);
    e.update();
    await settle();
    expect(e.el.textContent).toContain('prévision indisponible');
    expect(e.el.dataset.tone).toBe('unknown');
    const asked = get.mock.calls.length;
    vi.advanceTimersByTime(60_000);
    e.update();
    expect(get.mock.calls.length).toBe(asked);
    vi.advanceTimersByTime(5 * 60_000);
    e.update();
    expect(get.mock.calls.length).toBe(asked + 1);
  });

  it('asks for nothing without a position', () => {
    const get = vi.fn();
    const e = setup(get, null);
    e.update();
    expect(get).not.toHaveBeenCalled();
    expect(e.el.textContent).toContain('pas encore de position GPS');
  });

  it('does not wait ten seconds to use the first position', () => {
    const get = vi.fn(() => new Promise(() => {}));
    const e = setup(get, null);
    e.update();
    (e as unknown as { live: { state: { fix: unknown } } }).live.state.fix = { lat: 47.2, lon: -4.2, t: NOW, accuracy: 5 };
    e.update();
    expect(get).toHaveBeenCalledTimes(1);
  });
});
