import { describe, expect, it, vi } from 'vitest';
import { RateLimitedError, UpstreamError } from '../../src/data/point-client';
import { DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';
import { DEFAULT_UNITS } from '../../src/data/units';
import { loadSnapshots, saveSnapshot } from '../../src/data/forecast-changes';
import { changeMemory } from '../../src/panels/change-line';
import { createForecastTab, mergeForecast, type ForecastResponse } from '../../src/panels/meteogram';

vi.mock('uplot', () => ({
  default: class {
    constructor(_o: unknown, _d: unknown, host: HTMLElement) {
      host.append(document.createElement('canvas'));
    }
    destroy() {}
    setSize() {}
    setData() {}
    setScale() {}
    static paths = { bars: () => () => null, spline: () => () => null, linear: () => () => null, stepped: () => () => null };
  }
}));
vi.mock('uplot/dist/uPlot.min.css', () => ({}));

const base = { utc_offset_seconds: 0, timezone: 'UTC' };
const HOUR = 3600;
const T0 = Date.parse('2026-06-01T00:00:00Z') / 1000;
const times = (n: number, start = T0) => Array.from({ length: n }, (_, i) => start + i * HOUR);
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(ok: () => boolean, ms = 1500): Promise<void> {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await tick();
}

describe('mergeForecast with different time axes', () => {
  it('puts the rest series on the wind hours by timestamp, null where absent', () => {
    const windTimes = times(48, T0 + 24 * HOUR); // starts one day later
    const restTimes = times(48, T0);
    const wind = { ...base, hourly: { time: windTimes, wind_speed_10m: windTimes.map((_, i) => i) } } as unknown as ForecastResponse;
    const rest = { ...base, hourly: { time: restTimes, temperature_2m: restTimes.map((_, i) => 100 + i) } } as unknown as ForecastResponse;
    const m = mergeForecast(wind, rest)!;
    expect(m.hourly.time).toEqual(windTimes);
    const temp = m.hourly.temperature_2m as (number | null)[];
    expect(temp).toHaveLength(48);
    // wind hour 0 is rest hour 24
    expect(temp[0]).toBe(124);
    expect(temp[23]).toBe(147);
    // wind hours 24..47 are beyond the rest axis
    expect(temp[24]).toBeNull();
    expect(temp[47]).toBeNull();
    expect(m.hourly.wind_speed_10m).toEqual(windTimes.map((_, i) => i));
  });

  it('keeps identical axes untouched', () => {
    const t = times(3);
    const wind = { ...base, hourly: { time: t, wind_speed_10m: [1, 2, 3] } } as unknown as ForecastResponse;
    const rest = { ...base, hourly: { time: t, temperature_2m: [4, 5, 6] } } as unknown as ForecastResponse;
    expect(mergeForecast(wind, rest)!.hourly.temperature_2m).toEqual([4, 5, 6]);
  });
});

function harness(timeIso: string | null, restOutcome: 'pending' | 'ok') {
  const t = times(24);
  const wind = { ...base, hourly: { time: t, wind_speed_10m: t.map((_, i) => 2 + i), wind_direction_10m: t.map(() => 270), wind_gusts_10m: t.map((_, i) => 4 + i) } };
  const rest = { ...base, hourly: { time: t, temperature_2m: t.map(() => 15), precipitation: t.map(() => 0), pressure_msl: t.map(() => 1015) } };
  const get = vi.fn((url: string) => {
    if (url.includes('wind_speed_10m') && !url.includes('temperature_2m')) return Promise.resolve({ data: wind, stale: false, fetchedAt: 0 });
    if (restOutcome === 'pending') return new Promise(() => {});
    return Promise.resolve({ data: rest, stale: false, fetchedAt: 0 });
  });
  const listeners: ((s: unknown, c: Set<string>) => void)[] = [];
  let state = { time: timeIso };
  const ctx = {
    client: { get },
    loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() },
    settings: { get: () => ({ units: { ...DEFAULT_UNITS, speed: 'ms' }, window: DEFAULT_WINDOW_LIMITS }), dark: () => false },
    store: {
      get: () => state,
      on: (_keys: string[], fn: (s: unknown, c: Set<string>) => void) => {
        listeners.push(fn);
        return () => void listeners.splice(listeners.indexOf(fn), 1);
      }
    }
  };
  const setTime = (iso: string | null) => {
    state = { time: iso };
    for (const l of [...listeners]) l(state, new Set(['time']));
  };
  return { ctx, get, setTime, listeners };
}

