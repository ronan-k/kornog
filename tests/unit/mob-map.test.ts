import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobControl } from '../../src/tools/mob-ui';
import type { LiveState } from '../../src/tools/position';

vi.mock('maplibre-gl', () => ({
  Marker: class {
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {}
  }
}));

const SPOT = { lat: 48.36, lon: -4.6 };

function setup(following: boolean, fixed = true) {
  const listeners = new Set<(s: LiveState) => void>();
  const at = (p: { lat: number; lon: number }) => ({ ...p, accuracy: 6, t: Date.now(), speed: null, heading: null });
  const framing = { active: false, show: vi.fn(() => (framing.active = true)), keep: vi.fn(), end: vi.fn(() => (framing.active = false)) };
  const tell = () => {
    for (const l of [...listeners]) l(live.state);
  };
  const live = {
    state: { status: 'active', fix: fixed ? at(SPOT) : null, motion: null, error: null, following, wakeLock: false } as LiveState,
    framing,
    start: vi.fn(),
    setWakeLock: vi.fn(async () => {}),
    setFollowing: vi.fn((on: boolean) => {
      live.state = { ...live.state, following: on };
      tell();
    }),
    subscribe: (l: (s: LiveState) => void) => {
      listeners.add(l);
      l(live.state);
      return () => listeners.delete(l);
    }
  };
  const ctx = { map: {}, announce: vi.fn(), settings: { reducedMotion: () => true } };
  const mob = new MobControl(ctx as never, live as never);
  const fix = (p: { lat: number; lon: number }) => {
    live.state = { ...live.state, fix: at(p) };
    tell();
  };
  const hold = (b: HTMLElement, ms: number) => {
    b.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    vi.advanceTimersByTime(ms);
  };
  const button = mob.button();
  document.body.append(button);
  const mark = () => hold(button, 1100);
  const map = () => [...document.querySelectorAll<HTMLButtonElement>('.mob__foot button')].find((b) => b.textContent === 'Carte')!.click();
  const end = () => {
    document.querySelector<HTMLElement>('[data-testid="mob-bar"]')!.click();
    hold(document.querySelector<HTMLElement>('[data-testid="mob-end"]')!, 1600);
  };
  return { mob, live, framing, fix, mark, map, end };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  document.body.replaceChildren();
  delete document.documentElement.dataset.mobMap;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(() => vi.useRealTimers());

describe('« Carte » of the man-overboard screen', () => {
  it('asks the panels to free the map, and frames the mark and the boat', () => {
    const { mob, framing, fix, mark, map } = setup(true);
    const free = vi.fn();
    mob.frees.add(free);
    mark();
    fix({ lat: 48.363, lon: -4.6 });
    map();
    expect(free).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.mobMap).toBe('');
    expect(framing.show).toHaveBeenCalledWith([expect.objectContaining(SPOT), expect.objectContaining({ lat: 48.363 })]);
    fix({ lat: 48.37, lon: -4.6 });
    expect(framing.keep).toHaveBeenLastCalledWith([expect.objectContaining(SPOT), expect.objectContaining({ lat: 48.37 })]);
  });

  it('gives the following back at the end, only to who had it', () => {
    for (const had of [true, false]) {
      document.body.replaceChildren();
      localStorage.clear();
      const { live, mark, map, end, framing } = setup(had);
      mark();
      map();
      expect(live.state.following).toBe(false);
      end();
      expect(live.state.following).toBe(had);
      expect(framing.active).toBe(false);
      expect(document.documentElement.dataset.mobMap).toBeUndefined();
    }
  });

  it('keeps the two in sight when the first position of the boat comes after', () => {
    const { live, framing, fix, mark, map, end } = setup(false, false);
    mark();
    map();
    fix(SPOT);
    expect(live.state.following).toBe(false);
    expect(framing.show).toHaveBeenLastCalledWith([expect.objectContaining(SPOT), expect.objectContaining(SPOT)]);
    end();
    expect(live.state.following).toBe(true);
  });

  it('lets go when « Suivre » is pressed meanwhile', () => {
    const { live, framing, mark, map } = setup(true);
    mark();
    map();
    live.setFollowing(true);
    expect(live.state.following).toBe(true);
    expect(framing.active).toBe(false);
  });
});
