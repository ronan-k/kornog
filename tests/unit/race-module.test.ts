import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { LivePosition } from '../../src/tools/position';
import { newMark } from '../../src/race/course';
import { distanceM, fromLocal, offset } from '../../src/race/plane';
import { bearing } from '../../src/tools/geo';
import { toGpx, type TrackPoint } from '../../src/tools/logbook';
import { decodeCourse, encodeCourse } from '../../src/race/link';
import { emptyRace, loadCourses, RACE_KEY, TRACK_KEY, type RaceData } from '../../src/race/store';
import { SignalSound } from '../../src/race/ui-sound';
import { clockTime } from '../../src/race/ui-parts';
import { mountRace, type Race } from '../../src/race/ui-race';

const NOW = Date.UTC(2026, 6, 14, 12, 0, 0);
const HOUR = 3_600_000;
const O = { lat: 47.55, lon: -3 };
const at = (x: number, y: number) => fromLocal(O, { x, y });

/** Fills a field as a sailor does. */
const type = (el: HTMLElement, v: string) => {
  (el as HTMLInputElement).value = v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
};

/** Wind direction of every model, by UNIX second. */
let blows = (_t: number) => 230;

/** The module on a phone without a map: real position module, scripted GPS, screen lock and network. */
function phone(stored: Partial<RaceData> = {}) {
  localStorage.setItem(RACE_KEY, JSON.stringify({ ...emptyRace(), ...stored }));
  const watches = new Map<number, PositionCallback>();
  let id = 0;
  let locks = 0;
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: () => undefined, watchPosition: (ok: PositionCallback) => (watches.set(++id, ok), id), clearWatch: (i: number) => watches.delete(i) } });
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: async () => {
        locks++;
        return { addEventListener: () => undefined, release: async () => void locks-- };
      }
    }
  });
  const urls: string[] = [];
  const shown: unknown[] = [];
  const midnight = Math.floor(NOW / (24 * HOUR)) * 24 * HOUR;
  const time = Array.from({ length: 72 }, (_, i) => midnight / 1000 + (i - 24) * 3600);
  const client = {
    get: async (url: string) => {
      urls.push(url);
      // Current: slack at noon, one more knot each hour, to the east
      if (url.includes('ocean_current')) return { data: Array.from({ length: 4 }, () => ({ hourly: { time, ocean_current_velocity: time.map((t) => Math.max(0, (t * 1000 - NOW) / HOUR)), ocean_current_direction: time.map(() => 90) } })), stale: false, fetchedAt: Date.now() };
      const hourly: Record<string, number[]> = { time };
      for (const m of ['icon_seamless', 'ecmwf_ifs', 'gfs_global']) Object.assign(hourly, { [`wind_speed_10m_${m}`]: time.map(() => 14), [`wind_direction_10m_${m}`]: time.map(blows), [`wind_gusts_10m_${m}`]: time.map(() => 18) });
      return { data: { hourly }, stale: false, fetchedAt: Date.now() };
    }
  };
  const ctx = {
    store: { get: () => ({ ...O }), update: () => undefined },
    settings: { reducedMotion: () => true },
    client,
    notices: { show: (n: unknown) => void shown.push(n), dismiss: () => undefined },
    loading: { begin: () => undefined, end: () => undefined },
    announce: () => undefined,
    activeTool: null,
    map: null
  } as unknown as AppContext;
  const live = new LivePosition(ctx, null);
  const race: Race = mountRace(ctx, live, null);
  const $ = (testId: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)].at(-1)!;
  /** A click without a pointer: buttons to hold act at once. */
  const click = (testId: string) => $(testId).click();
  const gps = (x: number, y: number, kn = 0, heading: number | null = null) => {
    const p = at(x, y);
    for (const ok of [...watches.values()]) ok({ timestamp: Date.now(), coords: { latitude: p.lat, longitude: p.lon, accuracy: 4, speed: kn * 0.514444, heading } } as GeolocationPosition);
  };
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const data = (): RaceData => JSON.parse(localStorage.getItem(RACE_KEY)!) as RaceData;
  return { race, live, urls, shown, $, click, gps, pass, data, watches: () => watches.size, locks: () => locks };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  localStorage.clear();
});
let current: Race | null = null;
const mount = (stored?: Partial<RaceData>) => {
  const p = phone(stored);
  current = p.race;
  return p;
};
afterEach(() => {
  current?.close();
  current = null;
  vi.clearAllTimers();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const line = { pin: { ...at(-60, 0), acc: 3, at: NOW, by: 'gps' as const }, committee: { ...at(60, 0), acc: 3, at: NOW, by: 'gps' as const } };

describe('what is said when the countdown starts', () => {
  const said = () => document.querySelector('.race-toast')!.textContent;
  it.each([[1, '1 minute'], [5, '5 minutes']])('%i: one minute is singular', async (freeMin, words) => {
    const p = mount({ line, timer: { sequence: 'free', freeMin, gunAt: null } });
    p.race.open();
    await p.pass(10);
    p.click('race-go');
    expect(said()).toBe(`Compte à rebours lancé, ${words}.`);
    p.click('race-sync');
    expect(said()).toBe(`Calé à ${words}.`);
  });
});

describe('GPS and screen lock taken by the module', () => {
  it('are given back after a race left and joined again', async () => {
    const p = mount({ line });
    p.race.open();
    await p.pass(10);
    expect([p.watches(), p.locks()]).toEqual([1, 1]);
    p.click('race-go');
    p.race.close();
    await p.pass(1000);
    expect([p.watches(), p.locks()]).toEqual([1, 1]);
    p.race.open();
    await p.pass(5 * 60_000 + 1000);
    p.click('race-tab-start');
    p.click('race-finish');
    p.race.close();
    await p.pass(10);
    expect([p.watches(), p.locks()]).toEqual([0, 0]);
  });

  it('are given back when the race ends with the module closed', async () => {
    const finish = { ...newMark('finish'), at: at(-60, 0), at2: at(60, 0) };
    const p = mount({ line, course: { name: '', marks: [finish] }, timer: { sequence: '5410', freeMin: 5, gunAt: NOW - 600_000 }, startedAt: NOW - 590_000 });
    p.race.open();
    await p.pass(10);
    p.race.close();
    expect(p.watches()).toBe(1);
    for (const y of [-6, -3, 0, 3, 6, 9]) {
      p.gps(0, y, 6, 0);
      await p.pass(1000);
    }
    expect(p.data().finishedAt).not.toBeNull();
    expect([p.watches(), p.locks()]).toEqual([0, 0]);
  });

  it('stay when they were the sailor’s own, even taken during the race', async () => {
    const p = mount({ line });
    p.live.start();
    p.race.open();
    await p.pass(10);
    p.race.close();
    expect(p.watches()).toBe(1);
    p.live.stop();
    p.race.open();
    await p.pass(10);
    p.click('race-go');
    p.race.close();
    p.live.stop();
    p.live.start();
    p.race.open();
    await p.pass(10);
    p.click('race-cancel');
    p.race.close();
    await p.pass(10);
    expect(p.watches()).toBe(1);
    expect(p.locks()).toBe(0);
  });
});

it('the current of the laylines follows the tide during the race', async () => {
  const p = mount({ line, course: { name: '', marks: [newMark('windward', at(0, 1500))] } });
  p.race.open();
  p.gps(0, -50);
  await p.pass(2000);
  expect(p.data().current).toMatchObject({ source: 'forecast' });
  p.click('race-go');
  p.click('race-tab-leg');
  await p.pass(90 * 60_000);
  expect(p.data().current!.kn).toBeGreaterThan(1.35);
  expect(p.data().current!.kn).toBeLessThan(1.6);
});

describe('hours the forecast is asked for', () => {
  const yesterday = { line, timer: { sequence: '5410' as const, freeMin: 5, gunAt: NOW - 24 * HOUR }, finishedAt: NOW - 22 * HOUR };

  it('are not those of a race finished the day before', async () => {
    const p = mount(yesterday);
    p.race.open();
    p.click('race-tab-wind');
    await p.pass(100);
    expect(p.urls[0]).not.toContain('past_days');
    expect(p.$('race-start-at').textContent).toBe(clockTime(NOW));
  });

  it('are from now on when the race outlasts the time planned for it', async () => {
    const p = mount({ line, timer: { sequence: '5410', freeMin: 5, gunAt: NOW - 3 * HOUR } });
    p.race.open();
    p.click('race-tab-wind');
    await p.pass(100);
    expect(p.$('race-start-at').textContent).toBe(clockTime(NOW));
  });
});

it('a new race takes the forecast already loaded for its wind', async () => {
  vi.setSystemTime(NOW + 60_000);
  const p = mount({ line, wind: { twd: 20, twsKn: 10, sigma: 4, source: 'manual', at: NOW } });
  p.race.open();
  await p.pass(100);
  expect(p.data().wind).toMatchObject({ twd: 20 });
  p.click('race-tab-review');
  p.click('race-new');
  expect(p.data().wind).toBeNull();
  p.click('race-tab-start');
  await p.pass(100);
  expect(p.data().wind).toMatchObject({ source: 'forecast' });
  expect(p.data().wind!.twd).toBeCloseTo(230, 0);
});

it('says that the track is full, even on a phone that cannot keep its screen on', async () => {
  const gunAt = NOW - 9 * HOUR;
  localStorage.setItem(TRACK_KEY, JSON.stringify(Array.from({ length: 30_000 }, (_, i) => [47, -3, gunAt + i * 1000])));
  const p = mount({ line, timer: { sequence: '5410', freeMin: 5, gunAt } });
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: () => Promise.reject(new Error('refused')) } });
  p.race.open();
  await p.pass(10);
  p.gps(0, -50, 5, 0);
  expect(document.querySelector('.race-warning')!.textContent).toContain('Trace pleine');
});