describe('wind card in the Prévision tab', () => {
  it('lists wind rows in the data table before the temperature has arrived', async () => {
    const { ctx } = harness(null, 'pending');
    const tab = createForecastTab(ctx as never, { lat: 48, lon: -4 });
    await until(() => !!tab.el.querySelector('figure.chart'));
    const toggles = [...tab.el.querySelectorAll<HTMLButtonElement>('.chart__toggle')];
    const card = [...tab.el.querySelectorAll('figure.chart')].find((f) => f.querySelector('.chart__title')?.textContent === 'Vent et rafales')!;
    expect(card).toBeTruthy();
    card.querySelector<HTMLButtonElement>('.chart__toggle')!.click();
    expect(card.querySelectorAll('tbody tr').length).toBeGreaterThan(0);
    expect(toggles.length).toBeGreaterThan(0);
    tab.destroy();
  });

  it('rewrites the "at the displayed hour" sentence when the timeline moves, without a new request', async () => {
    const { ctx, get, setTime } = harness('2026-06-01T03:00:00Z', 'ok');
    const tab = createForecastTab(ctx as never, { lat: 48, lon: -4 });
    const summary = () => tab.el.querySelector('figure.chart[data-lead="wind"] .chart__summary')?.textContent ?? '';
    await until(() => summary().includes('À l’heure affichée'));
    expect(summary()).toContain('À l’heure affichée : 5,0 m/s');
    const calls = get.mock.calls.length;
    setTime('2026-06-01T10:00:00Z');
    await until(() => summary().includes('12 m/s'));
    expect(summary()).toContain('À l’heure affichée : 12 m/s');
    expect(get.mock.calls.length).toBe(calls);
    tab.destroy();
  });
});

describe('sea that did not come', () => {
  const mount = (fail: () => Error) => {
    const { ctx } = harness(null, 'ok');
    const real = (ctx.client.get as ReturnType<typeof vi.fn>).getMockImplementation() as (url: string) => Promise<unknown>;
    let sea = 0;
    (ctx.client.get as ReturnType<typeof vi.fn>).mockImplementation((url: string) => (url.includes('wave_height') ? (sea++, Promise.reject(fail())) : real(url)));
    return { tab: createForecastTab(ctx as never, { lat: 48, lon: -4 }), asked: () => sea };
  };
  const facts = (tab: { el: HTMLElement }) => tab.el.querySelector('.today__facts')?.textContent ?? '';

  it('is told from an inland point: a refused request is not « no sea here », and can be retried', async () => {
    const { tab, asked } = mount(() => new RateLimitedError(60));
    await until(() => facts(tab).includes('Mernon chargée'));
    expect(facts(tab)).toContain('Mernon chargée');
    tab.el.querySelector<HTMLButtonElement>('.forecast-table .is-absent button')!.click();
    await until(() => asked() === 2);
    expect(asked()).toBe(2);
    tab.destroy();
  });

  it('says there is none when the service has no sea for the place', async () => {
    const { tab } = mount(() => new UpstreamError(400, 'No data is available for this location'));
    await until(() => facts(tab).includes('pas de données ici'));
    expect(facts(tab)).toContain('pas de données ici');
    tab.destroy();
  });
});

describe('stale banner of the Prévision tab', () => {
  const t = times(24);
  const wind = { ...base, hourly: { time: t, wind_speed_10m: t.map(() => 5), wind_direction_10m: t.map(() => 270), wind_gusts_10m: t.map(() => 8) } };
  const sea = { ...base, hourly: { time: t, wave_height: t.map(() => 1.2), swell_wave_height: t.map(() => 0.8) } };
  const mount = (seaResult: { stale: boolean; fetchedAt: number }) => {
    const { ctx } = harness(null, 'pending');
    (ctx.client.get as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url.includes('wave_height')) return Promise.resolve({ data: sea, ...seaResult });
      if (url.includes('wind_speed_10m') && !url.includes('temperature_2m')) return Promise.resolve({ data: wind, stale: false, fetchedAt: Date.now() });
      return new Promise(() => {});
    });
    return createForecastTab(ctx as never, { lat: 48, lon: -4 });
  };
  const seaCard = (tab: { el: HTMLElement }) => [...tab.el.querySelectorAll('figure.chart')].some((f) => /mer|houle/i.test(f.querySelector('.chart__title')?.textContent ?? ''));

  it('a cached sea response next to fresh wind shows the offline banner', async () => {
    const tab = mount({ stale: true, fetchedAt: Date.parse('2026-05-30T08:00:00Z') });
    await until(() => seaCard(tab));
    expect(seaCard(tab)).toBe(true);
    expect(tab.el.querySelector('.tab-stale')?.textContent).toContain('Données hors ligne');
    tab.destroy();
  });

  it('a live sea response with fresh wind shows no banner', async () => {
    const tab = mount({ stale: false, fetchedAt: Date.now() });
    await until(() => seaCard(tab));
    expect(seaCard(tab)).toBe(true);
    expect(tab.el.querySelector('.tab-stale')).toBeNull();
    tab.destroy();
  });
});

