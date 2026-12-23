import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { newMark, type Course } from '../../src/race/course';
import { distanceM, fromLocal } from '../../src/race/plane';
import { emptyRace, loadRace, RACE_KEY, type RaceData } from '../../src/race/store';
import { mountRace, type Race } from '../../src/race/ui-race';
import { bearing } from '../../src/tools/geo';
import { LivePosition } from '../../src/tools/position';

const NOW = Date.UTC(2026, 6, 14, 12, 0, 0);
const at = (x: number, y: number) => fromLocal({ lat: 47.55, lon: -3 }, { x, y });
const end = (x: number) => ({ ...at(x, 0), acc: 3, at: NOW, by: 'gps' as const });
const line = { pin: end(-60), committee: end(60) };
const wind = (twd: number) => ({ twd, twsKn: 12, sigma: 5, source: 'manual' as const, at: NOW });
const beatOf = (c: Course) => ({ nm: distanceM(at(0, 0), c.marks[0].at!) / 1852, to: bearing(at(0, 0), c.marks[0].at!) });

let race: Race | null = null;
let fixes: PositionCallback[] = [];

function open(stored: Partial<RaceData>) {
  localStorage.setItem(RACE_KEY, JSON.stringify({ ...emptyRace(), ...stored }));
  fixes = [];
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: () => undefined, watchPosition: (ok: PositionCallback) => fixes.push(ok), clearWatch: () => undefined } });
  const ctx = {
    store: { get: () => at(0, 0), update: () => undefined },
    settings: { reducedMotion: () => true },
    client: { get: () => new Promise(() => undefined) },
    notices: { show: () => undefined, dismiss: () => undefined },
    loading: { begin: () => undefined, end: () => undefined },
    announce: () => undefined,
    activeTool: null,
    map: null
  } as unknown as AppContext;
  const live = new LivePosition(ctx, null);
  live.mob = { active: false, button: () => document.createElement('button') } as unknown as LivePosition['mob'];
  race = mountRace(ctx, live, null);
  race.open();
}
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
/** The one of the screen shown. */
const $ = (id: string) => all(id).find((e) => !e.closest('.race-view[hidden]')) ?? all(id)[0];
const click = (id: string) => $(id).click();
const press = (name: string) => [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.getAttribute('aria-label')?.startsWith(name))!.click();
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const data = () => JSON.parse(localStorage.getItem(RACE_KEY)!) as RaceData;
const tab = () => document.querySelector('.race-tab[aria-selected="true"]')!.textContent;
const text = (e: Element) => (e.textContent ?? '').replace(/\s/g, ' ');
const gps = (x: number, y: number, kn = 0) => {
  const p = at(x, y);
  for (const ok of fixes) ok({ timestamp: Date.now(), coords: { latitude: p.lat, longitude: p.lon, accuracy: 4, speed: kn * 0.514444, heading: 0 } } as GeolocationPosition);
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  localStorage.clear();
});
afterEach(() => {
  race?.close();
  race = null;
  vi.clearAllTimers();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('the settings of a standard course', () => {
  it('change the course already laid, at once', async () => {
    open({ line, wind: wind(0) });
    click('race-tab-course');
    click('race-template-banane');
    await pass(300);
    expect(data().course.marks).toHaveLength(4);
    for (let i = 0; i < 5; i++) press('Longueur du premier bord de près : moins');
    press('Tours : moins');
    await pass(300);
    expect(beatOf(data().course).nm).toBeCloseTo(0.3, 2);
    expect(data().course.marks.map((m) => m.kind)).toEqual(['windward', 'finish']);
  });

  it('are kept by « Le reposer sur la ligne »', async () => {
    open({ wind: wind(0) });
    gps(900, -400);
    await pass(300);
    click('race-tab-course');
    click('race-template-banane');
    for (let i = 0; i < 5; i++) press('Longueur du premier bord de près : moins');
    press('Tours : moins');
    click('race-tab-start');
    gps(-60, 0);
    click('race-ping-pin');
    await pass(1000);
    gps(60, 0);
    click('race-ping-committee');
    await pass(300);
    click('race-relay-go');
    await pass(300);
    expect(beatOf(data().course).nm).toBeCloseTo(0.3, 2);
    expect(data().course.marks).toHaveLength(2);
  });

  it('are the ones of the course laid when the page is opened again', () => {
    open({ line, wind: wind(0), course: { name: 'triangle', marks: [newMark('windward', at(0, 926))] }, laid: { id: 'triangle', beatM: 926, laps: 3, twd: 0, onLine: true } });
    click('race-tab-course');
    expect(text(document.querySelector('.race-view--course')!)).toMatch(/0,5 NM.*Tours−3\+/);
  });

  it('leave alone marks placed by hand, and a race under way', async () => {
    const course = { name: '', marks: [newMark('windward', at(0, 700))] };
    open({ line, wind: wind(0), course });
    click('race-tab-course');
    press('Longueur du premier bord de près : plus');
    await pass(300);
    expect(beatOf(loadRace(localStorage).course).nm * 1852).toBeCloseTo(700, 0);
    race!.close();
    document.body.replaceChildren();
    open({ line, wind: wind(0), course, laid: { id: 'banane', beatM: 700, laps: 1, twd: 0, onLine: true }, timer: { sequence: '5410', freeMin: 5, gunAt: NOW - 60_000 }, startedAt: NOW - 50_000 });
    click('race-tab-course');
    press('Longueur du premier bord de près : plus');
    await pass(300);
    expect(beatOf(loadRace(localStorage).course).nm * 1852).toBeCloseTo(700, 0);
  });
});

describe('a course laid on a wind that has moved', () => {
  const laidOn = (twd: number, now: number, more: Partial<RaceData> = {}) =>
    open({ line, wind: wind(now), course: { name: 'banane', marks: [newMark('windward', at(0, 1482)), { ...newMark('finish'), at: at(-60, 0), at2: at(60, 0) }] }, laid: { id: 'banane', beatM: 1482, laps: 1, twd, onLine: true }, ...more });

  it('says both winds, and lays it again in one tap', async () => {
    laidOn(290, 278);
    await pass(300);
    expect(text($('race-relay'))).toContain('Parcours posé sur 290°, vent actuel 278°.');
    expect($('race-relay').hidden).toBe(false);
    // Seen before the clock is started, at the top of the screen
    expect(text($('race-ready-course'))).toContain('posé sur 290°, vent actuel 278°');
    expect($('race-ready-course').dataset.ok).toBe('false');
    click('race-relay-go');
    await pass(300);
    expect(beatOf(data().course).to).toBeCloseTo(278, 0);
    expect($('race-relay').hidden).toBe(true);
  });

  it('says nothing for a few degrees', async () => {
    laidOn(290, 283);
    await pass(300);
    expect($('race-relay').hidden).toBe(true);
  });

  it('is quiet once the sailor keeps it, until the wind moves again', async () => {
    laidOn(290, 278);
    await pass(300);
    click('race-relay-keep');
    await pass(300);
    expect($('race-relay').hidden).toBe(true);
    expect(beatOf(data().course).to).toBeCloseTo(0, 0);
    click('race-tab-wind');
    press('Direction vraie (d’où il vient) : moins 10');
    click('race-tab-start');
    await pass(300);
    expect(text($('race-relay'))).toContain('Parcours posé sur 290°, vent actuel 268°.');
  });

  it('after the start is never moved by itself; the course screen still offers it', async () => {
    laidOn(290, 278, { timer: { sequence: '5410', freeMin: 5, gunAt: NOW - 60_000 }, startedAt: NOW - 50_000 });
    await pass(5000);
    expect(beatOf(loadRace(localStorage).course).to).toBeCloseTo(0, 0);
    click('race-tab-start');
    await pass(300);
    expect($('race-relay').hidden).toBe(true);
    click('race-tab-course');
    await pass(300);
    expect($('race-course-relay').hidden).toBe(false);
    click('race-course-relay-go');
    await pass(300);
    expect(beatOf(data().course).to).toBeCloseTo(278, 0);
  });
});

describe('after the gun', () => {
  const ready = { line, wind: wind(0), course: { name: '', marks: [newMark('windward', at(0, 1482))] }, timer: { sequence: '5410' as const, freeMin: 5, gunAt: NOW + 3000 } };

  it('the leg comes up a minute later, even when the crossing was not seen', async () => {
    open(ready);
    await pass(50_000);
    expect(tab()).toBe('Départ');
    await pass(15_000);
    expect(tab()).toBe('Bord');
  });

  it('waits while the sailor is using the start screen, and lets her come back to it', async () => {
    open(ready);
    await pass(62_000);
    $('race-relay').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await pass(5000);
    expect(tab()).toBe('Départ');
    await pass(10_000);
    expect(tab()).toBe('Bord');
    click('race-tab-start');
    await pass(120_000);
    expect(tab()).toBe('Départ');
  });

  it('stays on the start for a boat over the line, who has to come back', async () => {
    open(ready);
    for (let i = 0; i < 80; i++) {
      gps(0, 30);
      await pass(1000);
    }
    expect(tab()).toBe('Départ');
  });
});
