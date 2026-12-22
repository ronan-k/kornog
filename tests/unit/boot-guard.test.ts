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

  it('light mode lasts a day, or until the user leaves it', () => {
    localStorage.setItem('kornog.light.v1', String(T));
    expect(startBootGuard(localStorage, () => T + 3_600_000).light).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(startBootGuard(localStorage, () => T + 25 * 3_600_000).light).toBe(false);
    localStorage.setItem('kornog.light.v1', String(T));
    leaveLightMode(localStorage);
    window.dispatchEvent(new Event('pagehide'));
    expect(startBootGuard(localStorage, () => T + 1000).light).toBe(false);
  });

  it('works without storage', () => {
    expect(startBootGuard(undefined)).toEqual({ crashed: false, light: false });
  });
});