describe('what changed, in the panel of a kept place', () => {
  const listeners = new Set<() => void>();
  const kept = (is: () => boolean) => ({ kept: { is, subscribe: (f: () => void) => (listeners.add(f), () => void listeners.delete(f)) } });
  const START = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  const t = times(120, START);
  const wind = t.map((_, i) => 6 + (i % 7) / 10);
  const seen = (gust: number) => ({ lat: 48, lon: -4, seenAt: START - 10 * HOUR, hours: t.map((x, i) => ({ t: x, wind: wind[i], gust, dir: 270, wave: null, rain: 0, day: true, model: 'AROME', run: START - 14 * HOUR, waveModel: 'MFWAM', waveRun: null })) });
  const ctx = () => {
    const { ctx } = harness(null, 'ok');
    ctx.client.get = vi.fn(async (url: string) => {
      const ok = (data: unknown) => ({ data, stale: false, fetchedAt: Date.now() });
      if (url.includes('meta.json')) return ok({ last_run_initialisation_time: START - 2 * HOUR });
      if (url.includes('meteofrance_arome')) return ok({ hourly: { time: t, wind_speed_10m_meteofrance_arome_seamless: wind } });
      if (url.includes('marine')) throw new UpstreamError(400, 'inland');
      return ok({ ...base, hourly: { time: t, wind_speed_10m: wind, wind_gusts_10m: t.map(() => 16), wind_direction_10m: t.map(() => 270), temperature_2m: t.map(() => 15) } });
    }) as never;
    return ctx as never;
  };
  const said = (el: HTMLElement) => el.querySelector('.changes__text')?.textContent ?? '';

  it('shows the line for the home port or a favourite, with the detail in the fold', async () => {
    localStorage.clear();
    changeMemory().newVisit();
    saveSnapshot(seen(8));
    const tab = createForecastTab(ctx(), { lat: 48, lon: -4 }, kept(() => true));
    await until(() => /^Depuis/.test(said(tab.el)));
    expect(said(tab.el)).toMatch(/rafales 8,0\s→\s16\sm\/s/);
    expect(tab.el.querySelector('.today-more')!.textContent).toMatch(/Kornog ne signale pas un écart/);
    tab.destroy();
    expect(listeners.size).toBe(0);
  });
  it('neither shows nor keeps anything for another place, until it is starred', async () => {
    localStorage.clear();
    changeMemory().newVisit();
    let starred = false;
    const tab = createForecastTab(ctx(), { lat: 48, lon: -4 }, kept(() => starred));
    await until(() => /AROME/.test(tab.el.querySelector('.today__source')?.textContent ?? ''));
    expect(tab.el.querySelector<HTMLElement>('.changes')!.hidden).toBe(true);
    expect(loadSnapshots(48, -4)).toHaveLength(0);
    starred = true;
    listeners.forEach((f) => f());
    expect(loadSnapshots(48, -4)).toHaveLength(1);
    tab.destroy();
  });
});

describe('a copy whose hours are all past', () => {
  it('gives way to the wind of the map, and comes back when the map has none', async () => {
    const { ctx, get } = harness(null, 'ok');
    const fresh = get.getMockImplementation()!;
    get.mockImplementation(async (url: string) => ({ ...((await fresh(url)) as object), stale: true, fetchedAt: T0 * 1000 }) as never);
    let answer!: (none: null) => void;
    const runs = { resolve: () => new Promise((r) => (answer = r)) };
    const tab = createForecastTab({ ...ctx, runs } as never, { lat: 48, lon: -4 });
    await until(() => !!answer);
    expect(tab.el.querySelector('.map-wind')).not.toBeNull();
    expect(tab.el.querySelector('figure.chart')).toBeNull();
    runs.resolve = async () => null;
    answer(null);
    await until(() => !!tab.el.querySelector('figure.chart'));
    expect(tab.el.querySelector('.map-wind')).toBeNull();
    expect(tab.el.querySelector('.tab-stale')).not.toBeNull();
    tab.destroy();
  });
});
