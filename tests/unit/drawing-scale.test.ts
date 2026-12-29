import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FluidJudge, followPixelRatio, mapPixelRatio, watchFluidity } from '../../src/map/drawing-scale';

const screen = (width: number, height: number, ratio: number) => {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
  vi.stubGlobal('devicePixelRatio', ratio);
};
afterEach(() => vi.unstubAllGlobals());

/** A map that resizes when its scale is set, as MapLibre does. */
function fakeMap() {
  const on: Record<string, (() => void)[]> = {};
  const map = {
    ratio: mapPixelRatio(),
    moving: false,
    getPixelRatio: () => map.ratio,
    setPixelRatio: vi.fn((r: number) => {
      map.ratio = r;
      map.fire('resize');
      map.fire('moveend');
    }),
    isMoving: () => map.moving,
    on: (event: string, then: () => void) => (on[event] ??= []).push(then),
    fire: (event: string) => on[event]?.forEach((f) => f())
  };
  return map;
}

describe('drawing scale of the map', () => {
  it('is as fine as before on a phone and a small window', () => {
    screen(390, 844, 3);
    expect(mapPixelRatio()).toBe(2);
    screen(1280, 800, 2);
    expect(mapPixelRatio()).toBe(2);
  });

  it('draws no more pixels on a large Retina window than a fluid map can', () => {
    screen(1920, 1080, 2);
    expect(1920 * 1080 * mapPixelRatio() ** 2).toBeCloseTo(4_500_000, -1);
  });

  it('never goes under the pixels of the page, where labels would blur', () => {
    screen(3840, 2160, 1);
    expect(mapPixelRatio(0.6)).toBe(1);
    screen(3840, 2160, 2);
    expect(mapPixelRatio(0.6)).toBe(1);
  });

  it('follows the window, and settles at once', () => {
    screen(1280, 800, 2);
    const map = fakeMap();
    followPixelRatio(map);
    map.fire('resize');
    expect(map.setPixelRatio).not.toHaveBeenCalled();
    screen(1920, 1080, 2);
    map.fire('resize');
    expect(map.setPixelRatio).toHaveBeenCalledTimes(1);
    expect(map.ratio).toBe(mapPixelRatio());
    map.fire('remove');
  });
});

describe('whether the device keeps up', () => {
  let now = 0;
  const move = (judge: FluidJudge, gap: number, pictures = 60) => {
    for (let i = 0; i < pictures; i++) judge.frame((now += gap));
    now += 5000;
    return judge.end();
  };

  it('leaves a fluid map as it is, even when the finger rests in the middle of a move', () => {
    const judge = new FluidJudge();
    expect(move(judge, 16.7)).toBe(1);
    for (let i = 0; i < 60; i++) judge.frame((now += i % 2 ? 16.7 : 120));
    expect(judge.end()).toBe(1);
  });

  it('goes down as long as it helps', () => {
    const judge = new FluidJudge();
    expect(move(judge, 50)).toBe(0.75);
    expect(move(judge, 33)).toBe(0.6);
    expect(move(judge, 25)).toBe(0.6);
    expect(move(judge, 17)).toBe(0.6);
  });

  it('takes back a step in vain, and does not try again', () => {
    const judge = new FluidJudge();
    expect(move(judge, 33)).toBe(0.75);
    expect(move(judge, 33)).toBe(1);
    expect(move(judge, 50)).toBe(1);
  });

  it('waits for enough pictures', () => {
    const judge = new FluidJudge();
    expect(move(judge, 50, 10)).toBe(1);
  });
});

describe('a phone that falls behind', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('gets a less fine map, on both sides, once nothing moves', () => {
    screen(390, 844, 3);
    const [map, other] = [fakeMap(), fakeMap()];
    followPixelRatio(map);
    followPixelRatio(other);
    watchFluidity(map);
    map.moving = true;
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(40);
      map.fire('render');
    }
    map.moving = false;
    map.fire('moveend');
    // The next gesture has begun
    map.moving = true;
    vi.advanceTimersByTime(400);
    expect(map.ratio).toBe(2);
    map.moving = false;
    map.fire('moveend');
    vi.advanceTimersByTime(400);
    expect([map.ratio, other.ratio]).toEqual([1.5, 1.5]);
    map.fire('remove');
    other.fire('remove');
  });
});
