// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import type { ModelCheck } from '../../src/data/model-check';
import type { NearStation, Reading, Station } from '../../src/data/observations';
import { DEFAULT_UNITS, type UnitPrefs } from '../../src/data/units';
import { checkSentence, createModelRight, type RightInput } from '../../src/panels/model-right';

const KN = 1852 / 3600;
const NOW = Date.parse('2026-12-23T09:10:00Z') / 1000;
const plain = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ');
const station = (over: Partial<Station> = {}): Station => ({ id: 'p1', name: 'Portzic', provider: 'openwindmap', lat: 48.36, lon: -4.53, alt: 8, peak: false, tz: 'Europe/Paris', time: NOW - 300, direction: 270, speed: 12 * KN, gust: null, ...over });
const names: Record<string, string> = { a: 'AROME HD', b: 'ECMWF', c: 'GFS', d: 'ICON', e: 'UKMO' };

describe('the sentence', () => {
  const near = { ...station(), km: 4, ageS: 300, stale: false, high: false } as NearStation;
  const say = (errors: Record<string, [number, number, number?]>, closest: string[], hours = 6, units: UnitPrefs = DEFAULT_UNITS) => {
    const check: ModelCheck = { hours, closest, models: Object.entries(errors).map(([api, [error, bias, turn]]) => ({ api, error: error * KN, bias: bias * KN, turn: turn ?? null })) };
    return plain(checkSentence(check, near, (api) => names[api], units));
  };
  it('names the closest and the one furthest off', () => {
    expect(say({ a: [2, 1], b: [5, 5], c: [4, -4] }, ['a'])).toBe('Sur les 6 dernières heures, AROME HD colle le mieux à la station Portzic (4 km) : 2 nd d’écart. ECMWF annonce 5 nd de trop.');
  });
  it('says too little wind as well', () => {
    expect(say({ a: [1, 0], c: [4, -4] }, ['a'])).toContain('GFS annonce 4 nd de moins.');
  });
  it('gives no winner when they are alike', () => {
    expect(say({ a: [2, 1], b: [3, 3] }, ['a', 'b'])).toBe('Sur les 6 dernières heures, les modèles se valent face à la station Portzic (4 km) : de 2 à 3 nd d’écart.');
  });
  it('gives two at the head without choosing between them', () => {
    expect(say({ a: [1, 1], b: [2, 2], c: [6, 6] }, ['a', 'b'])).toBe('Sur les 6 dernières heures, AROME HD et ECMWF collent le mieux à la station Portzic (4 km), sans vainqueur net : de 1 à 2 nd d’écart. GFS annonce 6 nd de trop.');
  });
  it('counts them when many are alike', () => {
    expect(say({ a: [1, 1], b: [1, 1], d: [1, 1], e: [1, 1], c: [6, 6] }, ['a', 'b', 'd', 'e'])).toContain('4 modèles sur 5 se valent face à la station Portzic (4 km) : 1 nd d’écart.');
  });
  it('says how many hours were measured when some are missing', () => {
    expect(say({ a: [2, 1], b: [5, 5] }, ['a'], 4)).toContain('Sur 4 des 6 dernières heures,');
  });
  it('compares nothing with a single model', () => {
    expect(say({ a: [2, 1] }, ['a'])).toBe('Sur les 6 dernières heures, AROME HD est à 2 nd en moyenne de la station Portzic (4 km).');
  });
  it('tells the directions that are wrong', () => {
    expect(say({ a: [2, 1], b: [5, 5, -42] }, ['a'])).toContain('Direction fausse : ECMWF, de 42°.');
  });
  it('gives a gap in knots to those who read Beaufort: a gap has no force', () => {
    expect(say({ a: [2, 1], b: [5, 5] }, ['a'], 6, { ...DEFAULT_UNITS, speed: 'bft' })).toContain('2 nd d’écart');
  });
});

