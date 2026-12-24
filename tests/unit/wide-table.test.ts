import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from '../../src/ui/dom';
import { createWideTable, dayRange, pad } from '../../src/panels/wide-table';

const cols = Array.from({ length: 24 * 16 }, (_, i) => ({ day: `d${Math.floor(i / 24)}` }));

describe('days drawn in a wide table', () => {
  it('are whole days around what is on screen, not all sixteen', () => {
    expect(dayRange(cols, 9, 17)).toEqual({ from: 0, to: 48 });
    expect(dayRange(cols, 100, 110)).toEqual({ from: 72, to: 144 });
    expect(dayRange(cols, 380, 384)).toEqual({ from: 360, to: 384 });
  });

  it('follow the scrolling, the width staying that of all the columns', () => {
    const drawn: { from: number; to: number }[] = [];
    const t = createWideTable({ label: 'x', onPick: vi.fn() });
    const build = (r: { from: number; to: number }) => {
      drawn.push(r);
      return h('table', null, h('thead', null, h('tr', null, h('th'), pad(r.from), ...cols.slice(r.from, r.to).map(() => h('td')), pad(cols.length - r.to))));
    };
    t.show(cols, build, 0);
    expect(t.table!.rows[0].cells.length).toBeLessThan(80);
    t.scrollToColumn(200);
    const r = drawn[drawn.length - 1];
    expect(r.from).toBeLessThanOrEqual(200);
    expect(r.to).toBeGreaterThan(210);
    const width = (el: Element) => Number((el as HTMLElement).style.getPropertyValue('--n'));
    const cells = t.table!.rows[0].cells;
    expect(width(cells[1]) + (cells.length - 3) + width(cells[cells.length - 1])).toBe(cols.length);
  });

  it('a click tells the column whatever the days drawn', () => {
    const onPick = vi.fn();
    const t = createWideTable({ label: 'x', onPick });
    document.body.append(t.el);
    t.show(cols, (r) => h('table', null, h('tbody', null, h('tr', null, h('th'), pad(r.from), ...cols.slice(r.from, r.to).map((_, i) => h('td', null, String(r.from + i))), pad(cols.length - r.to)))), 0);
    t.scrollToColumn(200);
    [...t.table!.rows[0].cells].find((c) => c.textContent === '205')!.click();
    expect(onPick).toHaveBeenCalledWith(205);
    t.el.remove();
  });
});

describe('a table drawn again as the answers come', () => {
  let sized: () => void;
  const build = (r: { from: number; to: number }) => h('table', null, h('thead', null, h('tr', null, h('th'), pad(r.from), ...cols.slice(r.from, r.to).map(() => h('td')), pad(cols.length - r.to))));
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  /** Everything here makes the browser lay the page out at once. */
  const watch = (el: HTMLElement) => {
    const asked: string[] = [];
    let left = 0;
    Object.defineProperty(el, 'clientWidth', { get: () => (asked.push('width'), 360) });
    Object.defineProperty(el, 'scrollLeft', { get: () => (asked.push('read'), left), set: (v: number) => (asked.push(`scroll ${v}`), (left = v)) });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => (asked.push('font'), { fontSize: '16px' }) as never);
    return asked;
  };
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          sized = cb;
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

  it('leaves the layout to the next frame, where it takes its place', async () => {
    const t = createWideTable({ label: 'x', onPick: vi.fn() });
    const asked = watch(t.el);
    sized();
    asked.length = 0;
    t.show(cols, build, 30);
    expect(asked).toEqual([]);
    expect(t.first).toBe(30);
    await frame();
    expect(asked).toContain('scroll 1080');
    expect(t.first).toBe(30);
  });

  it('does not move again when it is drawn again at the same place', async () => {
    const t = createWideTable({ label: 'x', onPick: vi.fn() });
    const asked = watch(t.el);
    sized();
    t.show(cols, build, 30);
    await frame();
    asked.length = 0;
    const before = t.table;
    t.show(cols, build, 30);
    await frame();
    expect(t.table).not.toBe(before);
    expect(t.el.children).toHaveLength(1);
    expect(asked.filter((a) => a.startsWith('scroll'))).toEqual([]);
  });

  it('takes the place of what was said while waiting', () => {
    const t = createWideTable({ label: 'x', onPick: vi.fn() });
    t.el.append(h('p', null, 'wait'));
    t.show(cols, build, 0);
    expect([...t.el.children].map((c) => c.tagName)).toEqual(['TABLE']);
  });

  it('goes where it is told to at once, whatever was waiting', async () => {
    const t = createWideTable({ label: 'x', onPick: vi.fn() });
    const asked = watch(t.el);
    t.show(cols, build, 30);
    t.scrollToColumn(200);
    await frame();
    expect(asked.filter((a) => a.startsWith('scroll'))).toEqual(['scroll 7200']);
    expect(t.range.from).toBeLessThanOrEqual(200);
  });

  it('follows the size of the text', async () => {
    const t = createWideTable({ label: 'x', onPick: vi.fn() });
    watch(t.el);
    sized();
    t.show(cols, build, 10);
    await frame();
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ fontSize: '32px' }) as never);
    sized();
    t.scrollToColumn(10);
    expect(t.el.scrollLeft).toBe(720);
  });
});
