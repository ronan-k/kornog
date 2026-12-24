import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartGroup } from '../../src/panels/charts';
import { token } from '../../src/ui/dom';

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
let fireAll: (els: Element[]) => void;
beforeEach(() => {
  live = 0;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: (e: { target: Element; isIntersecting: boolean }[]) => void) {
        fire = (target, isIntersecting) => cb([{ target, isIntersecting }]);
        fireAll = (els) => cb(els.map((target) => ({ target, isIntersecting: true })));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

  it('measures nothing before a chart is near the screen, then all the places before the first chart is built', async () => {
    const asked: string[] = [];
    const host = (name: string) => {
      const box = document.createElement('div');
      box.className = 'point-panel__body';
      const el = document.createElement('div');
      box.append(el);
      Object.defineProperty(el, 'clientWidth', { get: () => (asked.push(`width ${name}`), 333) });
      return el;
    };
    const make = (name: string) => (width: number) => (asked.push(`make ${name} ${width}`), { width, height: 200, series: [], axes: [] }) as never;
    const g = new ChartGroup();
    const styles = vi.spyOn(window, 'getComputedStyle');
    const [a, b] = [host('a'), host('b')];
    await g.add(a, make('a'), [[1, 2], [1, 2]]);
    await g.add(b, make('b'), [[1, 2], [1, 2]]);
    expect(asked.filter((x) => x.startsWith('width'))).toEqual([]);
    expect(styles).not.toHaveBeenCalled();
    asked.length = 0;
    fireAll([a, b]);
    expect(asked).toEqual(['width a', 'width b', 'make a 333', 'make b 333']);
    g.destroy();
  });

  it('read their colours together, before the page is filled', () => {
    const sheet = document.head.appendChild(document.createElement('style'));
    sheet.textContent = ':root { --color-chart-axis: grey; --series-wind: blue; --series-temp: red; }';
    const g = new ChartGroup();
    const ask = vi.spyOn(window, 'getComputedStyle');
    expect(['--color-chart-axis', '--series-wind', '--series-temp'].map((n) => token(n))).toEqual(['grey', 'blue', 'red']);
    expect(ask).not.toHaveBeenCalled();
    g.destroy();
    sheet.remove();
  });
});
