// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSnapshots, saveSnapshot } from '../../src/data/forecast-changes';
import { API, NetworkError, RateLimitedError } from '../../src/data/point-client';
import { changeMemory } from '../../src/panels/change-line';
import { HomeCard } from '../../src/panels/home-card';
import { HomePort } from '../../src/state/home';
import { SettingsStore } from '../../src/state/settings';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { Favourites } from '../../src/tools/favourites';

vi.mock('uplot', () => ({ default: class {} }));
vi.mock('uplot/dist/uPlot.min.css', () => ({}));

const HOUR = 3600;
// Monday 1 June 2026, 09:20 UTC
const NOW = Date.parse('2026-06-01T09:20:00Z') / 1000;
const T0 = Date.parse('2026-06-01T00:00:00Z') / 1000;
const time = Array.from({ length: 240 }, (_, i) => T0 + i * HOUR);
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
/** As seen: the words kept for screen readers are left out. */
const text = (el: Element | null) => {
  const copy = el?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll('.today__later .sr-only, strong > .sr-only').forEach((x) => x.remove());
  return (copy?.textContent ?? '').replace(/\s+/g, ' ').trim();
};
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

/** Gusts by spot latitude, m/s; wind is two thirds of it. */
const gusts = new Map<number, (i: number) => number>();
const weather = (lat: number) => ({
  timezone: 'UTC',
  utc_offset_seconds: 0,
  hourly: {
    time,
    wind_speed_10m: time.map((_, i) => (gusts.get(lat)?.(i) ?? 9) * 0.66),
    wind_gusts_10m: time.map((_, i) => gusts.get(lat)?.(i) ?? 9),
    wind_direction_10m: time.map(() => 270),
    temperature_2m: time.map(() => 15),
    precipitation: time.map(() => 0),
    is_day: time.map((_, i) => Number(i % 24 >= 5 && i % 24 < 21))
  }
});
const sea = () => ({ timezone: 'UTC', utc_offset_seconds: 0, hourly: { time, wave_height: time.map(() => 1.2), wave_period: time.map(() => 8), wave_direction: time.map(() => 270) } });

let get: ReturnType<typeof vi.fn>;
let peek: ReturnType<typeof vi.fn>;
let home: HomePort;
let favs: Favourites;
let store: Store;
let settings: SettingsStore;
let card: HomeCard;
const openPlace = vi.fn();
const live = async (url: string) => {
  const lats = new URL(url).searchParams.get('latitude')!.split(',').map(Number);
  const data = lats.map((l) => (url.startsWith(API.marine) ? sea() : weather(l)));
  return { data: data.length > 1 ? data : data[0], stale: false, fetchedAt: NOW * 1000 };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(NOW * 1000);
  gusts.clear();
  get = vi.fn(live);
  peek = vi.fn(async () => null);
  home = new HomePort(memory());
  home.set({ name: 'Brest', lat: 48.38, lon: -4.49 });
  favs = new Favourites(memory());
  store = new Store({ ...DEFAULT_STATE });
  settings = new SettingsStore(memory());
  settings.update({ units: { ...settings.get().units, speed: 'kt' } });
  openPlace.mockReset();
  const ctx = { store, settings, client: { get, peek }, notices: { rateLimited: vi.fn(), dismiss: vi.fn() }, announce: vi.fn() };
  card = new HomeCard(ctx as never, { home, favourites: favs, openPlace, windOfMap: () => async () => null });
  document.body.replaceChildren(card.el);
});
afterEach(() => {
  card.close();
  vi.useRealTimers();
});
/** Without the question « which model? », asked for the port only. */
const spotCalls = () => get.mock.calls.filter(([url]) => !String(url).includes('models='));
const rows = () => [...card.el.querySelectorAll<HTMLElement>('.spot')];
const pick = (label: string) => [...card.el.querySelectorAll<HTMLElement>('.segmented__opt')].find((l) => text(l).startsWith(label))!.querySelector('input')!.click();

