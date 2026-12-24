/**
 * Scroller of the hour-by-hour tables. Sixteen days are up to 384 columns of a dozen rows: only the
 * days around what is on screen are in the page, and a blank cell on each side keeps the width, so
 * the scroll bar and the momentum are those of the whole table.
 */
import { clear, h } from '../ui/dom';

/** Columns in the page: `from` included, `to` excluded. */
export interface Range {
  from: number;
  to: number;
}

/** Columns kept ready on each side of the screen. */
const MARGIN = 12;
/** Redraw when fewer than this are left before a blank. */
const NEAR = 5;

/** Whole days covering columns `a` to `b` and a margin around them. */
export function dayRange(columns: readonly { day: string }[], a: number, b: number): Range {
  const n = columns.length;
  if (!n) return { from: 0, to: 0 };
  let from = Math.min(n - 1, Math.max(0, a - MARGIN));
  let to = Math.min(n - 1, Math.max(from, b + MARGIN));
  while (from > 0 && columns[from - 1].day === columns[from].day) from--;
  while (to < n - 1 && columns[to + 1].day === columns[to].day) to++;
  return { from, to: to + 1 };
}

/** Blank cell standing for `n` columns; every row has one on each side, even of no width. */
export const pad = (n: number): HTMLTableCellElement => h('td.wg__pad', { 'aria-hidden': 'true', style: `--n: ${n}` }) as HTMLTableCellElement;

/** --wg-cell in forecast.css, 2.25rem. */
function cellWidth(): number {
  return 2.25 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
}

export interface WideTable {
  el: HTMLElement;
  readonly table: HTMLTableElement | null;
  readonly range: Range;
  /** Draw a table of these columns; `build` is called again as other days come on screen. */
  show(columns: readonly { day: string }[], build: (r: Range) => HTMLTableElement, first: number): void;
  clear(): void;
  scrollToColumn(k: number): void;
  /** Column at the left edge. */
  readonly first: number;
  /** Cell of column `k` in a row, when it is in the page. */
  cell(row: HTMLTableRowElement, k: number): HTMLTableCellElement | null;
}

