import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getModel } from '../../src/data/catalogue';
import type { MapWind, MapWindRow } from '../../src/data/map-wind';
import { NetworkError, RateLimitedError } from '../../src/data/point-client';
import { DEFAULT_UNITS } from '../../src/data/units';
import { createMapWind } from '../../src/panels/map-wind-view';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 23, 18, 40);
const RUN = Date.UTC(2026, 11, 23, 12);
const row = (hours: number, over: Partial<MapWindRow> = {}): MapWindRow => ({ time: Date.UTC(2026, 11, 23, 18) + hours * H, run: RUN, state: 'read', speed: 5, gust: 8, direction: 270, ...over });
const wind = (rows: MapWindRow[], gusts = true): MapWind => ({ model: getModel('arome')!, gusts, rows });
const DAILY = () => new RateLimitedError(60, false, Date.UTC(2026, 11, 24));

let speed = 'kt';
const ctx = { settings: { get: () => ({ units: { ...DEFAULT_UNITS, speed } }) }, store: { get: () => ({ palette: 'default' }) } } as never;
const flush = () => vi.advanceTimersByTimeAsync(0);
const text = (el: Element) => el.textContent!.replace(/[\u00a0\u202f]/g, ' ');

beforeEach(() => {
  vi.stubEnv('TZ', 'Europe/Paris');
  vi.useFakeTimers({ now: NOW });
  speed = 'kt';
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  document.body.replaceChildren();
});

function make(found: MapWind | null) {
  const ask = vi.fn(async () => Promise.reject(DAILY()));
  const nothing = vi.fn();
  let signal!: AbortSignal;
  const read = vi.fn(async (onChange: (w: MapWind) => void, s: AbortSignal) => {
    signal = s;
    if (found) onChange(found);
    return found;
  });
  const view = createMapWind(ctx, { ask, nothing, read });
  document.body.append(view.el);
  return { view, ask, nothing, signal: () => signal };
}

describe('the wind of the map in place of the forecast', () => {
  it('says where it comes from, until when the forecast is refused, and offers to try again', async () => {
    const { view } = make(wind([row(0), row(3)]));
    view.say(DAILY());
    await flush();
    const said = text(view.el);
    expect(said).toContain('Vent lu sur la carte');
    expect(said).toContain('AROME (run 23/12, 12 UTC)');
    expect(said).toMatch(/refuse la prévision détaillée.*vers 01:00/);
    expect(view.el.querySelector('button')!.textContent).toContain('Réessayer');
    expect(text(view.el.querySelector('table')!)).toMatch(/19 h.*10 nd.*16 nd.*O/);
  });

  it('does not invent an end when the service gives none, and names a lost connection', () => {
    const { view } = make(null);
    view.say(new RateLimitedError(60));
    expect(text(view.el)).toContain('pour le moment');
    view.say(new NetworkError('x'));
    expect(text(view.el)).toContain('Open-Meteo est injoignable');
  });

  it('a missing hour says so, an hour on its way is not a value', async () => {
    const none = { speed: null, gust: null, direction: null };
    const { view } = make(wind([row(0), row(3, { state: 'missing', ...none }), row(6, { state: 'waiting', ...none })]));
    await flush();
    const rows = [...view.el.querySelectorAll('tbody tr')].map(text);
    expect(rows.find((r) => r.startsWith('22 h'))).toContain('pas de valeur');
    expect(rows.find((r) => r.startsWith('01 h'))).not.toMatch(/nd|pas de valeur/);
    expect(view.el.querySelector('table')!.getAttribute('aria-busy')).toBe('true');
  });

  it('leaves the gusts out when the model has none on the map, and says it', async () => {
    const { view } = make(wind([row(0, { gust: null })], false));
    await flush();
    expect(view.el.querySelectorAll('thead th')).toHaveLength(3);
    expect(text(view.el)).toContain('sans les rafales');
  });

  it('groups the hours by day', async () => {
    const { view } = make(wind([row(0), row(3), row(6)]));
    await flush();
    expect(view.el.querySelectorAll('tbody')).toHaveLength(2);
  });

  it('follows the units', async () => {
    const { view } = make(wind([row(0)]));
    await flush();
    speed = 'ms';
    view.refresh();
    expect(text(view.el.querySelector('table')!)).toContain('m/s');
  });

  it('hands over when the map has nothing here', async () => {
    const { nothing } = make(null);
    await flush();
    expect(nothing).toHaveBeenCalledTimes(1);
  });
});

describe('coming back to the forecast', () => {
  it('asks again by itself: every ten minutes for a spent day, soon after a short refusal', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { view, ask } = make(wind([row(0)]));
    view.say(DAILY());
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(ask).toHaveBeenCalledTimes(1);
    view.say(new RateLimitedError(60));
    await vi.advanceTimersByTimeAsync(63_000);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('asks at once when the connection is back', async () => {
    const { view, ask } = make(wind([row(0)]));
    view.say(new NetworkError('x'));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('answers a tap on « Réessayer » without taking the wind away', async () => {
    const { view, ask } = make(wind([row(0)]));
    view.say(DAILY());
    await flush();
    view.el.querySelector('button')!.click();
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(text(view.el)).toContain('Toujours refusée');
    expect(text(view.el.querySelector('table')!)).toContain('10 nd');
  });

  it('stops everything when the place closes', async () => {
    const { view, ask, signal } = make(wind([row(0)]));
    view.say(DAILY());
    await flush();
    view.destroy();
    expect(signal().aborted).toBe(true);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(3 * H);
    expect(ask).not.toHaveBeenCalled();
  });
});