describe('home card', () => {
  it('is out of the way until opened, and stays so without a home port', async () => {
    expect(card.el.hidden).toBe(true);
    home.set(null);
    card.open();
    expect(card.el.hidden).toBe(true);
    expect(get).not.toHaveBeenCalled();
  });

  it('answers at once: wind and gusts now, the day, the limits, the tide, and when it was received', async () => {
    card.open();
    await settle();
    expect(text(card.el.querySelector('h2'))).toBe('Brest');
    expect(text(card.el.querySelector('.today__tile'))).toContain('Maintenant, 9 h');
    expect(text(card.el.querySelector('.today__tile'))).toContain('rafales 17');
    expect(text(card.el.querySelector('.today__sentence'))).toMatch(/^D’ici minuit\. Vent d’O/);
    expect(text(card.el.querySelector('.today__outing'))).toMatch(/^Aujourd’hui, dans les limites : maintenant à 20 h/);
    expect(text(card.el.querySelector('.today__events'))).toMatch(/Pleine mer~\d/);
    // « In your limits » never reads as « safe »
    expect(text(card.el.querySelector('.today__caveat'))).toContain('bulletin marine officiel');
    expect(text(card.el.querySelector('.home__date'))).toMatch(/^Prévision reçue le 1 juin/);
    expect(card.el.querySelector('.ribbon')).toBeNull();
  });

  it('shows the present hour, whatever the timeline of the map is on', async () => {
    store.update({ time: '2026-06-03T15:00:00.000Z' });
    card.open();
    await settle();
    expect(text(card.el.querySelector('.today__when'))).toBe('Maintenant, 9 h');
  });

  it('gives the wind, the gusts and the direction three hours from now, with the hour, right under the present', async () => {
    card.open();
    await settle();
    const later = card.el.querySelector('.today__later')!;
    expect(text(later)).toBe('À 12 h : 12 nd, rafales 17, d’O');
    expect(later.classList.contains('is-change')).toBe(false);
    expect(later.compareDocumentPosition(card.el.querySelector('.today__outing')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('makes a change stand out in figures, not by its colour alone', async () => {
    gusts.set(48.38, (i) => (i >= 11 ? 18 : 9));
    card.open();
    await settle();
    const later = card.el.querySelector('.today__later')!;
    expect(later.classList.contains('is-change')).toBe(true);
    expect([...later.querySelectorAll('strong')].map(text)).toEqual(['12 → 23 nd', '17 → 35']);
    // A screen reader has words for the arrow
    expect(later.querySelector('.sr-only')!.textContent).toBe(' puis ');
  });

  it('gives the squall between now and then with its hour', async () => {
    gusts.set(48.38, (i) => (i === 11 ? 18 : 9));
    card.open();
    await settle();
    expect(text(card.el.querySelector('.today__later'))).toBe('À 12 h : 12 nd, rafales 17 (35 à 11 h), d’O');
    expect(card.el.querySelector('.today__later')!.classList.contains('is-change')).toBe(true);
  });

  it('says the later wind is unknown when the forecast stops', async () => {
    gusts.set(48.38, (i) => (i >= 11 ? NaN : 9));
    card.open();
    await settle();
    expect(text(card.el.querySelector('.today__later'))).toBe('À 12 h : vent inconnu');
  });

  it('gives forces, and nothing else, to who reads the wind in Beaufort', async () => {
    settings.update({ units: { ...settings.get().units, speed: 'bft' } });
    card.open();
    await settle();
    expect(text(card.el.querySelector('.today__later'))).toBe('À 12 h : F4, rafales F5, d’O');
  });

  const days = () => [...card.el.querySelectorAll<HTMLElement>('.days-ahead__day')];

  it('shows the six days after today, up to the weekend, each with one word and its wind by day', async () => {
    // Calm until Wednesday noon, a gale on Saturday; a gust front every night, which is nobody's outing
    gusts.set(48.38, (i) => (i % 24 < 5 ? 22 : i < 60 ? 5 : i >= 120 && i < 144 ? 20 : 9));
    card.open();
    await settle();
    expect(days().map((d) => text(d.querySelector('.days-ahead__name')))).toEqual(['mar. 2', 'mer. 3', 'jeu. 4', 'ven. 5', 'sam. 6', 'dim. 7']);
    expect(days().map((d) => text(d.querySelector('.days-ahead__word')))).toEqual(['calme', '12–20 h', 'bon', 'bon', 'fort', 'bon']);
    expect(text(days()[0].querySelector('.days-ahead__wind'))).toBe('6');
    expect(text(days()[4].querySelector('.days-ahead__wind'))).toBe('26');
    expect(days()[4].getAttribute('aria-label')).toBe('sam. 6 : trop fort. Vent de jour 26 nd, d’O, rafales 39 nd.');
    // The row says it: no second line for the next window
    expect(card.el.querySelector('.today__next')).toBeNull();
  });

  it('opens a day in one tap, on the hour to look at', async () => {
    gusts.set(48.38, (i) => (i < 60 ? 5 : 9));
    card.open();
    await settle();
    days()[1].click();
    expect(openPlace).toHaveBeenCalledWith(expect.objectContaining({ name: 'Brest' }), 'forecast', '2026-06-03T12:00:00.000Z');
  });

  it('gives the wind of the days without a verdict when the sea could not be loaded', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.startsWith(API.marine)) throw new NetworkError('x');
      return live(url);
    });
    card.open();
    await settle();
    expect(days()).toHaveLength(6);
    expect(card.el.querySelector('.days-ahead__word')).toBeNull();
    expect(text(days()[0].querySelector('.days-ahead__wind'))).toBe('12');
  });

  it('shows the last copy while the new one comes, and says it is a copy', async () => {
    peek.mockImplementation(async (url: string) => ({ ...(await live(url)), stale: true, fetchedAt: (NOW - 20 * HOUR) * 1000 }));
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    get.mockImplementation(async (url: string) => (await held, live(url)));
    card.open();
    await settle();
    expect(text(card.el.querySelector('.today__tile'))).toContain('Maintenant');
    expect(text(card.el.querySelector('.home__date'))).toMatch(/^Copie du 31 mai.*mise à jour en cours/);
    release();
    await settle();
    expect(text(card.el.querySelector('.home__date'))).toMatch(/^Prévision reçue le 1 juin/);
  });

  it('says what failed and tries again: no wind is not calm', async () => {
    get.mockRejectedValue(new NetworkError('x'));
    card.open();
    await settle();
    expect(card.el.querySelector('.today__tile strong')).toBeNull();
    expect(text(card.el.querySelector('[role="alert"]'))).toContain('Impossible de joindre');
    get.mockImplementation(live);
    [...card.el.querySelectorAll('button')].find((b) => text(b) === 'Réessayer')!.click();
    await settle();
    expect(text(card.el.querySelector('.today__tile'))).toContain('rafales 17');
  });

  describe('while the forecast is refused', () => {
    const dismiss = vi.fn();
    const refused = () => Promise.reject(new RateLimitedError(6500, false, (NOW + 6500) * 1000));
    const row = { time: NOW * 1000, run: T0 * 1000, state: 'read' as const, speed: 6, gust: 9, direction: 270 };
    const withMap = (rows: unknown[] | null) => {
      const read = vi.fn(async (onChange: (w: never) => void) => {
        const wind = rows && { model: { name: 'AROME', provider: 'Météo-France' }, gusts: true, rows };
        if (wind) onChange(wind as never);
        return wind as never;
      });
      card = new HomeCard({ store, settings, client: { get, peek }, notices: { rateLimited: vi.fn(), dismiss }, announce: vi.fn() } as never, { home, favourites: favs, openPlace, windOfMap: () => read });
      document.body.replaceChildren(card.el);
      return read;
    };

    it('gives the wind read from the map, not an error alone, and the forecast once it is back', async () => {
      const read = withMap([row]);
      get.mockImplementation(refused);
      card.open();
      await settle();
      expect(text(card.el.querySelector('.map-wind'))).toMatch(/Vent lu sur la carte.*12.*17/);
      expect(card.el.querySelector('.error-state')).toBeNull();
      expect(card.el.querySelector<HTMLElement>('.home__answer')!.hidden).toBe(true);
      // Said once, in the card, with a better idea of when
      expect(dismiss).toHaveBeenCalledWith('rate-limit');

      // An hour later it is still refused: the same wind stays, nothing is read twice
      card.open();
      await settle();
      expect(card.el.querySelectorAll('.map-wind')).toHaveLength(1);
      expect(read).toHaveBeenCalledTimes(1);

      get.mockImplementation(live);
      card.el.querySelector<HTMLButtonElement>('.map-wind button')!.click();
      await settle();
      await settle();
      expect(card.el.querySelector('.map-wind')).toBeNull();
      expect(card.el.querySelector<HTMLElement>('.home__answer')!.hidden).toBe(false);
      expect(text(card.el.querySelector('.today__tile'))).toContain('nd');
    });

    it('takes back the notice of the sea too, refused after the wind', async () => {
      withMap([row]);
      let refuseSea = () => {};
      let last = '';
      dismiss.mockImplementation(() => void (last = 'dismissed'));
      get.mockImplementation((url: string) => (/marine/.test(url) ? new Promise((_, no) => (refuseSea = () => ((last = 'noticed'), no(new RateLimitedError(6500, false, (NOW + 6500) * 1000))))) : refused()));
      card.open();
      await settle();
      expect(card.el.querySelector('.map-wind')).not.toBeNull();
      refuseSea();
      await settle();
      expect(last).toBe('dismissed');
    });

    it('says the refusal when the map has no wind there either', async () => {
      withMap(null);
      get.mockImplementation(refused);
      card.open();
      await settle();
      await settle();
      expect(card.el.querySelector('.map-wind')).toBeNull();
      expect(text(card.el.querySelector('.home__problem'))).toContain('Open-Meteo');
    });

    it('does the same for a copy whose hours are all past', async () => {
      withMap([row]);
      get.mockImplementation(async (url: string) => {
        const r = await live(url);
        const old = (d: { hourly: { time: number[] } }) => ({ ...d, hourly: { ...d.hourly, time: d.hourly.time.map((t) => t - 30 * 24 * HOUR) } });
        return { ...r, stale: true, data: old(r.data as never) };
      });
      card.open();
      await settle();
      expect(card.el.querySelector('.map-wind')).not.toBeNull();
      expect(card.el.querySelector<HTMLElement>('.home__answer')!.hidden).toBe(true);
    });
  });

  it('judges nothing when the sea could not be loaded, and says so', async () => {
    favs.add('Molène', 48.4, -4.95);
    get.mockImplementation(async (url: string) => {
      if (url.startsWith(API.marine)) throw new NetworkError('x');
      return live(url);
    });
    card.open();
    await settle();
    expect(text(card.el.querySelector('.today__facts'))).toContain('Mernon chargée');
    expect(card.el.querySelector('.today__outing')).toBeNull();
    expect(text(rows()[0])).toContain('vagues inconnues');
    expect(text(card.el.querySelector('.home__sea-failed'))).toContain('Réessayer');
  });

  it('opens the full place in one tap, and goes away when a place is opened', async () => {
    card.open();
    await settle();
    card.el.querySelector<HTMLElement>('.home__open')!.click();
    expect(openPlace).toHaveBeenCalledWith(expect.objectContaining({ name: 'Brest' }), 'forecast', null);
    card.el.querySelector<HTMLElement>('.today__limits')!.click();
    expect(openPlace).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Brest' }), 'window', null);
  });
});

