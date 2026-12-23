import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '../../src/data/point-client';
import { DEFAULT_UNITS } from '../../src/data/units';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { atPlace, createFutures, futureText, type FuturesInput } from '../../src/tools/futures-view';
import type { Polar } from '../../src/tools/polars';
import { evaluateDeparture, judgeDepartures, type DepartureLimits } from '../../src/tools/routing/departures';
import type { Futures } from '../../src/tools/routing/futures';
import { until } from './route-helpers';

const H = 3_600_000;
const NOW = new Date(2026, 5, 22, 7, 40).getTime();
const at = (h: number, m = 0) => new Date(2026, 5, 22, h, m).getTime();
const day0 = Math.floor(NOW / (24 * H)) * 24 * H;
const plain = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');
const UNITS = { ...DEFAULT_UNITS, speed: 'kt' as const };

const f = (patch: Partial<Futures> = {}): Futures => ({ departureMs: at(8, 15), total: 51, kept: 43, arrived: 51, first: { kind: 'gust', tMs: at(13, 6), km: 12, count: 8 }, arrivals: [at(13, 42), at(14, 28)], gustKn: [15, 19], gustMaxKn: 24, gustUnchecked: false, waveUnchecked: false, beyond: false, ...patch });
const say = (x: Futures, over: Partial<Parameters<typeof futureText>[1]> = {}) => plain(futureText(x, { units: UNITS, own: true, place: 'au passage de la Teignouse', forecast: null, nowMs: NOW, ...over }).join(' '));

describe('futureText', () => {
  it('says how many stay inside the limits, what breaks first, when and where, then the arrivals', () => {
    expect(say(f())).toBe('Départ 08:15 : 43 scénarios sur 51 restent dans vos limites. Dans les 8 autres, ce sont les rafales, vers 13 h, au passage de la Teignouse. 8 scénarios sur 10 : arrivée entre 13:40 et 14:30, rafale la plus forte de 15 à 19 nd.');
  });
  it('says so when other things break first in some', () => {
    expect(say(f({ first: { kind: 'gust', tMs: at(13, 40), km: 12, count: 5 } }))).toContain('Dans les 8 autres, d’abord les rafales (5 sur 8), vers 13 h 30, au');
  });
  it('words one, none and all of them', () => {
    expect(say(f({ kept: 50, first: { kind: 'night', tMs: at(22), km: null, count: 1 } }), { place: null })).toContain('50 scénarios sur 51 restent dans vos limites. Dans le dernier, c’est la nuit, vers 22 h.');
    expect(say(f({ kept: 0, first: { kind: 'wave', tMs: at(9), km: 2, count: 51 } }))).toContain('aucun des 51 scénarios ne reste dans vos limites. Ce sont les vagues, d’une seule et même prévision,');
    expect(say(f({ kept: 1 }))).toContain('1 scénario sur 51 reste dans vos limites.');
    expect(say(f({ kept: 51, first: null }))).toContain('les 51 scénarios restent dans vos limites. 8 scénarios');
  });
  it('names the default limits as such, and never speaks of safety or probability', () => {
    expect(say(f(), { own: false })).toContain('restent dans les limites par défaut');
    expect(say(f())).not.toMatch(/sûr|probab|sécurité|risque/i);
  });
  it('gives no answer past the end of the ensemble', () => {
    expect(say(f({ beyond: true, kept: 0, total: 51, first: null, arrivals: null, gustKn: null }))).toBe('Départ 08:15 : pas de réponse, ces scénarios s’arrêtent avant l’arrivée.');
  });
  it('says the arrivals are those of the scenarios that arrive, when the wind dies in some', () => {
    expect(say(f({ arrived: 40 }))).toContain('Parmi les 40 scénarios qui arrivent, 8 sur 10 : arrivée entre 13:40 et 14:30, rafale');
  });
  it('does not oppose the forecast to a count that already finds none inside', () => {
    expect(say(f({ kept: 0 }), { forecast: { ok: true, breaches: ['wave'], maxGustKn: 18 } as never })).not.toContain('La prévision du trajet');
  });
  it('does not let the count hide a forecast that is worse than the scenarios', () => {
    const forecast = { ok: true, breaches: ['gust'], maxGustKn: 27 } as never;
    expect(say(f(), { forecast })).toContain('La prévision du trajet, elle, met ce départ hors limites : rafales. Ses rafales (27 nd) dépassent celles de tous les scénarios.');
  });
});

