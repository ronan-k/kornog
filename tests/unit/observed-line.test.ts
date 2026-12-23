import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { fillObservedLine } from '../../src/panels/observed-line';
import type { NearStation } from '../../src/data/observations';

const station = (over: Partial<NearStation> = {}): NearStation => ({ id: 'a', name: 'Portzic', provider: 'openwindmap', lat: 48.36, lon: -4.53, alt: 20, peak: false, tz: 'Europe/Paris', time: 1000, direction: 240, speed: 8.23, gust: 10.3, km: 4.2, ageS: 480, stale: false, high: false, ...over });
const ctx = { settings: { get: () => ({ units: { speed: 'kt' } }), subscribe: () => () => {} } } as unknown as AppContext;
const run = async (answer: NearStation | null) => {
  const el = document.createElement('p');
  document.body.append(el);
  const near = vi.fn(async () => answer);
  fillObservedLine(el, ctx, { lat: 48.4, lon: -4.5 }, { near, visible: () => true });
  await vi.advanceTimersByTimeAsync(1);
  return { el, near };
};

describe('one line of observed wind', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('says the wind, the gusts, the distance and the age', async () => {
    const { el } = await run(station());
    expect(el.textContent).toBe('Observé 16 nd, raf. 20 · Portzic, 4,2 km, il y a 8 min');
  });

  it('stays empty without a fresh station close to the place, at sea level', async () => {
    for (const s of [null, station({ km: 22 }), station({ high: true })]) expect((await run(s)).el.textContent).toBe('');
  });

  it('asks again every five minutes, and stops once off the page', async () => {
    const { el, near } = await run(station());
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(near).toHaveBeenCalledTimes(2);
    el.remove();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(near).toHaveBeenCalledTimes(2);
  });

  it('leaves the gusts out when they are unknown', async () => {
    expect((await run(station({ gust: null }))).el.textContent).toMatch(/^Observé 16 nd · Portzic/);
  });
});
