import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartGroup } from '../../src/panels/charts';

let live = 0;
vi.mock('uplot', () => ({
  default: class {
    root = document.createElement('div');
    cursor = {};
    constructor(_o: unknown, _d: unknown, host: HTMLElement) {
      live++;
      this.root.append(document.createElement('canvas'));
      host.append(this.root);
    }
    destroy() {
      live--;
      this.root.remove();
    }
    setSize() {}
    setScale() {}
    redraw() {}
  }
}));
vi.mock('uplot/dist/uPlot.min.css', () => ({}));

let fire: (el: Element, on: boolean) => void;
beforeEach(() => {
  live = 0;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: (e: { target: Element; isIntersecting: boolean }[]) => void) {
        fire = (target, isIntersecting) => cb([{ target, isIntersecting }]);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('charts of a tab', () => {
  const make = () => ({ width: 300, height: 200, series: [], axes: [] }) as never;
  it('exist only near the screen, and hold their room while they do not', async () => {
    const g = new ChartGroup();
    const a = document.createElement('div');
    await g.add(a, make, [[1, 2], [1, 2]]);
    expect(live).toBe(0);
    expect(parseInt(a.style.minHeight)).toBeGreaterThanOrEqual(200);
    fire(a, true);
    expect(live).toBe(1);
    fire(a, false);
    expect(live).toBe(0);
    expect(parseInt(a.style.minHeight)).toBeGreaterThanOrEqual(200);
    fire(a, true);
    g.destroy();
    expect(live).toBe(0);
    fire(a, true);
    expect(live).toBe(0);
  });
});