describe('signals', () => {
  /** A sound output that the phone can take away and give back. */
  function output() {
    const waiting: (() => void)[] = [];
    const a = { state: 'suspended', currentTime: 0, destination: {}, beeps: 0 };
    const node = { connect: () => node, frequency: { value: 0 }, gain: { setValueAtTime: () => undefined, setTargetAtTime: () => undefined }, start: () => void a.beeps++, stop: () => undefined };
    vi.stubGlobal(
      'AudioContext',
      class {
        get state() {
          return a.state;
        }
        currentTime = 0;
        destination = {};
        createOscillator = () => node;
        createGain = () => node;
        resume = () => (a.state === 'running' ? Promise.resolve() : new Promise<void>((ok) => waiting.push(ok)));
      }
    );
    const back = async () => {
      a.state = 'running';
      waiting.splice(0).forEach((ok) => ok());
      await vi.advanceTimersByTimeAsync(0);
    };
    return { a, back };
  }
  const on = { sound: true, vibrate: false };
  afterEach(() => vi.unstubAllGlobals());

  it('missed during a call stay silent when the sound comes back', async () => {
    const { a, back } = output();
    const s = new SignalSound();
    s.unlock();
    await back();
    a.state = 'interrupted';
    for (let i = 0; i < 5; i++) {
      s.play('tick', on);
      await vi.advanceTimersByTimeAsync(1000);
    }
    await back();
    expect(a.beeps).toBe(0);
    s.play('gun', on);
    expect(a.beeps).toBe(1);
  });

  it('the first one sounds although the output is only waking up', async () => {
    const { a, back } = output();
    const s = new SignalSound();
    s.unlock();
    s.play('signal', on);
    await vi.advanceTimersByTimeAsync(100);
    await back();
    expect(a.beeps).toBe(1);
  });
});

