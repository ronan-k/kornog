import { beforeEach, describe, expect, it } from 'vitest';
import { clearSession, loadSession, saveSession, SESSION_KEPT_MS, type NavSession, navHours } from '../../src/tools/nav-session';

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
      localStorage.setItem('kornog.nav.v1', bad);
      expect(loadSession(NOW), bad).toBeNull();
    }
  });
  it('keeps the points when only the plan is damaged', () => {
    localStorage.setItem('kornog.nav.v1', JSON.stringify({ points: SESSION.points, plan: { etasMs: [1], trip: { points: 3 } }, seenMs: NOW }));
    expect(loadSession(NOW)).toEqual({ points: SESSION.points, plan: null });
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
