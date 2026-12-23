import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { LivePosition } from '../../src/tools/position';
import { newMark } from '../../src/race/course';
import { fromLocal, MS_PER_KN, polar } from '../../src/race/plane';
import { emptyRace, RACE_KEY, type RaceData } from '../../src/race/store';
import { clockTime, stepper } from '../../src/race/ui-parts';
import { mountRace, type Race } from '../../src/race/ui-race';

/** What the sailor reads: the module without a map, a scripted GPS, a forecast that swings. */
const NOW = Date.UTC(2026, 6, 14, 12, 0, 0);
const HOUR = 3_600_000;
const O = { lat: 47.55, lon: -3 };
const at = (x: number, y: number) => fromLocal(O, { x, y });
const SWING = [281, 318, 320, 312, 297];
const line = { pin: { ...at(-100, 0), acc: 3, at: NOW, by: 'gps' as const }, committee: { ...at(100, 0), acc: 3, at: NOW, by: 'gps' as const } };
const wind = { twd: 0, twsKn: 12, sigma: 5, source: 'manual' as const, at: NOW };
const course = { name: '', marks: [newMark('windward', at(0, 1480)), newMark('leeward', at(0, 100)), { ...newMark('finish'), at: at(-100, 0), at2: at(100, 0) }] };
const racing = { line, wind, log: [{ t: NOW, twd: 0, twsKn: 12, source: 'manual' as const }], course, timer: { sequence: '5410' as const, freeMin: 5, gunAt: NOW - 60_000 } };

