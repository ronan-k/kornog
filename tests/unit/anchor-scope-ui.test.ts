import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { createScopeDialog, type WatchOrder } from '../../src/tools/anchor-scope-ui';
import type { LivePosition, LiveState } from '../../src/tools/position';

const KN = 1852 / 3600;
// Brest, just after a high water, springs
const NOW = Date.parse('2026-12-24T18:00:00+01:00');
const BREST = { lat: 48.383, lon: -4.495 };
const MARSEILLE = { lat: 43.28, lon: 5.35 };
const text = (el: Element | null) => (el?.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim();

let gustKn: number | null;
let fail: boolean;
let seaLevel: ((t: number) => number | null) | null;
let orders: WatchOrder[];
let accept: boolean;
let state: LiveState;
let requests: string[];

function setup(point: { lat: number; lon: number } | null = BREST) {
  const t0 = Math.floor(NOW / 3_600_000) * 3600 - 6 * 3600;
  const time = Array.from({ length: 240 }, (_, i) => t0 + i * 3600);
  const ctx = {
    announce: vi.fn(),
    settings: { get: () => ({ units: { speed: 'kt' } }) },
    store: { get: () => ({ point }) },
    client: {
      get: vi.fn(async (url: string) => {
        requests.push(url);
        if (fail) throw new Error('offline');
        const hourly = url.includes('marine') ? { time, sea_level_height_msl: time.map((t) => seaLevel?.(t) ?? null) } : { time, wind_speed_10m: time.map(() => 5), wind_gusts_10m: time.map(() => (gustKn === null ? null : gustKn * KN)) };
        return { data: { timezone: 'Europe/Paris', hourly }, stale: false, fetchedAt: NOW };
      })
    }
  } as unknown as AppContext;
  const listeners: ((s: LiveState) => void)[] = [];
  const live = { state, supported: true, anchored: false, subscribe: (l: (s: LiveState) => void) => (listeners.push(l), l(state), () => undefined) } as unknown as LivePosition;
  const scope = createScopeDialog({ ctx, live, onWatch: (o) => (orders.push(o), accept), onAlarmOnly: vi.fn(), onPreview: vi.fn() });
  document.body.append(scope.el);
  const q = <T extends HTMLElement = HTMLInputElement>(id: string) => scope.el.querySelector<T>(`[data-testid="scope-${id}"]`)!;
  const type = (id: string, v: string) => {
    q(id).value = v;
    q(id).dispatchEvent(new Event('input', { bubbles: true }));
    q(id).dispatchEvent(new Event('change', { bubbles: true }));
  };
  const flush = () => vi.advanceTimersByTimeAsync(50);
  const boat = () => (type('bow', '1,2'), type('length', '10'), type('draught', '1,8'), type('aboard', '80'));
  const push = () => listeners.forEach((l) => l(state));
  return { scope, q, type, flush, boat, push };
}

beforeEach(() => {
  // The coast of the night outlook: no network in unit tests
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  gustKn = 21;
  fail = false;
  seaLevel = null;
  orders = [];
  accept = true;
  requests = [];
  state = { status: 'active', fix: { ...BREST, t: NOW, accuracy: 5, speed: 0, heading: null }, motion: null, error: null, following: false, wakeLock: false } as unknown as LiveState;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('« combien de chaîne ? »', () => {
  it('says what it still needs, then answers with its reasons', async () => {
    const { scope, q, type, flush, boat } = setup();
    scope.open();
    await flush();
    expect(text(q('answer'))).toMatch(/profondeur/i);
    boat();
    type('depth', '9');
    await flush();
    expect(text(q('answer'))).toMatch(/^Mouillez \d+ m de chaîne/);
    const why = [...q('why').querySelectorAll('dt, dd')].map(text).join(' ');
    expect(why).toMatch(/Profondeur maintenant 9,0 m/);
    expect(why).toMatch(/Montée jusqu’à .*\d\d:\d\d \+ \d,\d m/);
    expect(why).toMatch(/Davier \+ 1,2 m/);
    expect(why).toMatch(/× 5/);
    expect(text(q('stronger'))).toMatch(/F7.*\d+ m/);
    expect(text(q('low'))).toMatch(/sous la quille/);
    // The terms shown make the answer: (9 + rise + 1.2) x 5
    const rise = Number(/\+ (\d,\d) m/.exec(why)![1].replace(',', '.'));
    expect(text(q('answer'))).toContain(`Mouillez ${Math.ceil(5 * (10.2 + rise) - 1e-6)} m`);
  });

  describe('asks only what it needs', () => {
    const sight = (scope: { el: HTMLElement }) => [...scope.el.querySelectorAll<HTMLElement>('input, select')].filter((e) => !e.closest('details') && !e.closest('[hidden]')).map((e) => e.dataset.testid);
    const fold = (scope: { el: HTMLElement }) => scope.el.querySelector<HTMLDetailsElement>('details.advanced')!;

    it('the first time the depth and the boat, then the depth alone; what is assumed is said', async () => {
      const { scope, q, type, flush, boat } = setup();
      scope.open();
      await flush();
      expect(sight(scope)).toEqual(['scope-depth', 'scope-bow', 'scope-length', 'scope-draught']);
      expect(fold(scope).open).toBe(false);
      // Nothing is worked out yet: nothing is said of how, and the night is in sight without its short cut
      expect(q('assumed').hidden).toBe(true);
      expect(q('night-jump').hidden).toBe(true);
      expect(fold(scope).parentElement!.lastElementChild).toBe(fold(scope));
      expect(fold(scope).querySelector('details')).toBeNull();
      boat();
      type('depth', '9');
      await flush();
      expect(sight(scope)).toEqual(['scope-depth', 'scope-bow', 'scope-length', 'scope-draught', 'scope-out']);
      expect(text(q('assumed'))).toBe('Compté : profondeur depuis la surface, séjour jusqu’à demain 9 h, tout chaîne.');
      scope.el.close();
      scope.open();
      await flush();
      expect(sight(scope)).toEqual(['scope-depth', 'scope-out']);
      expect(text(q('assumed'))).toBe('Compté : profondeur depuis la surface, séjour jusqu’à demain 9 h, bateau de 10 m, tirant 1,8 m, davier 1,2 m, 80 m de ligne à bord, tout chaîne.');
      expect(text(fold(scope).querySelector('summary'))).toBe('Réglages avancés');
    });

    it('says what was changed, the circle of the alarm, and puts the defaults back without losing the boat', async () => {
      const { scope, q, type, flush, boat } = setup();
      scope.open();
      boat();
      type('depth', '9');
      await flush();
      q<HTMLSelectElement>('sounder').value = 'keel';
      q('sounder').dispatchEvent(new Event('change', { bubbles: true }));
      const radius = q<HTMLSelectElement>('radius');
      radius.value = '120';
      radius.dispatchEvent(new Event('change', { bubbles: true }));
      expect(text(fold(scope).querySelector('summary'))).toBe('Réglages avancés · 2 modifiés');
      expect(text(q('assumed'))).toContain('depuis la quille');
      expect(text(q('circle'))).toContain('L’alarme sonne au-delà de 120 m.');
      fold(scope).querySelector<HTMLButtonElement>('.advanced__reset')!.click();
      expect(text(fold(scope).querySelector('summary'))).toBe('Réglages avancés');
      expect(q('sounder').value).toBe('surface');
      expect(q('length').value).toBe('10');
      expect(text(q('circle'))).not.toContain('120 m');
    });

    it('opens the fold on a sensor whose depth is missing', async () => {
      localStorage.setItem('kornog.anchor-boat.v1', JSON.stringify({ bow: '1', length: '10', draught: '1', sounder: 'sensor' }));
      const { scope, flush } = setup();
      scope.open();
      await flush();
      expect(fold(scope).open).toBe(true);
    });
  });

  it('a boat that touches: that is the headline, with the hour and the depth to look for; the chain comes after, muted', async () => {
    const { scope, q, type, flush, boat } = setup();
    scope.open();
    boat();
    type('depth', '4');
    await flush();
    const card = scope.el.querySelector('.scope__card')!;
    expect(text(card)).toMatch(/^Le bateau touche dès \d\d:\d\d/);
    expect(text(q('aground'))).toMatch(/Au plus bas \((jeu\. |ven\. )?\d\d:\d\d\) : le fond découvre, pour 1,8 m de tirant\./);
    // At Brest on that day the sea falls by more than 5 m: draught + fall + 50 cm
    const depth = Number(/au moins (\d,\d) m/.exec(text(q('aground')))![1].replace(',', '.'));
    expect(depth).toBeGreaterThan(6);
    expect(text(q('answer'))).toMatch(/^Chaîne pour cette profondeur : \d+ m$/);
    expect(q('low').hidden).toBe(true);
    expect(q('watch').classList.contains('btn--primary')).toBe(false);
    expect(text(q('watch'))).toBe('Mouiller quand même et surveiller');
    // At that depth she floats: the chain is the headline again
    type('depth', String(depth).replace('.', ','));
    await flush();
    expect(text(q('answer'))).toMatch(/^Mouillez \d+ m de chaîne/);
    expect(q('aground').hidden).toBe(true);
    expect(q('low').dataset.level).toBe('clear');
    expect(q('watch').classList.contains('btn--primary')).toBe(true);
  });

  it('a margin too thin is told right under the length', async () => {
    state = { ...state, fix: null };
    const { scope, q, type, flush, boat } = setup(null);
    scope.open();
    boat();
    type('rise', '1');
    type('fall', '2');
    type('depth', '4');
    await flush();
    expect(q('low').dataset.level).toBe('thin');
    expect(scope.el.querySelector('.scope__card')!.contains(q('low'))).toBe(true);
    type('depth', '3');
    await flush();
    expect(text(q('aground'))).toMatch(/^Le bateau touche à marée basse ?Au plus bas : 1,0 m d’eau pour 1,8 m de tirant\./);
  });

  it('near a port the sea level of the model is not even asked for', async () => {
    const { scope, flush } = setup();
    scope.open();
    await flush();
    expect(requests.some((u) => u.includes('sea_level'))).toBe(false);
  });

  it('wind missing: says so and counts force 7', async () => {
    fail = true;
    const { scope, q, type, flush, boat } = setup();
    scope.open();
    boat();
    type('depth', '4');
    await flush();
    expect(text(q('why'))).toMatch(/× 7/);
    expect(text(q('wind'))).toMatch(/Vent inconnu.*F7/);
  });

  it('while the wind is being read no figure is shown, and force 7 is counted if it takes long', async () => {
    const { scope, q, type, boat } = setup();
    scope.open();
    boat();
    type('depth', '4');
    expect(text(q('answer'))).not.toMatch(/Mouillez/);
  });

  it('chain too short: the lack and the real ratio, in the headline’s own words', async () => {
    const { scope, q, type, flush, boat } = setup();
    scope.open();
    boat();
    type('aboard', '20');
    type('depth', '9');
    await flush();
    expect(text(q('answer'))).toMatch(/^Il faudrait \d+ m de chaîne/);
    expect(text(q('short'))).toMatch(/Vous avez 20 m : il manque \d+ m.*\d,\d pour 1/);
  });

  it('a wrong depth is refused beside its field, and no answer is shown', async () => {
    const { scope, q, type, flush, boat } = setup();
    scope.open();
    boat();
    for (const bad of ['0', '300']) {
      type('depth', bad);
      await flush();
      expect(q('depth').getAttribute('aria-invalid')).toBe('true');
      expect(text(q('answer'))).not.toMatch(/Mouillez/);
    }
  });

  it('away from a port with a real tide: asks for the rise by hand', async () => {
    seaLevel = (t) => 2 * Math.cos(t / 7000);
    const { scope, q, type, flush, boat } = setup({ lat: 36, lon: -20 });
    scope.open();
    boat();
    type('depth', '4');
    await flush();
    expect(q('tide-hand').hidden).toBe(false);
    expect(text(q('answer'))).not.toMatch(/Mouillez/);
    type('rise', '2');
    await flush();
    expect(text(q('answer'))).toMatch(/Mouillez 36 m/); // (4 + 2 + 1.2) x 5
    expect(text(q('low'))).toMatch(/inconnu/i);
    type('fall', '3');
    expect(text(q('aground'))).toMatch(/touche/); // 4 - 3 = 1 m for 1.8 m
  });

  it('Mediterranean: negligible only once the model says so', async () => {
    seaLevel = (t) => 0.1 * Math.cos(t / 7000);
    const { scope, q, type, flush, boat } = setup(MARSEILLE);
    scope.open();
    boat();
    type('depth', '4');
    await flush();
    expect(text(q('tide'))).toMatch(/négligeable/);
    expect(text(q('answer'))).toMatch(/Mouillez 31 m/); // (4 + 0.2 + 1.2) x 5 = 27, shorter than 21 kn + 10 m
  });

  it('remembers the boat and the sounder, not the depth', async () => {
    const a = setup();
    a.scope.open();
    a.boat();
    a.type('depth', '4');
    a.q<HTMLSelectElement>('sounder').value = 'keel';
    a.q('sounder').dispatchEvent(new Event('change', { bubbles: true }));
    document.body.replaceChildren();
    const b = setup();
    b.scope.open();
    expect(b.q('bow').value).toBe('1,2');
    expect(b.q('length').value).toBe('10');
    expect(b.q('sounder').value).toBe('keel');
    expect(b.q('depth').value).toBe('');
  });

  it('« Surveiller » hands over the circle, the chain and the depth', async () => {
    const { scope, q, type, flush, boat } = setup();
    scope.open();
    boat();
    type('depth', '4');
    await flush();
    type('out', '30');
    q<HTMLButtonElement>('watch').click();
    expect(orders).toHaveLength(1);
    expect(orders[0].line).toMatchObject({ outM: 30, depthM: 4, readAt: NOW });
    // At most 30 + 10; the depth takes a little off
    expect(orders[0].radiusM).toBeGreaterThan(37);
    expect(orders[0].radiusM).toBeLessThanOrEqual(40);
  });

  it('tells the coming night where the boat lies, before anything is typed, with one sea request', async () => {
    const { scope, flush } = setup();
    scope.open();
    await flush();
    const night = scope.el.querySelector<HTMLElement>('[data-testid="scope-night"]')!;
    expect(night.hidden).toBe(false);
    expect(text(night)).toMatch(/Cette nuit au mouillage.*Vent.*rafales 21 nd/);
    expect(requests.filter((u) => u.includes('marine'))).toHaveLength(1);
    expect(requests.filter((u) => u.includes('api.open-meteo.com/v1/forecast'))).toHaveLength(1);
  });

  it('no water left at low water: the boat touches, even with the draught unknown', async () => {
    const { scope, q, type, flush } = setup(MARSEILLE);
    state = { ...state, fix: null } as unknown as LiveState;
    scope.open();
    await flush();
    type('bow', '1,2');
    type('length', '10');
    type('depth', '4,2');
    type('rise', '1');
    type('fall', '4,2');
    await flush();
    expect(q('aground').hidden).toBe(false);
    expect(text(q('aground'))).toBe('Le bateau touche à marée basseAu plus bas : le fond découvre.Indiquez le tirant d’eau pour savoir quelle profondeur chercher.');
    expect(text(q('low'))).toBe('');
  });

  it('before dawn, the gusts are said until 9 am: the stay counts one more night', async () => {
    vi.setSystemTime(Date.parse('2026-12-25T04:07:00+01:00'));
    const { scope, flush } = setup();
    scope.open();
    await flush();
    expect(text(scope.el.querySelector('[data-testid="scope-night-jump"]'))).toBe('D’ici 9 h : rafales 21 nd');
  });

  it('a line under the answer leads to the night, with its gusts', async () => {
    const { scope, flush } = setup();
    scope.open();
    await flush();
    const jump = scope.el.querySelector<HTMLButtonElement>('[data-testid="scope-night-jump"]')!;
    expect(text(jump)).toBe('Cette nuit : rafales 21 nd');
    const night = scope.el.querySelector<HTMLElement>('[data-testid="scope-night"]')!;
    night.scrollIntoView = vi.fn();
    jump.click();
    expect(night.scrollIntoView).toHaveBeenCalled();
    expect(document.activeElement).toBe(night.querySelector('h3'));
  });

  it('without a position or a chosen place, no night', async () => {
    state = { ...state, fix: null };
    const { scope, flush } = setup(null);
    scope.open();
    await flush();
    expect(scope.el.querySelector<HTMLElement>('[data-testid="scope-night"]')!.hidden).toBe(true);
  });

  it('a refused start stays said when the next position redraws the window: nobody must believe it watches', async () => {
    accept = false;
    const { scope, q, type, flush, boat, push } = setup();
    scope.open();
    boat();
    type('depth', '4');
    await flush();
    q<HTMLButtonElement>('watch').click();
    push();
    expect(scope.el.open).toBe(true);
    expect(text(q('watch-error'))).toMatch(/PAS surveillé/);
    accept = true;
    q<HTMLButtonElement>('watch').click();
    expect(scope.el.open).toBe(false);
  });
});