describe('a course laid before the line is taken', () => {
  it('starts from the boat, across the forecast wind, and leaves the line to be taken', async () => {
    const p = mount();
    p.race.open();
    await p.pass(10);
    p.gps(500, 0);
    await p.pass(2000);
    p.click('race-template-banane');
    await p.pass(1000);
    const marks = p.data().course.marks;
    expect(marks.length).toBeGreaterThan(1);
    // Wind from 230°: the first mark lies south-west of the boat, 0.8 NM away
    const boat = at(500, 0);
    expect(distanceM(boat, marks[0].at!)).toBeCloseTo(0.8 * 1852, -1);
    expect(bearing(boat, marks[0].at!)).toBeCloseTo(230, 0);
    expect(p.data().line).toMatchObject({ pin: null, committee: null });
    expect(document.body.textContent).toContain('Ligne pas encore relevée');
  });
});

describe('labels that keep the readings honest', () => {
  it('says that VMG and target are through the water when a current is known, and that the speed is over ground', async () => {
    const p = mount({ line, current: { kn: 1, to: 90, source: 'manual' }, wind: { twd: 0, twsKn: 12, sigma: 5, source: 'manual', at: NOW }, course: { name: 'x', marks: [{ ...newMark('windward'), at: at(0, 1500) }] } });
    p.race.open();
    await p.pass(10);
    p.click('race-tab-leg');
    for (let i = 0; i < 8; i++) {
      p.gps(i * 2, i * 2, 5, 45);
      await p.pass(1000);
    }
    expect(p.$('race-vmg').parentElement!.parentElement!.textContent).toMatch(/VMG\d.*cible \d,\d sur l’eau/);
    expect(document.body.textContent).toContain('Vitesse fond');
  });
  it('offers to clear wind readings only when there are some', async () => {
    const p = mount({ line });
    p.race.open();
    await p.pass(10);
    p.click('race-tab-wind');
    expect(p.$('race-clear-log').hidden).toBe(true);
    p.race.close();
    current = null;
    document.body.replaceChildren();
    const log = [230, 238].map((twd, i) => ({ t: NOW - (2 - i) * 60_000, twd, twsKn: 12, source: 'manual' as const }));
    const q = mount({ line, log });
    q.race.open();
    await q.pass(10);
    q.click('race-tab-wind');
    expect(q.$('race-clear-log').hidden).toBe(false);
  });
  it('questions a line laid along the wind, and names the end the boat has passed', async () => {
    const p = mount({ line, wind: { twd: 85, twsKn: 12, sigma: 5, source: 'manual', at: NOW } });
    p.race.open();
    await p.pass(10);
    expect(document.body.textContent).toContain('vérifiez les deux bouts, ou le vent');
    const flag = document.querySelector('.race-flag--class')!;
    expect(flag.getAttribute('aria-hidden')).toBe('true');
    p.click('race-go');
    for (let i = 0; i < 6; i++) {
      p.gps(100 + i, 0, 2, 90);
      await p.pass(1000);
    }
    expect(document.body.textContent).toContain('Hors de la ligne, après le comité');
    expect(flag.getAttribute('aria-hidden')).toBe('false');
  });
  it('turns the phone’s own bars black at night, and gives their colour back', async () => {
    const meta = document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'theme-color', content: '#12354e' }));
    const p = mount({ line });
    p.race.open();
    await p.pass(10);
    p.click('race-night');
    expect(meta.content).toBe('#000000');
    p.race.close();
    expect(meta.content).toBe('#12354e');
    meta.remove();
  });
});