describe('« Où naviguer ? »', () => {
  const start = async () => {
    favs.add('Molène', 48.4, -4.95);
    favs.add('Camaret', 48.28, -4.6);
    gusts.set(48.4, () => 20);
    gusts.set(48.38, (i) => (i % 24 >= 11 ? 20 : 9));
    card.open();
    await settle();
  };

  it('says how to fill it while there is no favourite', async () => {
    card.open();
    await settle();
    expect(rows()).toHaveLength(0);
    expect(text(card.el.querySelector('.spots'))).toContain('étoile');
  });

  it('compares every spot from one request, the best fit first', async () => {
    await start();
    expect(spotCalls()).toHaveLength(2);
    expect(rows().map((r) => text(r.querySelector('.spot__name')))).toEqual(['Camaret', 'Brest', 'Molène']);
    expect(rows()[0].getAttribute('aria-label')).toBe('Camaret. 4 h favorables. Vent 12 nd, rafales 17 nd, mer 1,2 m.');
    expect(rows()[1].getAttribute('aria-label')).toMatch(/^Brest, mon port\. 2 h favorables, sinon trop fort/);
    expect(rows()[2].dataset.kind).toBe('danger');
  });

  it('follows the half-day chosen, without a new request, and opens the spot at that time', async () => {
    await start();
    pick('Demain');
    pick('Après-midi');
    expect(spotCalls()).toHaveLength(2);
    expect(rows().map((r) => text(r.querySelector('.spot__name')))).toEqual(['Camaret', 'Brest', 'Molène']);
    expect(rows()[1].dataset.kind).toBe('danger');
    rows()[0].click();
    expect(openPlace).toHaveBeenCalledWith(expect.objectContaining({ name: 'Camaret' }), 'forecast', '2026-06-02T13:00:00.000Z');
  });

  it('opens a spot on the present hour for the half-day under way', async () => {
    await start();
    rows()[0].click();
    expect(openPlace).toHaveBeenCalledWith(expect.objectContaining({ name: 'Camaret' }), 'forecast', null);
  });

  it('follows the limits and the favourites', async () => {
    await start();
    settings.update({ window: { ...settings.get().window, gustMax: 50, windMax: 50 } });
    expect(rows().every((r) => r.dataset.kind === 'good')).toBe(true);
    favs.remove(favs.list()[0].id);
    await settle();
    expect(rows()).toHaveLength(2);
  });
});

