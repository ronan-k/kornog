/** What the racer reads about the gun, on every screen, locked or not, and after the finish. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { newMark } from '../../src/race/course';
import { fromLocal, MS_PER_KN } from '../../src/race/plane';
import { emptyRace, RACE_KEY } from '../../src/race/store';
import { mountRace, type Race } from '../../src/race/ui-race';
import { LivePosition } from '../../src/tools/position';

const NOW = Date.UTC(2026, 6, 14, 12);
const O = { lat: 47.55, lon: -3 };
const at = (x: number, y: number) => fromLocal(O, { x, y });
const end = (x: number) => ({ ...at(x, 0), acc: 0, at: NOW - 60_000, by: 'map' as const });

let race: Race | null = null;
/** Ten seconds before the gun, the clock running; `sail` goes on at 5 knots, `y` metres past the line at a second from the gun. */
function mount() {
  const said: string[] = [];
  const buzz = vi.fn(() => true);
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: buzz });
  localStorage.setItem(RACE_KEY, JSON.stringify({ ...emptyRace(), line: { pin: end(-100), committee: end(100) }, wind: { twd: 0, twsKn: 12, sigma: 5, source: 'manual', at: NOW }, course: { name: '', marks: [newMark('windward', at(0, 1500))] }, timer: { sequence: '5410', freeMin: 5, gunAt: NOW + 10_000 }, settings: { ...emptyRace().settings, bowM: 0 } }));
  const watches = new Map<number, PositionCallback>();
  let id = 0;
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: () => undefined, watchPosition: (ok: PositionCallback) => (watches.set(++id, ok), id), clearWatch: (i: number) => watches.delete(i) } });
  const ctx = { store: { get: () => ({ ...O }), update: () => undefined }, settings: { reducedMotion: () => true }, client: { get: () => new Promise(() => undefined) }, notices: { show: () => undefined, dismiss: () => undefined }, loading: { begin: () => undefined, end: () => undefined }, announce: (t: string) => said.push(t), activeTool: null, map: null } as unknown as AppContext;
  race = mountRace(ctx, new LivePosition(ctx, null), null);
  race.open();
  const $ = (testId: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)].at(-1)!;
  const sail = async (to: number, y: (s: number) => number, silent: (s: number) => boolean = () => false) => {
    for (let s = Math.round((Date.now() - NOW) / 1000) - 9; s <= to; s++) {
      await vi.advanceTimersByTimeAsync(NOW + 10_000 + s * 1000 - Date.now());
      const p = at(0, y(s));
      if (!silent(s)) for (const ok of [...watches.values()]) ok({ timestamp: Date.now(), coords: { latitude: p.lat, longitude: p.lon, accuracy: 4, speed: 5 * MS_PER_KN, heading: 0 } } as GeolocationPosition);
    }
    await vi.advanceTimersByTimeAsync(300);
  };
  const gun = () => ($('race-gun').hidden ? null : $('race-gun').querySelector('span')!.textContent!.replace(/\s/g, ' '));
  const text = (t: string) => $(t).textContent!.replace(/\s/g, ' ');
  return { $, text, sail, gun, said, buzz, click: (t: string) => $(t).click() };
}
const V = 5 * MS_PER_KN;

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

describe('the gun, as told on screen', () => {
  it('on the line within the error: told on every screen, with the time of the start', async () => {
    const p = mount();
    await p.sail(5, (s) => 2 + V * s);
    p.click('race-tab-start');
    expect(p.text('race-next')).toMatch(/^Départ compté au signal, ±\d m$/);
    for (const tab of ['start', 'course', 'leg', 'wind', 'review']) {
      p.click(`race-tab-${tab}`);
      expect(p.gun()).toMatch(/^Sur la ligne au coup de canon, ±\d m : peut-être au-dessus\. Guettez le pavillon X\.$/);
    }
    expect(p.$('race-ocs').hidden).toBe(true);
    expect(p.$('race-gun').closest('[role="status"]')).not.toBeNull();
    p.click('race-gun-ok');
    expect(p.gun()).toBeNull();
  });

  it('unknown: told plainly, then as seen on the course side; never as over, and no alarm of its own', async () => {
    const p = mount();
    const y = (s: number) => 40 + V * s;
    await p.sail(4, y, (s) => s > -8);
    const signals = p.buzz.mock.calls.length;
    expect(p.gun()).toBe('Position au coup de canon inconnue : peut-être au-dessus. Guettez le pavillon X.');
    await p.sail(11, y, (s) => s < 9);
    expect(p.gun()).toBe('Vous êtes côté parcours, position au coup de canon inconnue : peut-être au-dessus. Guettez le pavillon X.');
    expect(p.$('race-ocs').hidden).toBe(true);
    expect(p.buzz.mock.calls.length).toBe(signals);
    // Silent again, where she is now is no longer known
    await p.sail(18, y, () => true);
    expect(p.gun()).toMatch(/^Position au coup de canon inconnue/);
  });

  it('a crossing timed across a silence is told as such', async () => {
    const p = mount();
    await p.sail(4, (s) => V * (s - 2) , (s) => s > -3 && s < 3);
    p.click('race-tab-start');
    expect(p.text('race-next')).toBe('Ligne coupée environ 2 s après le signal');
  });

  it('screen locked: the screen reader still hears it, once', async () => {
    const p = mount();
    p.click('race-lock');
    await p.sail(5, (s) => 2 + V * s);
    expect(p.said.filter((t) => t.startsWith('Sur la ligne au coup de canon'))).toHaveLength(1);
  });

  it('after the finish the review keeps the doubt', async () => {
    const p = mount();
    await p.sail(5, (s) => 2 + V * s);
    p.click('race-gun-ok');
    await p.sail(30, (s) => 2 + V * s);
    p.click('race-tab-review');
    expect(p.text('race-review-gun')).toMatch(/^Sur la ligne au coup de canon, ±\d m : peut-être au-dessus\. Seul le comité le sait\.$/);
    expect(document.querySelector('.race-events')!.textContent!).toMatch(/^Départ : compté au signal/);
  });

  it('a clear start says nothing of all this', async () => {
    const p = mount();
    await p.sail(12, (s) => V * (s - 8));
    expect(p.gun()).toBeNull();
    p.click('race-tab-start');
    expect(p.text('race-next')).toBe('Ligne coupée 8 s après le signal');
    p.click('race-tab-review');
    expect(p.$('race-review-gun').hidden).toBe(true);
  });
});