export function createWideTable(o: { label: string; onPick: (k: number) => void; onDraw?: () => void }): WideTable {
  const el = h('div.forecast-table__scroll', { tabindex: '0', role: 'region', 'aria-label': o.label, 'aria-live': 'off' });
  let columns: readonly { day: string }[] = [];
  let build: ((r: Range) => HTMLTableElement) | null = null;
  let table: HTMLTableElement | null = null;
  let range: Range = { from: 0, to: 0 };
  let frame = 0;
  /**
   * Known after each layout, so that drawing the table asks for none: a place draws it again at each
   * answer, among many other things. 0: not measured yet.
   */
  let cell = 0;
  let width = 0;
  let left = 0;
  /** Column to bring to the left edge at the next frame. */
  let waiting: number | null = null;
  const measure = () => {
    cell = cellWidth();
    width = el.clientWidth || 360;
    left = el.scrollLeft;
  };
  // The table is watched too: its columns follow the size of the text
  const sizes =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          measure();
          soon();
        })
      : null;
  sizes?.observe(el);
  const wide = () => (sizes && cell) || cellWidth();
  const soon = () => {
    if (!frame) frame = requestAnimationFrame(ensure);
  };

  const seen = (): [number, number] => {
    const w = wide();
    const a = Math.floor(el.scrollLeft / w);
    return [a, a + Math.ceil((el.clientWidth || 360) / w)];
  };
  const draw = (r: Range) => {
    if (!build) return;
    // The focused hour is redrawn with the others: give it its focus back
    const active = document.activeElement as HTMLElement | null;
    const focused = table?.contains(active) ? active?.dataset.k : undefined;
    range = r;
    const next = build(r);
    // One replacement: the scroller never gets shorter, so the finger's momentum goes on
    if (table) {
      sizes?.unobserve(table);
      table.replaceWith(next);
    } else el.replaceChildren(next);
    table = next;
    sizes?.observe(next);
    if (focused !== undefined) next.querySelector<HTMLElement>(`button[data-k="${focused}"]`)?.focus({ preventScroll: true });
    o.onDraw?.();
  };
  const ensure = () => {
    frame = 0;
    if (!table) return;
    if (waiting !== null) moveTo(waiting);
    const [a, b] = seen();
    if ((range.from === 0 || a - NEAR >= range.from) && (range.to === columns.length || b + NEAR <= range.to)) return;
    const next = dayRange(columns, a, b);
    if (next.from !== range.from || next.to !== range.to) draw(next);
  };
  const moveTo = (k: number) => {
    waiting = null;
    el.scrollLeft = Math.max(0, k * wide());
    // The end of the table may come first
    left = el.scrollLeft;
  };
  const scrollToColumn = (k: number) => {
    moveTo(k);
    if (frame) cancelAnimationFrame(frame);
    ensure();
  };

  el.addEventListener(
    'scroll',
    () => {
      left = el.scrollLeft;
      soon();
    },
    { passive: true }
  );
  el.addEventListener('click', (e) => {
    const cell = (e.target as Element).closest<HTMLTableCellElement>('td, th');
    const row = cell?.parentElement as HTMLTableRowElement | null;
    if (!cell || !row || !table || cell.colSpan > 1 || cell.cellIndex < 2 || cell.classList.contains('wg__pad') || row.cells.length < 4) return;
    // The first header row holds the days
    if (row === table.tHead?.rows[0]) return;
    o.onPick(range.from + cell.cellIndex - 2);
  });
  // The hours are one stop for Tab; the arrows walk along them
  el.addEventListener('keydown', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-k]');
    if (!b || !table) return;
    const k0 = Number(b.dataset.k);
    const day = columns.filter((c) => c.day === columns[k0].day).length;
    const step = { ArrowRight: 1, ArrowLeft: -1, PageDown: day, PageUp: -day }[e.key];
    if (!step) return;
    e.preventDefault();
    const k = Math.min(columns.length - 1, Math.max(0, k0 + step));
    const w = wide();
    if (waiting !== null) moveTo(waiting);
    // The sticky labels would hide a cell that the browser thinks visible
    const room = el.clientWidth - (table.tHead?.rows[0]?.cells[0]?.offsetWidth ?? 0);
    if (k * w < el.scrollLeft) el.scrollLeft = k * w;
    else if ((k + 1) * w > el.scrollLeft + room) el.scrollLeft = (k + 1) * w - room;
    ensure();
    const next = table.querySelector<HTMLButtonElement>(`button[data-k="${k}"]`);
    if (!next) return;
    for (const x of table.querySelectorAll<HTMLButtonElement>('button[data-k][tabindex="0"]')) x.tabIndex = -1;
    next.tabIndex = 0;
    next.focus({ preventScroll: true });
  });

  return {
    el,
    get table() {
      return table;
    },
    get range() {
      return range;
    },
    get first() {
      return waiting ?? Math.round(el.scrollLeft / wide());
    },
    show: (c, b, first) => {
      const w = wide();
      // Already there: a reader between two columns is not moved either
      const there = table !== null && waiting === null && c.length === columns.length && Math.round(left / w) === first;
      columns = c;
      build = b;
      draw(dayRange(columns, first, first + Math.ceil((width || el.clientWidth || 360) / w)));
      if (there) return;
      waiting = first;
      soon();
    },
    clear: () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      waiting = null;
      left = 0;
      build = null;
      if (table) sizes?.unobserve(table);
      table = null;
      clear(el);
    },
    scrollToColumn,
    cell: (row, k) => (k < range.from || k >= range.to || row.cells.length < 4 ? null : (row.cells[k - range.from + 2] ?? null))
  };
}