describe('a line whose ends look swapped', () => {
  const wind = { twd: 180, twsKn: 12, sigma: 5, source: 'manual' as const, at: NOW };
  it('is said, and one touch puts them right', async () => {
    const p = mount({ line, wind });
    p.race.open();
    await p.pass(300);
    expect(p.$('race-swapped').hidden).toBe(false);
    expect(p.$('race-swapped').textContent).toContain('la bouée est à droite');
    p.click('race-swap');
    await p.pass(300);
    expect(p.$('race-swapped').hidden).toBe(true);
    expect(p.data().line.pin!.lon).toBeCloseTo(line.committee.lon, 6);
  });
  it('is not said again once the sailor has said it is right', async () => {
    const p = mount({ line, wind });
    p.race.open();
    await p.pass(300);
    p.click('race-swap-no');
    await p.pass(1000);
    expect(p.$('race-swapped').hidden).toBe(true);
    expect(p.data().line.pin!.lon).toBeCloseTo(line.pin.lon, 6);
  });
});

it('the briefing gives the direction hour by hour', async () => {
  const p = mount({ line });
  p.race.open();
  p.click('race-tab-wind');
  await p.pass(100);
  const rows = [...p.$('race-brief-hours').querySelectorAll('tbody tr')].map((r) => r.textContent);
  expect(rows).toHaveLength(3);
  expect(rows[1]).toContain(clockTime(NOW + HOUR));
  expect(rows[1]).toContain('230°');
});

