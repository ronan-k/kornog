import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { DEFAULT_UNITS } from '../../src/data/units';
import { createForecastTab } from '../../src/panels/meteogram';
import { fillObservedLine } from '../../src/panels/observed-line';

/** Counts who still listens. */
function hub() {
  const on = new Set<object>();
  return { on, subscribe: () => { const key = {}; on.add(key); return () => void on.delete(key); } };
}

describe('a place that is closed', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('leaves no timer and no listener behind', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
    const settings = hub();
    const store = hub();
    const connectivity = hub();
    const ctx = {
      settings: { get: () => ({ units: DEFAULT_UNITS }), subscribe: settings.subscribe, reducedMotion: () => true },
      store: { get: () => ({ time: null, palette: 'default' }), on: store.subscribe },
      connectivity: { subscribe: connectivity.subscribe },
      client: { get: () => new Promise(() => {}) },
      loading: { begin: () => {}, end: () => {}, fail: () => {} }
    } as unknown as AppContext;
    // The memory of past visits is one for the whole app, made with the first place
    createForecastTab(ctx, { lat: 47, lon: -3 }).destroy();
    await vi.advanceTimersByTimeAsync(11_000);
    const before = vi.getTimerCount();
    let listeners = 0;
    for (const target of [document, window]) {
      vi.spyOn(target, 'addEventListener').mockImplementation(() => void listeners++);
      vi.spyOn(target, 'removeEventListener').mockImplementation(() => void listeners--);
    }
    const tab = createForecastTab(ctx, { lat: 48.4, lon: -4.5 });
    expect(settings.on.size + connectivity.on.size).toBeGreaterThan(0);
    tab.destroy();
    // A request already sent has ten seconds to end
    await vi.advanceTimersByTimeAsync(11_000);
    vi.restoreAllMocks();
    expect({ timers: vi.getTimerCount() - before, listeners, settings: settings.on.size, store: store.on.size, connectivity: connectivity.on.size }).toEqual({ timers: 0, listeners: 0, settings: 0, store: 0, connectivity: 0 });
  });

  it('draws nothing in the line of observed wind when the answer comes after', async () => {
    const el = document.createElement('p');
    let answer!: (v: null) => void;
    const ctx = { settings: { get: vi.fn(() => ({ units: DEFAULT_UNITS })), subscribe: () => () => {} } } as unknown as AppContext;
    const stop = fillObservedLine(el, ctx, { lat: 48.4, lon: -4.5 }, { near: () => new Promise((r) => (answer = r as typeof answer)), visible: () => true });
    stop();
    answer({ name: 'Portzic', km: 4, high: false, speed: 8, gust: null, ageS: 60 } as never);
    await vi.advanceTimersByTimeAsync(1);
    expect(el.textContent).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });
});
