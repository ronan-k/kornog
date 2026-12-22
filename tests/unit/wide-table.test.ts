import { describe, expect, it, vi } from 'vitest';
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
