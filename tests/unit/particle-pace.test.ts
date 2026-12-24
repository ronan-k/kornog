import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapCovered, ParticlePace } from '../../src/layers/particle-pace';

const FRAME = 1000 / 60;

const made: ParticlePace[] = [];
/** A map on a 60 Hz screen whose every drawing asks for the next one, as moving particles do. */
function moving(slow: boolean) {
  let hidden = false;
  let frames = 0;
  const repaint = vi.fn(() => {
    const now = performance.now();
    // Drawn at the next refresh of the screen
    setTimeout(draw, (Math.floor(now / FRAME + 1e-6) + 1) * FRAME - now);
  });
  const pace = new ParticlePace(repaint, () => hidden);
  pace.slow = slow;
  made.push(pace);
  const draw = () => {
    frames++;
    pace.next(performance.now());
  };
  const during = (ms: number) => {
    const before = frames;
    vi.advanceTimersByTime(ms);
    return frames - before;
  };
  return { pace, draw, during, cover: (on: boolean) => (hidden = on), repaint };
}

describe('pace of the particles', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] }));
  afterEach(() => {
    for (const pace of made.splice(0)) pace.stop();
    vi.useRealTimers();
  });

  it('slow particles are drawn 30 times a second, not 60', () => {
    const map = moving(true);
    map.draw();
    const frames = map.during(3000) / 3;
    expect(frames).toBeGreaterThan(28);
    expect(frames).toBeLessThan(32);
  });

  it('rain keeps every frame', () => {
    const map = moving(false);
    map.draw();
    expect(map.during(1000)).toBeGreaterThan(55);
  });

  it('nothing is drawn under a sheet or a window that covers the map', () => {
    const map = moving(true);
    map.draw();
    map.during(1000);
    map.cover(true);
    map.during(600);
    expect(map.during(10_000)).toBe(0);
  });

  it('a touch that uncovers the map sets them moving again at once', () => {
    const map = moving(true);
    map.draw();
    map.cover(true);
    map.during(1000);
    window.dispatchEvent(new Event('pointerup'));
    expect(map.during(200)).toBe(0);
    map.cover(false);
    window.dispatchEvent(new Event('pointerup'));
    expect(map.during(200)).toBeGreaterThan(3);
  });

  it('they move again by themselves when the cover goes without a touch', () => {
    const map = moving(true);
    map.draw();
    map.cover(true);
    map.during(1000);
    map.cover(false);
    expect(map.during(2000)).toBeGreaterThan(20);
  });

  it('once stopped, nothing is left running', () => {
    const map = moving(true);
    map.draw();
    map.cover(true);
    map.during(1000);
    map.pace.stop();
    map.cover(false);
    window.dispatchEvent(new Event('pointerup'));
    expect(map.during(5000)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('whether the map is covered', () => {
  const host = document.createElement('main');
  const inside = document.createElement('canvas');
  const sheet = document.createElement('div');
  host.append(inside);
  host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 844, right: 390, bottom: 844 }) as DOMRect;
  const topmost = (at: (x: number, y: number) => Element | null) => Object.assign(document, { elementFromPoint: at });
  afterEach(() => void delete (document as Partial<Document>).elementFromPoint);

  it('is not while a part of it is in sight', () => {
    topmost((_, y) => (y < 380 ? inside : sheet));
    expect(mapCovered(host)).toBe(false);
  });
  it('is under a sheet at full height', () => {
    topmost((_, y) => (y < 67 ? inside : sheet));
    expect(mapCovered(host)).toBe(true);
  });
  it('is not when the browser cannot tell', () => {
    topmost(() => null);
    expect(mapCovered(host)).toBe(false);
    delete (document as Partial<Document>).elementFromPoint;
    expect(mapCovered(host)).toBe(false);
  });
});