describe('a start announced for an hour', () => {
  const wind = { twd: 230, twsKn: 12, sigma: 5, source: 'manual' as const, at: NOW };
  const hhmm = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`;

  it('is typed once, kept through a reload, and counted down to in one touch', async () => {
    const p = mount({ wind });
    p.race.open();
    type(p.$('race-hour'), hhmm(NOW + 2 * HOUR));
    await p.pass(100);
    expect(p.data().plannedAt).toBe(NOW + 2 * HOUR);
    p.race.close();
    document.body.replaceChildren();
    const q = mount(p.data());
    q.race.open();
    await q.pass(100);
    expect((q.$('race-hour') as HTMLInputElement).value).toBe(hhmm(NOW + 2 * HOUR));
    q.click('race-count-to');
    expect(q.data().timer.gunAt).toBe(NOW + 2 * HOUR);
    await q.pass(1000);
    expect(q.$('race-clock').textContent).toBe('1:59:59');
  });

  it('already past today is for tomorrow', async () => {
    const p = mount({ wind });
    p.race.open();
    type(p.$('race-hour'), hhmm(NOW - HOUR));
    expect(p.data().plannedAt).toBe(NOW + 23 * HOUR);
  });

  it('leaves the GPS and the battery alone until ten minutes before', async () => {
    const p = mount({ wind });
    p.race.open();
    await p.pass(10);
    type(p.$('race-hour'), hhmm(NOW + HOUR));
    p.click('race-count-to');
    p.race.close();
    await p.pass(1000);
    expect([p.watches(), p.locks()]).toEqual([0, 0]);
    await p.pass(51 * 60_000);
    expect([p.watches(), p.locks()]).toEqual([1, 1]);
    p.gps(0, -50, 3, 0);
    p.race.open();
    p.click('race-cancel');
    p.race.close();
    await p.pass(10);
    expect([p.watches(), p.locks()]).toEqual([0, 0]);
  });
});

describe('what is ready is seen on the first screen', () => {
  it('wind, course and boat, each leading to its own screen', async () => {
    const p = mount({ wind: { twd: 230, twsKn: 12, sigma: 5, source: 'manual', at: NOW }, course: { name: 'banane', marks: [newMark('windward', at(0, 1000)), newMark('finish')] } });
    p.race.open();
    await p.pass(300);
    expect(p.$('race-prepare').textContent).toContain('230°');
    expect(p.$('race-ready-course').textContent).toContain('1 marque à placer');
    expect(p.$('race-ready-boat').textContent).toMatch(/Bateau.+/);
    p.click('race-ready-course');
    expect(p.$('race-tab-course').getAttribute('aria-selected')).toBe('true');
  });
});

it('a standard course laid before the line is laid again on it in one touch', async () => {
  const p = mount({ wind: { twd: 0, twsKn: 12, sigma: 5, source: 'manual', at: NOW } });
  p.race.open();
  p.gps(900, -400);
  await p.pass(300);
  p.click('race-template-banane');
  expect(p.$('race-relay').hidden).toBe(true);
  p.gps(-60, 0);
  p.click('race-ping-pin');
  await p.pass(1000);
  p.gps(60, 0);
  p.click('race-ping-committee');
  await p.pass(300);
  expect(p.$('race-relay').hidden).toBe(false);
  p.click('race-relay-go');
  await p.pass(300);
  const marks = p.data().course.marks;
  expect(distanceM(marks[0].at!, at(0, 0.8 * 1852))).toBeLessThan(5);
  expect(distanceM(marks.at(-1)!.at!, at(-60, 0))).toBeLessThan(2);
  expect(p.$('race-relay').hidden).toBe(true);
});

it('once the line is crossed the leg comes up by itself, and the review at the finish', async () => {
  const finish = { ...newMark('finish'), at: at(-60, 0), at2: at(60, 0) };
  const p = mount({ line, wind: { twd: 0, twsKn: 12, sigma: 5, source: 'manual', at: NOW }, course: { name: '', marks: [newMark('windward', at(0, 300)), finish] }, timer: { sequence: '5410', freeMin: 5, gunAt: NOW + 3000 } });
  p.race.open();
  expect(p.$('race-tab-start').getAttribute('aria-selected')).toBe('true');
  for (let y = -20; y < 40; y += 3) {
    p.gps(0, y, 6, 0);
    await p.pass(1000);
  }
  expect(p.$('race-tab-leg').getAttribute('aria-selected')).toBe('true');
  p.click('race-tab-start');
  p.click('race-finish');
  await p.pass(300);
  expect(p.$('race-tab-review').getAttribute('aria-selected')).toBe('true');
});

describe('a course received in a link', () => {
  const sent = { name: 'Banane du samedi', notes: '<b>VHF 72</b>', sequence: '3210' as const, startAt: NOW + 2 * HOUR, line: { pin: at(-60, 0), committee: at(60, 0) }, marks: [{ ...newMark('windward', at(0, 1500)), side: 'starboard' as const }, newMark('leeward', at(0, 100))], writtenAt: NOW - HOUR, rev: 2 };
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  });
  afterEach(() => history.replaceState(null, '', '/'));
  const openWith = async (code: string, stored?: Partial<RaceData>) => {
    history.replaceState(null, '', `/?c=1,2,3#regate=${code}`);
    const p = mount(stored);
    await p.pass(100);
    return p;
  };

  it('is shown to be checked, then opens ready to start; the course it replaces is kept', async () => {
    const p = await openWith(encodeCourse(sent), { course: { name: 'À moi', marks: [newMark('waypoint', at(5, 5))] } });
    const box = p.$('race-received');
    expect((box as HTMLDialogElement).open).toBe(true);
    expect(box.textContent).toContain('Banane du samedi');
    expect(box.textContent).toContain('Version 2');
    expect(box.textContent).toContain('Bouée au vent, à laisser à tribord');
    expect(box.textContent).toContain('Vérifiez avec les instructions de course');
    // Text, never markup
    expect(p.$('race-received-notes').textContent).toBe('<b>VHF 72</b>');
    // Nothing changes before the sailor says so, and the address no longer holds it
    expect(p.data().course.name).toBe('À moi');
    expect(location.hash).toBe('');
    expect(location.search).toBe('?c=1,2,3');
    p.click('race-received-take');
    await p.pass(300);
    expect(p.data()).toMatchObject({ plannedAt: NOW + 2 * HOUR, notes: '<b>VHF 72</b>', leg: 0, timer: { sequence: '3210', gunAt: null } });
    expect(p.data().course.marks.map((m) => m.side)).toEqual(['starboard', 'port']);
    expect(p.$('race-length').textContent).toBe('120');
    expect(p.$('race-count-to').textContent).toContain(clockTime(NOW + 2 * HOUR));
    expect(loadCourses(localStorage).map((c) => c.name)).toEqual(['À moi']);
  });

  it('Escape closes the window and leaves the race on screen', async () => {
    const p = await openWith(encodeCourse(sent));
    p.$('race-received-take').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector<HTMLElement>('.race')!.hidden).toBe(false);
  });

  it('never replaces a race under way', async () => {
    const p = await openWith(encodeCourse(sent), { line, timer: { sequence: '5410', freeMin: 5, gunAt: NOW + 60_000 } });
    expect(p.$('race-received').textContent).toContain('Une régate est en cours');
    expect(p.$('race-received').querySelector('[data-testid="race-received-take"]')).toBeNull();
  });

  it('damaged, it is said and nothing opens', async () => {
    const p = await openWith(encodeCourse(sent).slice(0, 20));
    expect(document.querySelector<HTMLElement>('.race')!.hidden).toBe(true);
    expect(p.shown).toEqual([expect.objectContaining({ kind: 'error', text: expect.stringContaining('incomplet') })]);
    expect(p.data().course.marks).toEqual([]);
  });

  it('sent again unchanged it keeps its version, changed it is the next one; not during the race', async () => {
    const p = await openWith(encodeCourse(sent));
    p.click('race-received-take');
    const links: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x: string) => void links.push(x) } });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    p.click('race-tab-course');
    const sendIt = async () => {
      p.click('race-share-link');
      await p.pass(10);
      const r = decodeCourse(new URL(links.at(-1)!).hash.split('=')[1]);
      if (!r.ok) throw new Error(r.error);
      return r.course;
    };
    expect((await sendIt()).rev).toBe(2);
    const notes = p.$('race-notes') as HTMLTextAreaElement;
    notes.value = 'VHF 77';
    notes.dispatchEvent(new Event('change'));
    expect(await sendIt()).toMatchObject({ rev: 3, notes: 'VHF 77', writtenAt: NOW });
    p.click('race-go');
    p.click('race-tab-course');
    expect((p.$('race-share-link') as HTMLButtonElement).disabled).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('several boats after the race', () => {
  const start = NOW - HOUR;
  const track = (late: number, x = 0): TrackPoint[] => Array.from({ length: 201 }, (_, i) => ({ ...at(x, -30 + i * 6), t: start + (late + i * 2) * 1000 }));
  const gpx = (name: string, points: TrackPoint[]) => new File([toGpx(points, name)], `${name}.gpx`);
  const raced: Partial<RaceData> = { wind: { twd: 0, twsKn: 12, sigma: 5, source: 'manual', at: NOW }, line, timer: { sequence: '5410', freeMin: 5, gunAt: start }, startedAt: start + 10_000, finishedAt: start + 420_000, course: { name: '', marks: [newMark('windward', at(0, 1000))] } };
  const review = async (files: File[]) => {
    const p = mount(raced);
    p.click('race-tab-review');
    const give = async (list: File[]) => {
      const input = p.$('race-gpx-input') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: list });
      input.dispatchEvent(new Event('change'));
      await p.pass(200);
    };
    [...p.$('race').querySelectorAll('button')].find((b) => b.textContent === 'Fichier')!.click();
    await give([gpx('Moi', track(0))]);
    p.click('race-compare');
    await give(files);
    return { ...p, give };
  };

  it('each has a number, a name to change and a gap at the cursor; the order at each mark is a table', async () => {
    const p = await review([gpx('Pen Duick', track(20)), gpx('Joshua', track(-5))]);
    const rows = [...p.$('race-fleet').querySelectorAll('li')];
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.querySelector('input')!.value)).toEqual(['Pen Duick', 'Joshua']);
    const slider = p.$('race-slider') as HTMLInputElement;
    slider.value = String(start + 200_000);
    slider.dispatchEvent(new Event('input'));
    expect(rows[0].textContent).toMatch(/60\sm derrière/);
    expect(rows[1].textContent).toMatch(/15\sm devant/);
    const table = p.$('race-standings');
    expect([...table.querySelectorAll('tbody th')].map((x) => x.textContent)).toEqual(['Joshua', 'Moi', 'Pen Duick']);
    expect(table.querySelectorAll('tbody tr')[2].textContent).toMatch(/3e\s?\+0:25/);
    type(rows[0].querySelector('input')!, 'Pen Duick VI');
    expect(p.$('race-standings').textContent).toContain('Pen Duick VI');
    rows[0].querySelector('button')!.click();
    expect(p.$('race-fleet').querySelectorAll('li')).toHaveLength(1);
    expect(p.$('race-standings').textContent).not.toContain('Pen Duick');
  });

  it('nine at most, and a file that cannot be read is named without losing the others', async () => {
    const p = await review([new File(['<html/>'], 'photo.gpx'), ...Array.from({ length: 11 }, (_, i) => gpx(`B${i}`, track(i)))]);
    expect(p.$('race-fleet').querySelectorAll('li')).toHaveLength(9);
    expect(p.$('race-import-status').textContent).toContain('photo.gpx');
    expect(p.$('race-import-status').textContent).toContain('neuf bateaux');
    expect((p.$('race-compare') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a boat that was not sailing at that time is said so', async () => {
    const p = await review([gpx('Hier', track(-86_400))]);
    expect(p.$('race-fleet').textContent).toContain('pas en course en même temps');
  });
});