describe('atPlace', () => {
  it('names the narrows there, else what is near, in the middle of a sentence', async () => {
    const none = async () => null;
    expect(await atPlace({ lat: 47.46, lon: -3.08 }, none)).toBe('au passage de la Teignouse');
    expect(await atPlace({ lat: 47.545, lon: -2.92 }, none)).toBe('à l’entrée du golfe du Morbihan');
    expect(await atPlace({ lat: 46.5, lon: -4 }, async () => 'Près du Palais')).toBe('près du Palais');
    expect(plain(await atPlace({ lat: 46.5, lon: -4 }, async () => 'Mon mouillage'))).toBe('à hauteur de « Mon mouillage »');
    expect(await atPlace({ lat: 46.5, lon: -4 }, none)).toBeNull();
  });
});

const A = { lat: 47.3, lon: -3.4 };
const B = destination(A, 0, 12 * KM_PER_NM);
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [1, 5, 20], speeds: [[0.1, 6, 6], [0.1, 6, 6]] };
const KM = [0, 5, 10, 15, 20, 12 * KM_PER_NM];
let limits: DepartureLimits;
let planned: number;
const asked: string[] = [];
/** Ten members, gusts 14 kn; `windy` of them blow 26 kn until noon. */
function answer(url: string, windy = 5) {
  const n = new URL(url).searchParams.get('latitude')!.split(',').length;
  const time = Array.from({ length: 72 }, (_, i) => (day0 + i * H) / 1000);
  const hourly: Record<string, number[]> = { time };
  for (let k = 0; k < 10; k++) {
    const s = k ? `_member0${k}` : '';
    hourly[`wind_speed_10m${s}`] = time.map(() => 10);
    hourly[`wind_direction_10m${s}`] = time.map(() => 90);
    hourly[`wind_gusts_10m${s}`] = time.map((t) => (k < windy && t * 1000 <= at(12) ? 26 : 14));
  }
  return Array.from({ length: n }, () => ({ hourly }));
}
function open(get = async (url: string): Promise<unknown> => answer(url), points = [A, B]) {
  const input = { points, polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 } };
  const forecast = (t: number) => evaluateDeparture({ ...input, wind: () => ({ twsKn: 10, twd: 90 }) }, t, () => 14, KM, () => 0.5);
  const evals = Array.from({ length: 24 }, (_, i) => forecast(at(8 + i)));
  const opts: FuturesInput = {
    client: { get: vi.fn(async (url: string) => (asked.push(url), { data: await get(url), stale: false, fetchedAt: NOW })) } as never,
    input, sampleKm: KM, waveAt: () => 0.5, sail: forecast,
    results: () => judgeDepartures(evals, limits).results,
    planned: () => planned, limits: () => limits, own: () => true, units: () => UNITS,
    nameOf: async () => null, onTake: vi.fn((ms: number) => { planned = ms; view.update(); }), announce: vi.fn(),
    onFailure: vi.fn((host: HTMLElement) => host.append('échec'))
  };
  const view = createFutures(opts);
  document.body.append(view.root);
  return { view, opts, text: () => plain(view.root.textContent), press: () => view.root.querySelector('button')!.click() };
}
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  limits = { windMaxKn: 15, gustMaxKn: 20, waveMaxM: 1, daylightOnly: false };
  planned = at(8, 15);
  asked.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('createFutures', () => {
  it('asks nothing before the tap, then one request, and shows the departure looked at first with two others at most', async () => {
    const t = open();
    expect(t.text()).toContain('Et si la prévision se trompe ?');
    expect(asked).toHaveLength(0);
    t.press();
    await until(() => t.view.root.querySelector('.futures__list'));
    expect(asked).toHaveLength(1);
    const items = [...t.view.root.querySelectorAll('.futures__list > li')].map((x) => plain(x.textContent));
    expect(items).toHaveLength(3);
    expect(items[0]).toMatch(/^Départ 08:15 : 5 scénarios sur 10 restent dans vos limites\.\s?Dans les 5 autres, ce sont les rafales, dès le départ\..*arrivée vers 10:15/);
    expect(t.opts.announce).toHaveBeenCalledWith(expect.stringContaining('5 scénarios sur 10'));
  });
  it('says which ensemble, its grid, what a coarse grid hides, and that the waves are a single forecast', async () => {
    const t = open();
    t.press();
    await until(() => t.view.root.querySelector('.futures__list'));
    expect(t.text()).toMatch(/ECMWF ENS, maille de 9 km/);
    expect(t.text()).toMatch(/lisse les rafales et les effets de côte.*trop optimiste/);
    expect(t.text()).toContain('Vagues : une seule prévision, la même pour tous les scénarios.');
    expect(t.text()).toMatch(/se ressemblent encore/);
    expect(t.text()).toMatch(/AROME/);
  });
  it('a narrows whose stream is not known is said with the count', async () => {
    const T = { lat: 47.46, lon: -3.08 };
    const through = open(undefined, [destination(T, 180, 6 * KM_PER_NM), destination(T, 0, 6 * KM_PER_NM)]);
    through.press();
    await until(() => through.view.root.querySelector('.futures__list'));
    expect(through.text()).toMatch(/Sous réserve du courant, non connu de Kornog : [^.]*Teignouse/);
    const clear = open();
    clear.press();
    await until(() => clear.view.root.querySelector('.futures__list'));
    expect(clear.text()).not.toContain('Sous réserve du courant');
  });
  it('offers a departure that keeps many more scenarios, and takes it in one tap without asking again', async () => {
    const t = open();
    t.press();
    const take = () => t.view.root.querySelector<HTMLButtonElement>('[data-testid="futures-take"]');
    await until(take);
    expect(plain(take()!.parentElement!.textContent)).toMatch(/tient dans 10 scénarios sur 10/);
    take()!.focus();
    take()!.click();
    expect(t.opts.onTake).toHaveBeenCalledOnce();
    await until(() => /^Départ (?!08:15)/.test(plain(t.view.root.querySelector('.futures__list > li')?.textContent)));
    expect(take()).toBeNull();
    expect(asked).toHaveLength(1);
    expect(t.view.root.contains(document.activeElement)).toBe(true);
  });
  it('counts again on the spot when the limits change', async () => {
    const t = open();
    t.press();
    await until(() => t.view.root.querySelector('.futures__list'));
    limits = { ...limits, gustMaxKn: 12 };
    t.view.update();
    await until(() => /aucun des 10 scénarios/.test(t.text()));
    expect(asked).toHaveLength(1);
  });
  it('turns to the global ensemble where the fine one has no data', async () => {
    const t = open(async (url) => {
      if (url.includes('europe')) throw new UpstreamError(400, 'No data is available for this location');
      return answer(url);
    });
    t.press();
    await until(() => t.view.root.querySelector('.futures__list'));
    expect(t.text()).toMatch(/maille de 25 km/);
  });
  it('hands a failure over and can be tried again', async () => {
    const t = open(async () => { throw new Error('no network'); });
    t.press();
    await until(() => /échec/.test(t.text()));
    expect(t.opts.onFailure).toHaveBeenCalledOnce();
    expect(t.view.root.querySelector('.futures__list')).toBeNull();
  });
});