describe('in the tab', () => {
  const TIME = Array.from({ length: 12 }, (_, i) => NOW - 600 + (i - 8) * 3600);
  const history: Reading[] = Array.from({ length: 14 }, (_, i) => ({ time: NOW - 300 - i * 1800, speed: 12 * KN, gust: null, direction: 270 }));
  const input = (over: Partial<RightInput> = {}): RightInput => ({ of: {}, time: TIME, stale: false, models: ['a', 'b'].map((api, i) => ({ api, name: names[api], speed: TIME.map(() => (13 + i * 4) * KN), dir: TIME.map(() => 270) })), ...over });
  let get: ReturnType<typeof vi.fn>;
  let note: ReturnType<typeof vi.fn<(line: HTMLElement, each: string[]) => void>>;
  beforeEach(() => {
    get = vi.fn(async () => ({ stale: false, fetchedAt: 0, data: { hourly: { time: TIME, wind_speed_10m_a: TIME.map(() => 18 * KN), wind_speed_10m_b: TIME.map(() => 12 * KN), wind_direction_10m_a: TIME.map(() => 270), wind_direction_10m_b: TIME.map(() => 270) } } }));
    note = vi.fn();
  });
  const run = async (stations: Station[] | Error, o: { offline?: boolean; input?: RightInput; history?: Reading[] } = {}) => {
    const client = {
      around: vi.fn(async () => {
        if (stations instanceof Error) throw stations;
        return stations;
      }),
      history: vi.fn(async () => o.history ?? history)
    };
    const ctx = { client: { get }, settings: { get: () => ({ units: DEFAULT_UNITS }) }, connectivity: { state: o.offline ? 'offline' : 'online', browserOffline: false } } as unknown as AppContext;
    const right = createModelRight(ctx, { lat: 48.36, lon: -4.52 }, { client, clock: () => NOW * 1000 });
    const i = o.input ?? input();
    right.show(i, note);
    await new Promise((r) => setTimeout(r, 0));
    return { client, right, i };
  };

  it('writes the line, the caveat, the source and a figure beside each model, with no weather request', async () => {
    await run([station()]);
    const [line, each] = note.mock.calls[0];
    const t = plain(line.textContent);
    expect(t).toContain('AROME HD colle le mieux à la station Portzic (0,7 km) : 1 nd d’écart. ECMWF annonce 5 nd de trop.');
    expect(t).toContain('dernières prévisions pour ces heures, pas celles d’hier');
    expect(t).toContain('ne garantit rien pour la suite');
    expect(t).toContain('abritée');
    expect(line.querySelector('a[href="https://openwindmap.org"]')).not.toBeNull();
    expect(each.map(plain)).toEqual(['écart 1 nd', 'écart 5 nd']);
    expect(get).not.toHaveBeenCalled();
  });
  it('asks the forecast at the station, once, when the station is not at the place', async () => {
    await run([station({ lat: 48.44 })]);
    expect(get).toHaveBeenCalledTimes(1);
    const url = get.mock.calls[0][0] as string;
    expect(url).toContain('latitude=48.4400');
    expect(url).toContain('models=a,b');
    expect(url).toContain('past_hours=');
    expect(plain(note.mock.calls[0][0].textContent)).toContain('ECMWF colle le mieux');
  });
  it('asks it too when the hours of the tab start too late (early morning)', async () => {
    const late = TIME.map((t) => t + 6 * 3600);
    await run([station()], { input: input({ time: late }) });
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('a redraw writes the same line at once and asks nothing more', async () => {
    const { client, right, i } = await run([station()]);
    right.show(i, note);
    expect(note).toHaveBeenCalledTimes(2);
    expect(client.around).toHaveBeenCalledTimes(1);
  });
  it('compares again once the measures have moved on', async () => {
    let now = NOW;
    const client = { around: vi.fn(async () => [station({ time: now - 300 })]), history: async () => history };
    const ctx = { client: { get }, settings: { get: () => ({ units: DEFAULT_UNITS }) } } as unknown as AppContext;
    const right = createModelRight(ctx, { lat: 48.36, lon: -4.52 }, { client, clock: () => now * 1000 });
    const i = input();
    right.show(i, note);
    await new Promise((r) => setTimeout(r, 0));
    now += 1200;
    right.show(i, note);
    expect(client.around).toHaveBeenCalledTimes(2);
  });
  it.each<[string, Station[] | Error, Parameters<typeof run>[1]]>([
    ['no station close by', [station({ lat: 48.7 })], {}],
    ['a station that fails', new Error('down'), {}],
    ['too few hours measured', [station()], { history: history.slice(0, 4) }],
    ['a forecast kept from earlier', [station()], { input: input({ stale: true }) }],
    ['no network', [station()], { offline: true }]
  ])('says nothing with %s, and asks no weather', async (_, stations, o) => {
    await run(stations, o);
    expect(note).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });
  it('writes nothing in a tab that was left', async () => {
    const client = { around: async () => [station()], history: async () => history };
    const ctx = { client: { get }, settings: { get: () => ({ units: DEFAULT_UNITS }) } } as unknown as AppContext;
    const right = createModelRight(ctx, { lat: 48.36, lon: -4.52 }, { client, clock: () => NOW * 1000 });
    right.show(input(), note);
    right.leave();
    await new Promise((r) => setTimeout(r, 0));
    expect(note).not.toHaveBeenCalled();
  });
});
