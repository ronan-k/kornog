import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leaveLightMode, lightMode, startBootGuard } from '../../src/boot-guard';

const T = 1_800_000_000_000;
let visibility = 'visible';

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});
afterEach(() => vi.useRealTimers());

describe('boot guard', () => {
  it('a first visit is not a crash', () => {
    expect(startBootGuard(localStorage, () => T)).toEqual({ crashed: false, light: false });
  });

  it('a page killed on screen makes the next one start light', () => {
    startBootGuard(localStorage, () => T);
    expect(startBootGuard(localStorage, () => T + 5000)).toEqual({ crashed: true, light: true });
    expect(lightMode()).toBe(true);
  });

  it('a normal reload is not a crash', () => {
    startBootGuard(localStorage, () => T);
    window.dispatchEvent(new Event('pagehide'));
    expect(startBootGuard(localStorage, () => T + 1000).crashed).toBe(false);
  });

  it('a page killed in the background is not a crash', () => {
    startBootGuard(localStorage, () => T);
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    visibility = 'visible';
    expect(startBootGuard(localStorage, () => T + 1000).crashed).toBe(false);
  });

  it('an old mark is ignored', () => {
    startBootGuard(localStorage, () => T);
    vi.clearAllTimers();
    expect(startBootGuard(localStorage, () => T + 3_600_000).crashed).toBe(false);
  });

  /** The page of `at` dies on screen; the report of the one that starts five seconds later. */
  const crash = (at: number) => {
    startBootGuard(localStorage, () => at);
    vi.clearAllTimers();
    return startBootGuard(localStorage, () => at + 5000);
  };
  const visit = (at: number) => {
    window.dispatchEvent(new Event('pagehide'));
    vi.clearAllTimers();
    return startBootGuard(localStorage, () => at);
  };
  const HOUR = 3_600_000;

  it('one crash, which may be a false alarm, takes the moving wind away for an hour only', () => {
    expect(crash(T).light).toBe(true);
    expect(visit(T + 0.9 * HOUR)).toEqual({ crashed: false, light: true });
    expect(visit(T + 1.1 * HOUR)).toEqual({ crashed: false, light: false });
  });

  it('a page that dies again within a day stays light for a day', () => {
    crash(T);
    window.dispatchEvent(new Event('pagehide'));
    expect(crash(T + 2 * HOUR).light).toBe(true);
    expect(visit(T + 20 * HOUR).light).toBe(true);
    expect(visit(T + 27 * HOUR).light).toBe(false);
  });

  it('light mode ends when the user leaves it', () => {
    crash(T);
    leaveLightMode(localStorage);
    expect(visit(T + 60_000).light).toBe(false);
  });

  it('a day of light mode left by an earlier version is over', () => {
    localStorage.setItem('kornog.light.v1', String(T));
    expect(startBootGuard(localStorage, () => T + HOUR).light).toBe(false);
  });

  it('works without storage', () => {
    expect(startBootGuard(undefined)).toEqual({ crashed: false, light: false });
  });
});