describe('what changed since the last visit', () => {
  const NIGHT = NOW - 12 * HOUR;
  const seen = () => saveSnapshot({
    lat: 48.38,
    lon: -4.49,
    seenAt: NIGHT,
    hours: Array.from({ length: 110 }, (_, i) => ({ t: NIGHT - (NIGHT % HOUR) + i * HOUR, wind: 6, gust: 9, dir: 270, wave: 1.2, rain: 0, day: true, model: 'AROME', run: NIGHT - 4 * HOUR, waveModel: 'MFWAM', waveRun: NIGHT }))
  });
  const withModels = (stale = false) => async (url: string) => {
    if (url.includes('meta.json')) return { data: { last_run_initialisation_time: NOW - 4 * HOUR }, stale: false, fetchedAt: NOW * 1000 };
    if (url.includes('models=')) return { data: { hourly: { time, wind_speed_10m_meteofrance_arome_seamless: weather(48.38).hourly.wind_speed_10m } }, stale: false, fetchedAt: NOW * 1000 };
    return { ...(await live(url)), stale };
  };
  const line = () => card.el.querySelector<HTMLElement>('.changes')!;
  const long = async () => {
    for (let i = 0; i < 8; i++) await settle();
  };
  beforeEach(() => {
    localStorage.clear();
    changeMemory().newVisit();
    gusts.set(48.38, (i) => (i === 40 ? 14 : 9));
    get.mockImplementation(withModels());
  });
  afterEach(() => localStorage.clear());

  it('holds its place from the first drawing, then tells the change', async () => {
    seen();
    card.open();
    expect(line().hidden).toBe(false);
    expect(text(line().querySelector('.changes__text'))).toMatch(/^Comparaison avec la prévision vue hier/);
    await long();
    expect(text(line().querySelector('.changes__text'))).toMatch(/^Depuis hier 21 h 20 : .*rafales 17 → 27 nd demain vers 16 h/);
  });
  it('says nothing the first time, and remembers', async () => {
    card.open();
    await long();
    expect(line().hidden).toBe(true);
    expect(loadSnapshots(48.38, -4.49)).toHaveLength(1);
  });
  it('neither compares nor keeps a copy', async () => {
    seen();
    get.mockImplementation(withModels(true));
    card.open();
    await long();
    expect(text(line().querySelector('.changes__text'))).toBe('');
    expect(loadSnapshots(48.38, -4.49)).toHaveLength(1);
  });
});