describe('right or left on the first beat', () => {
  afterEach(() => {
    blows = () => 230;
  });
  const upwind = (m: number): RaceData['course'] => ({ name: '', marks: [newMark('windward', offset(O, 230, m))] });
  const open = async (stored: Partial<RaceData>) => {
    blows = (t) => 230 + Math.max(0, Math.min(3, (t * 1000 - NOW) / HOUR)) * 25;
    const p = mount({ line, ...stored });
    p.race.open();
    p.click('race-tab-wind');
    await p.pass(100);
    return p;
  };

  it('is a tendency, with the count of models, the gain and the loss; from the same forecast', async () => {
    const p = await open({ course: upwind(5000) });
    const said = p.$('race-first-beat');
    expect(said.hidden).toBe(false);
    expect(said.textContent).toMatch(/Tendance\s: à droite/);
    expect(said.textContent).toMatch(/3 modèles sur 3/);
    expect(said.textContent).toMatch(/Gain si c’est juste\s?: environ \d+/);
    expect(said.textContent).toMatch(/Perte sinon\s?: environ \d+/);
    expect(p.urls.filter((u) => u.includes('wind_direction_10m'))).toHaveLength(1);
  });
  it('is not there on a short beat, nor once racing', async () => {
    const p = await open({ course: upwind(900) });
    expect(p.$('race-first-beat').hidden).toBe(true);
    document.body.replaceChildren();
    const q = await open({ course: upwind(5000), timer: { sequence: '5410', freeMin: 5, gunAt: NOW - 60_000 }, startedAt: NOW - 55_000 });
    expect(q.$('race-first-beat').hidden).toBe(true);
  });
});