let current: Race | null = null;
function mount(stored: Partial<RaceData> = {}) {
  localStorage.setItem(RACE_KEY, JSON.stringify({ ...emptyRace(), ...stored }));
  const watches = new Map<number, PositionCallback>();
  let id = 0;
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: () => undefined, watchPosition: (ok: PositionCallback) => (watches.set(++id, ok), id), clearWatch: (i: number) => watches.delete(i) } });
  const time = Array.from({ length: 96 }, (_, i) => NOW / 1000 + (i - 24) * 3600);
  const client = {
    get: async (url: string) => {
      if (url.includes('ocean_current')) return { data: Array.from({ length: 4 }, () => ({ hourly: { time, ocean_current_velocity: time.map(() => 1), ocean_current_direction: time.map(() => 90) } })), stale: false, fetchedAt: Date.now() };
      const hourly: Record<string, number[]> = { time };
      for (const m of ['icon_seamless', 'ecmwf_ifs', 'gfs_global']) Object.assign(hourly, { [`wind_speed_10m_${m}`]: time.map(() => 14), [`wind_direction_10m_${m}`]: time.map((_, i) => SWING[i % 5]), [`wind_gusts_10m_${m}`]: time.map(() => 18) });
      return { data: { hourly }, stale: false, fetchedAt: Date.now() };
    }
  };
  const ctx = { store: { get: () => ({ ...O }), update: () => undefined }, settings: { reducedMotion: () => true }, client, notices: { show: () => undefined, dismiss: () => undefined }, loading: { begin: () => undefined, end: () => undefined }, announce: () => undefined, activeTool: null, map: null } as unknown as AppContext;
  const race = (current = mountRace(ctx, new LivePosition(ctx, null), null));
  const $ = (testId: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)].at(-1)!;
  const boat = { x: 0, y: 100 };
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const go = async (cog: number, kn: number, s: number, deaf = false) => {
    const v = polar(cog, kn * MS_PER_KN);
    for (let i = 0; i < s; i++) {
      await pass(1000);
      boat.x += v.x;
      boat.y += v.y;
      const p = at(boat.x, boat.y);
      if (!deaf) for (const ok of [...watches.values()]) ok({ timestamp: Date.now(), coords: { latitude: p.lat, longitude: p.lon, accuracy: 4, speed: kn * MS_PER_KN, heading: kn > 0 ? cog : null } } as GeolocationPosition);
    }
    await pass(300);
  };
  const data = (): RaceData => JSON.parse(localStorage.getItem(RACE_KEY)!) as RaceData;
  /** The text on screen, without what is hidden. */
  const seen = () => {
    const read = (n: Node): string => (n instanceof HTMLElement && n.hidden ? '' : n.nodeType === Node.TEXT_NODE ? (n.textContent ?? '') : [...n.childNodes].map(read).join(' '));
    return read($('race')).replace(/\s+/g, ' ');
  };
  return { race, $, click: (t: string) => $(t).click(), boat, go, pass, data, seen };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  localStorage.clear();
});
afterEach(() => {
  current?.close();
  current = null;
  vi.clearAllTimers();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('advice on the leg', () => {
  it('says she sails lower than the polar, not that the wind heads her', async () => {
    const p = mount(racing);
    p.race.open();
    await p.go(309, 6, 40);
    expect(p.$('race-shift').textContent).toMatch(/^Cap \d+° plus bas que la polaire/);
    expect(p.seen()).not.toContain('Refus');
  });

  it('a big header gives both readings, a big lift stays plain', async () => {
    const p = mount({ ...racing, tackAngle: 90 });
    p.race.open();
    await p.go(295, 6, 20);
    expect(p.$('race-shift').hidden).toBe(false);
    expect(p.$('race-shift').textContent).toMatch(/^Refus de 20°, ou vous abattez/);
    expect(p.$('race-shift').dataset.tone).toBe('warn');
    await p.go(335, 6, 20);
    expect(p.$('race-shift').textContent).toMatch(/^Adonne de 20°/);
  });

  it('names the speed the layline is counted at', async () => {
    const p = mount(racing);
    p.race.open();
    await p.go(315, 6, 4);
    const sub = () => p.$('race-layline').parentElement!.nextElementSibling!.textContent;
    expect(sub()).toContain('à la vitesse cible');
    await p.go(315, 6, 20);
    expect(sub()).not.toContain('cible');
  });
});

describe('what must not be missed, on every screen', () => {
  it('over at the gun', async () => {
    const p = mount({ ...racing, atGun: { distM: -20, sigmaM: 5, back: false } });
    p.race.open();
    await p.go(0, 5, 3);
    for (const tab of ['course', 'leg', 'wind', 'review', 'start']) {
      p.click(`race-tab-${tab}`);
      expect(p.seen()).toContain('Au-dessus au coup de canon');
    }
    p.click('race-tab-leg');
    p.boat.y = 10;
    await p.go(180, 5, 12);
    expect(p.seen()).not.toContain('Au-dessus');
  });

  it('start line missed: told, and put away in one touch', async () => {
    const p = mount(racing);
    p.boat.x = -160;
    p.boat.y = -30;
    p.race.open();
    await p.go(0, 6, 25);
    p.click('race-tab-leg');
    expect(p.seen()).toContain('Ligne non coupée');
    p.click('race-missed-line-ok');
    expect(p.seen()).not.toContain('Ligne non coupée');
    expect(p.data().missedLine).toBe('dismissed');
  });

  it('mark passed without GPS: one touch to count it', async () => {
    const p = mount(racing);
    Object.assign(p.boat, { x: 110, y: 1370 });
    p.race.open();
    await p.go(315, 6, 10);
    await p.go(315, 6, 35, true);
    await p.go(210, 6, 25, true);
    await p.go(210, 6, 15);
    p.click('race-tab-start');
    expect(p.seen()).toContain('Marque passée ?');
    p.click('race-passed-yes');
    expect(p.data().leg).toBe(1);
    expect(p.seen()).not.toContain('Marque passée ?');
  });
});

describe('start screen', () => {
  it('a stopped boat is stopped, not heading away', async () => {
    const p = mount({ line, wind, timer: { sequence: '5410', freeMin: 5, gunAt: NOW + 200_000 } });
    p.boat.y = -80;
    p.race.open();
    await p.go(0, 0, 4);
    expect(p.$('race-verdict').textContent).toBe('À l’arrêt');
    await p.go(180, 5, 4);
    expect(p.$('race-verdict').textContent).toBe('Cap hors de la ligne');
  });

  it('the clock says how long it is, so that it always fits', async () => {
    const p = mount({ ...racing, timer: { sequence: '5410', freeMin: 5, gunAt: NOW - 3_700_000 } });
    p.race.open();
    p.click('race-tab-start');
    await p.pass(300);
    expect(p.$('race-clock').textContent).toMatch(/^\+1:01:4/);
    expect(p.$('race-clock').dataset.size).toBe('hours');
  });
});

describe('before the race', () => {
  it('the start screen leads to the briefing, first on its screen', async () => {
    const p = mount({ line });
    p.race.open();
    p.click('race-prepare');
    await p.pass(100);
    expect(p.$('race-tab-wind').getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.race-view--wind h3')!.textContent).toBe('Avant le départ');
  });

  it('goes back below the wind once the clock runs', async () => {
    const p = mount(racing);
    p.race.open();
    p.click('race-tab-wind');
    expect(document.querySelector('.race-view--wind h3')!.textContent).toBe('Vent sur le parcours');
  });

  it('« demain » plans the start for tomorrow, and wind and current say what time they are for', async () => {
    const p = mount({ line });
    p.race.open();
    p.click('race-tab-wind');
    await p.pass(100);
    p.click('race-tomorrow');
    await p.pass(1000);
    const eleven = new Date(NOW + 24 * HOUR).setHours(11, 0, 0, 0);
    expect(p.$('race-start-at').textContent).toBe(`mer. ${clockTime(eleven)}`);
    expect(p.seen()).toContain(`Direction : prévision pour mer. ${clockTime(eleven)}.`);
    expect(p.$('race-current').textContent).toContain(`prévu pour mer. ${clockTime(eleven)}`);
    // Another touch does not go to the day after
    p.click('race-tomorrow');
    expect(p.$('race-start-at').textContent).toBe(`mer. ${clockTime(eleven)}`);
  });

  it('the table shows how far each model swings inside the window', async () => {
    const p = mount({ line });
    p.race.open();
    p.click('race-tab-wind');
    await p.pass(100);
    const more = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Durée de course prévue : plus 1')!;
    for (let i = 0; i < 3; i++) more.click();
    await p.pass(1000);
    const table = document.querySelector('.race-fold .race-table')!.textContent!;
    expect(table).toContain('Extrêmes');
    expect(table).toContain('281° à 320°');
    expect(p.$('race-briefing').textContent).toContain('jusqu’à 39°');
  });
});

it('fine steps are written with their decimals', () => {
  const texts = (step: number, bigStep: number) => [...stepper({ label: 'x', get: () => 1, set: () => undefined, step, bigStep, format: String }).el.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-label')]);
  expect(texts(0.1, 1)).toEqual([['−1', 'x : moins 1'], ['−0,1', 'x : moins 0,1'], ['+0,1', 'x : plus 0,1'], ['+1', 'x : plus 1']]);
  expect(texts(0.05, 1)[1]).toEqual(['−0,05', 'x : moins 0,05']);
});
