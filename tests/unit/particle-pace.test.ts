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

  it('a hidden page asks nothing; the map moves again when it comes back', () => {
    const map = moving(true);
    map.draw();
    map.cover(true);
    map.during(1000);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(1);
    expect(vi.getTimerCount()).toBe(0);
    map.cover(false);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(map.during(200)).toBeGreaterThan(3);
    hidden.mockRestore();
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
  const FULL = [0, 0, 390, 844];
  const box = (el: Element, [left, top, width, height]: number[]) => (el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect);
  const make = (parent: Element, background: string, at = FULL) => {
    const el = document.createElement('div');
    el.style.background = background;
    box(el, at);
    parent.append(el);
    return el;
  };
  let host: Element;
  let canvas: Element;
  /** What the browser finds under a point, topmost first. */
  const under = (at: (x: number, y: number) => Element[]) => Object.assign(document, { elementsFromPoint: at });
  beforeEach(() => {
    document.body.replaceChildren();
    document.body.style.background = 'rgb(255, 255, 255)';
    host = make(document.body, 'rgb(200, 220, 240)');
    canvas = make(host, '');
  });
  afterEach(() => void delete (document as Partial<Document>).elementsFromPoint);

  it('is not while a part of it is in sight', () => {
    const sheet = make(document.body, 'rgb(255, 255, 255)', [0, 380, 390, 464]);
    under((_, y) => (y < 380 ? [canvas, host] : [sheet, canvas, host]));
    expect(mapCovered(host)).toBe(false);
  });
  it('is under a sheet at full height, whatever is written on it', () => {
    const sheet = make(document.body, 'rgb(255, 255, 255)', [0, 67, 390, 777]);
    const words = make(sheet, '');
    under((_, y) => (y < 67 ? [canvas, host] : [words, sheet, canvas, host]));
    expect(mapCovered(host)).toBe(true);
  });
  it('is not under something one sees through, like the lock of the screen in a race', () => {
    for (const background of ['', 'rgba(12, 34, 52, 0.45)']) {
      const lock = make(document.body, background);
      under(() => [lock, canvas, host]);
      expect(mapCovered(host)).toBe(false);
    }
  });
  it('is not around a window: the browser finds the window there, and no longer the map', () => {
    const dialog = make(document.body, 'rgb(255, 255, 255)', [100, 300, 190, 200]);
    under(() => [dialog, document.body, document.documentElement]);
    expect(mapCovered(host)).toBe(false);
  });
  it('is not when the browser cannot tell', () => {
    under(() => []);
    expect(mapCovered(host)).toBe(false);
    delete (document as Partial<Document>).elementsFromPoint;
    expect(mapCovered(host)).toBe(false);
  });
});
