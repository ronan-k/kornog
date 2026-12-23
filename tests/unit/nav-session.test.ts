import { beforeEach, describe, expect, it } from 'vitest';
import { clearSession, loadSession, saveSession, SESSION_KEPT_MS, type NavSession, navHours } from '../../src/tools/nav-session';
import { DEFAULT_NAV, loadNavSettings, NAV_STORAGE_KEY, saveNavSettings } from '../../src/tools/nav-settings';

const NOW = Date.parse('2026-12-23T14:00:00Z');
const SESSION: NavSession = {
  points: [{ lat: 48.28, lon: -4.6 }, { lat: 48.05, lon: -4.78, turn: true }, { lat: 48, lon: -4.55 }],
  plan: { etasMs: [NOW, NOW + 3_600_000, NOW + 7_200_000], trip: { points: [{ lat: 48.28, lon: -4.6, name: 'Camaret' }, { lat: 48, lon: -4.55, name: 'Audierne' }], departure: NOW, mode: 'boat', speed: 11.112 } }
};

beforeEach(() => localStorage.clear());

describe('the route under way, kept on the device', () => {
  it('comes back as it was, turns and hours included', () => {
    saveSession(SESSION, NOW);
    expect(loadSession(NOW + 60_000)).toEqual(SESSION);
  });
  it('is gone once cleared, or a day after it was last sailed', () => {
    saveSession(SESSION, NOW);
    expect(loadSession(NOW + SESSION_KEPT_MS + 1)).toBeNull();
    clearSession();
    expect(loadSession(NOW)).toBeNull();
  });
  it('is not taken from a damaged record', () => {
    for (const bad of ['', '{', '[]', '{"points":[{"lat":1,"lon":2}],"seenMs":1}', `{"points":[{"lat":"x","lon":2},{"lat":1,"lon":2}],"seenMs":${NOW}}`]) {
      localStorage.setItem('kornog.nav.session.v1', bad);
      expect(loadSession(NOW), bad).toBeNull();
    }
  });
  it('keeps the points when only the plan is damaged', () => {
    localStorage.setItem('kornog.nav.session.v1', JSON.stringify({ points: SESSION.points, plan: { etasMs: [1], trip: { points: 3 } }, seenMs: NOW }));
    expect(loadSession(NOW)).toEqual({ points: SESSION.points, plan: null });
  });
});

describe('the route and the settings of the navigation', () => {
  const MINE = { ...DEFAULT_NAV, ownWind: { windKn: 15, gustKn: 20, seenMs: null }, sound: false, night: true };
  it('do not erase each other', () => {
    saveNavSettings(MINE);
    saveSession(SESSION, NOW);
    expect(loadNavSettings()).toEqual(MINE);
    saveNavSettings({ ...MINE, xteNm: 0.5 });
    expect(loadSession(NOW)).toEqual(SESSION);
    clearSession();
    expect(loadNavSettings()).toEqual({ ...MINE, xteNm: 0.5 });
  });
  // Until December 2026 both were written under the key of the settings
  const leaveOld = () => localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ ...SESSION, seenMs: NOW }));
  it('gives back a route left under the key of the settings, and settings changed since do not lose it', () => {
    leaveOld();
    expect(loadNavSettings()).toEqual(DEFAULT_NAV);
    expect(loadSession(NOW)).toEqual(SESSION);
    saveNavSettings(MINE);
    expect(loadSession(NOW)).toEqual(SESSION);
    expect(loadNavSettings()).toEqual(MINE);
  });
  it('does not offer it again once cleared, read before or not', () => {
    leaveOld();
    loadSession(NOW);
    clearSession();
    expect(loadSession(NOW)).toBeNull();
    leaveOld();
    clearSession();
    expect(loadSession(NOW)).toBeNull();
  });
  it('leaves settings found under the old key as they are', () => {
    saveNavSettings(MINE);
    expect(loadSession(NOW)).toBeNull();
    clearSession();
    expect(loadNavSettings()).toEqual(MINE);
  });
});

describe('navHours', () => {
  it('keeps the hours of a plan that has them all', () => {
    expect(navHours([1, 2, 3])).toEqual([1, 2, 3]);
  });
  it('keeps none when a foul stream takes some away: a firm hour at sea would be made up', () => {
    expect(navHours([1, null, null])).toBeNull();
    expect(navHours(undefined)).toBeNull();
  });
});
