import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Framing, sideOf } from '../../src/map/frame-points';

const MAP = { left: 0, top: 0, right: 390, bottom: 844 };
const rect = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom, width: right - left, height: bottom - top });

/** A flat map: one degree is 100 px, the centre of the screen at 0,0. */
function setup(panels: ReturnType<typeof rect>[] = []) {
  const box = document.createElement('div');
  box.getBoundingClientRect = () => rect(0, 0, 390, 844) as DOMRect;
  const canvas = document.createElement('div');
  const on = new Map<string, (e: object) => void>();
  const map = {
    getContainer: () => box,
    getCanvasContainer: () => canvas,
    getPadding: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
    project: ([lon, lat]: [number, number]) => ({ x: 195 + lon * 100, y: 422 - lat * 100 }),
    fitBounds: vi.fn(),
    isMoving: vi.fn(() => false),
    on: (k: string, f: (e: object) => void) => on.set(k, f),
    off: vi.fn()
  };
  const els = panels.map((p) => {
    const e = document.createElement('div');
    e.className = 'nav-hud';
    e.getBoundingClientRect = () => p as DOMRect;
    document.body.append(e);
    return e;
  });
  return { framing: new Framing(map as never, () => true), map, canvas, on, els };
}
const A = { lat: 0, lon: 0 };
const B = { lat: 0.5, lon: 0.5 };

beforeEach(() => document.body.replaceChildren());

describe('the side of the map a panel takes', () => {
  it('is the one that costs the least of it', () => {
    expect(sideOf(MAP, rect(0, 0, 390, 350))).toBe('top');
    expect(sideOf(MAP, rect(0, 780, 390, 844))).toBe('bottom');
    expect(sideOf({ left: 0, top: 0, right: 844, bottom: 390 }, rect(0, 0, 304, 390))).toBe('left');
    // The man-overboard button, high on the left of an upright phone
    expect(sideOf(MAP, rect(12, 68, 152, 132))).toBe('top');
  });
});

describe('framing places', () => {
  it('shows them all, in what the panels leave free', () => {
    const { framing, map } = setup([rect(0, 0, 390, 350), rect(0, 780, 390, 844)]);
    framing.show([A, B]);
    const [bounds, o] = map.fitBounds.mock.calls[0];
    expect(bounds).toEqual([[0, 0], [0.5, 0.5]]);
    expect(o.padding.top).toBeGreaterThanOrEqual(350);
    expect(o.padding.bottom).toBeGreaterThanOrEqual(64);
  });
  it('goes the short way across the 180th meridian', () => {
    const { framing, map } = setup();
    framing.show([{ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }]);
    const [[w], [e]] = map.fitBounds.mock.calls[0][0];
    expect(e - w).toBeCloseTo(0.2, 5);
  });
  it('leaves the map still while they stay in sight, and frames again when one goes out', () => {
    const { framing, map } = setup([rect(0, 0, 390, 350)]);
    framing.show([A, B]);
    framing.keep([A, { lat: 0.4, lon: 0.6 }]);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    // Under the panel
    framing.keep([A, { lat: 1, lon: 0.6 }]);
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
  });
  it('does not judge by a map still on its way', () => {
    const { framing, map } = setup();
    framing.show([A, B]);
    map.isMoving.mockReturnValue(true);
    framing.keep([A, { lat: 0.4, lon: 0.6 }]);
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
  });
  it('is over at the first hand on the map, until asked again', () => {
    for (const touch of ['hand', 'move'] as const) {
      const { framing, map, canvas, on } = setup();
      framing.show([A, B]);
      if (touch === 'hand') canvas.dispatchEvent(new Event('pointerdown'));
      else on.get('movestart')!({ originalEvent: {} });
      framing.keep([A, { lat: 9, lon: 9 }]);
      expect(map.fitBounds).toHaveBeenCalledTimes(1);
      framing.show([A, B]);
      expect(map.fitBounds).toHaveBeenCalledTimes(2);
    }
  });
  it('does nothing before being asked, nor once ended', () => {
    const { framing, map } = setup();
    framing.keep([A, { lat: 9, lon: 9 }]);
    framing.show([A, B]);
    framing.end();
    framing.keep([A, { lat: 9, lon: 9 }]);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  });
});