describe('« Réglages avancés » of each race screen', () => {
  const fold = (view: string) => {
    const all = document.querySelectorAll<HTMLDetailsElement>(`.race-view--${view} details.advanced`);
    expect(all).toHaveLength(1);
    expect(all[0].open).toBe(false);
    expect(all[0].querySelector('details')).toBeNull();
    const root = document.querySelector(`.race-view--${view}`)!;
    // The last thing of the screen
    let e: Element = root;
    while (e !== all[0] && e.lastElementChild) e = e.lastElementChild;
    expect(e).toBe(all[0]);
    return all[0];
  };
  const text = (e: Element | null) => (e?.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');
  const title = (f: Element) => text(f.querySelector('summary'));
  const press = (f: Element, name: RegExp) => [...f.querySelectorAll<HTMLButtonElement>('button')].find((b) => name.test(b.getAttribute('aria-label') ?? text(b)))!.click();

  it('start: the sequence and the line in sight; the bow offset, the sound and the buzzer folded, the offset said', async () => {
    const p = mount({ line });
    p.race.open();
    await p.pass(10);
    const f = fold('start');
    expect(f.contains(p.$('race-ping-pin'))).toBe(false);
    expect(text(p.$('race-bow'))).toBe('Étrave comptée 5 m devant le téléphone.');
    press(f, /Du téléphone à l’étrave.*plus/);
    press(f, /^Son$/);
    expect(title(f)).toBe('Réglages avancés · 2 modifiés');
    await p.pass(1100);
    expect(text(p.$('race-bow'))).toBe('Étrave comptée 6 m devant le téléphone.');
    f.querySelector<HTMLButtonElement>('.advanced__reset')!.click();
    expect(p.data().settings).toMatchObject({ bowM: 5, sound: true });
    expect(title(f)).toBe('Réglages avancés');
  });

  it('wind: the current is said in sight, its figures are folded with the duration and the variation', async () => {
    const p = mount({ line });
    p.race.open();
    await p.pass(10);
    p.click('race-tab-wind');
    await p.pass(10);
    const f = fold('wind');
    expect(f.contains(p.$('race-hours'))).toBe(true);
    expect(f.contains(p.$('race-current-line'))).toBe(false);
    press(f, /Sans courant/);
    expect(text(p.$('race-current-line'))).toBe('Courant : nul');
    press(f, /Déclinaison.*plus/);
    expect(title(f)).toBe('Réglages avancés · 2 modifiés');
    f.querySelector<HTMLButtonElement>('.advanced__reset')!.click();
    await p.pass(10);
    expect(p.data().settings.declination).toBe(0);
    expect(p.data().current?.source).not.toBe('manual');
    expect(title(f)).toBe('Réglages avancés');
  });

  it('leg: the target is said, its setting folded', async () => {
    const p = mount({ line });
    p.race.open();
    await p.pass(10);
    p.click('race-tab-leg');
    await p.pass(10);
    fold('leg');
    expect(text(p.$('race-target'))).toMatch(/^Cible : \d+ % de la polaire\.$/);
  });
});
