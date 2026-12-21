import { beforeEach, describe, expect, it, vi } from 'vitest';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { Navigator } from '../../src/tools/nav';
import type { LiveState } from '../../src/tools/position';

const A = { lat: 47.7, lon: -3.4 };
const nmFrom = (p: { lat: number; lon: number }, bearing: number, nm: number) => destination(p, bearing, nm * KM_PER_NM);
// A north-south route, 2 NM legs
const P1 = nmFrom(A, 0, 2);
const P2 = nmFrom(P1, 0, 2);
const P3 = nmFrom(P2, 0, 2);
const POINTS = [A, P1, P2, P3];

function setup() {
  const listeners = new Set<(s: LiveState) => void>();
  const live = {
    state: { status: 'off', fix: null, motion: null, error: null, following: false, wakeLock: false } as LiveState,
    mapBearing: null as number | null,
    start: vi.fn(() => {
      live.state = { ...live.state, status: 'active' };
    }),
    stop: vi.fn(),
    setFollowing: vi.fn(),
    setWakeLock: vi.fn(async () => {}),
    subscribe: vi.fn((l: (s: LiveState) => void) => {
      listeners.add(l);
      l(live.state);
      return () => listeners.delete(l);
    })
  };
  const ctx = { map: null, announce: vi.fn(), settings: { reducedMotion: () => true }, client: { get: vi.fn(() => new Promise(() => {})) } };
  const nav = new Navigator(ctx as never, live as never);
  const fix = (p: { lat: number; lon: number }) => {
    live.state = { ...live.state, status: 'active', fix: { lat: p.lat, lon: p.lon, accuracy: 5, t: Date.now() } as never };
    for (const l of [...listeners]) l(live.state);
  };
  const priv = nav as unknown as { next: number; finished: boolean; manual(d: 1 | -1): void };
  return { nav, live, fix, priv };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  localStorage.clear();
});

describe('Navigator lifecycle', () => {
  it('still stops the GPS watch it started after the navigation is restarted', () => {
    const { nav, live } = setup();
    nav.start(POINTS);
    expect(live.start).toHaveBeenCalledTimes(1);
    nav.start(POINTS);
    nav.stop();
    expect(live.stop).toHaveBeenCalledTimes(1);
  });

  it('leaves a GPS watch it did not start running', () => {
    const { nav, live } = setup();
    live.state = { ...live.state, status: 'active' };
    nav.start(POINTS);
    nav.start(POINTS);
    nav.stop();
    expect(live.stop).not.toHaveBeenCalled();
  });
});

describe('Navigator manual waypoint change', () => {
  it('keeps the waypoint chosen with Précédent when the next fix is still past the perpendicular', () => {
    const { nav, fix, priv } = setup();
    nav.start(POINTS);
    fix(nmFrom(P1, 0, 0.3)); // past P1 by the perpendicular rule, outside the arrival circle
    expect(priv.next).toBe(2);
    priv.manual(-1);
    expect(priv.next).toBe(1);
    fix(nmFrom(P1, 0, 0.5));
    expect(priv.next).toBe(1);
    fix(nmFrom(P1, 0, 0.9));
    expect(priv.next).toBe(1);
  });

  it('advances again after the boat has come back and reaches the arrival circle', () => {
    const { nav, fix, priv } = setup();
    nav.start(POINTS);
    fix(nmFrom(P1, 0, 0.3));
    priv.manual(-1);
    fix(nmFrom(P1, 180, 1)); // back before the waypoint: the override is over
    expect(priv.next).toBe(1);
    fix(nmFrom(P1, 180, 0.02)); // inside the arrival circle
    expect(priv.next).toBe(2);
  });
});

describe('Navigator after the final arrival', () => {
  it('shows no cross-track error and raises no cross-track alarm', () => {
    const { nav, fix, priv } = setup();
    nav.start(POINTS);
    fix(nmFrom(P1, 0, 0.3));
    fix(nmFrom(P2, 0, 0.3));
    fix(P3);
    expect(priv.finished).toBe(true);
    // Turn off the route, well beyond the 0.2 NM default threshold
    fix(nmFrom(P3, 90, 1));
    expect(nav.el.querySelector('[data-testid="nav-xte"]')?.textContent).toBe('Arrivé');
    expect(nav.el.textContent).not.toContain('Écart de route de');
  });
});
