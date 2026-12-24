/**
 * Shared building blocks for the point panel tabs: time charts on uPlot (loaded on demand),
 * the accessible chart card (title, text summary, data table toggle) and the per-tab
 * loading / error / empty / offline states.
 */
import { L, LANG, LOCALE } from '../i18n';
import type uPlot from 'uplot';
import type { AppContext } from '../app';
import { RateLimitedError, UpstreamError, type Result } from '../data/point-client';
import { clear, h, icon, token, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { formatWait } from '../ui/notices';
import type { DayZone } from '../data/day';
import { attachGestures, createZoomBar, type ZoomBar } from './chart-zoom';
import { TimeWindow, type Preset } from './time-window';

export type Values = (number | null)[];

/** What a tab offers to the panel. */
export interface TabView {
  el: HTMLElement;
  /** Re-draw from data already loaded (units, theme or size changed). */
  render(): void;
  /** The tab was left: free its charts and observers (render() brings them back from loaded data). */
  suspend?(): void;
  destroy(): void;
}

/** Time zone of a response, for labels and day boundaries. */
export interface TimeZoneInfo {
  tz: string;
  offset: number;
}

export interface OpenMeteoHourly {
  utc_offset_seconds: number;
  timezone: string;
  hourly?: Record<string, Values>;
  hourly_units?: Record<string, string>;
}

// ---------------------------------------------------------------------------------------------
// Tokens and formatting

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = tz + JSON.stringify(opts);
  let f = fmtCache.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(LOCALE, { ...opts, timeZone: tz });
    } catch {
      f = new Intl.DateTimeFormat(LOCALE, { ...opts, timeZone: 'UTC' });
    }
    fmtCache.set(key, f);
  }
  return f;
}

/** « sam. 19 » */
export function formatDay(t: number, tz: string): string {
  return dtf(tz, { weekday: 'short', day: 'numeric' }).format(t * 1000);
}
/** « samedi » */
export function formatWeekday(t: number, tz: string): string {
  return dtf(tz, { weekday: 'long' }).format(t * 1000);
}
/** « 14 h », “14:00” */
export function formatHour(t: number, tz: string): string {
  if (LANG === 'en') return dtf(tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t * 1000);
  return `${dtf(tz, { hour: '2-digit', hourCycle: 'h23' }).format(t * 1000).replace(/\D/g, '')} h`;
}
/** « sam. 19, 14 h » */
export function formatDayHour(t: number, tz: string): string {
  return `${formatDay(t, tz)}, ${formatHour(t, tz)}`;
}
/** « 19 décembre à 14:05 » (for offline data dates, in the browser's zone). */
export function formatFetchedAt(ms: number): string {
  return new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(ms);
}

/** Index range [min, max] of finite values, or null when there are none. */
export function extent(values: Values): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo === Infinity ? null : [lo, hi];
}

/** Index of the last non-null value, or -1. */
export function lastIndex(values: Values): number {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] !== null && values[i] !== undefined) return i;
  return -1;
}

export function hasData(values: Values | undefined): values is Values {
  return !!values && values.some((v) => v !== null && v !== undefined);
}

// ---------------------------------------------------------------------------------------------
// uPlot loading and options

let uplotPromise: Promise<typeof uPlot> | null = null;
let loaded: typeof uPlot | null = null;

/** Canvas pixels per point, as uPlot sees them: what the plugins draw must agree with it. */
const chartRatio = (): number => loaded?.pxRatio || (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1;

/** uPlot and its stylesheet, loaded the first time a chart is drawn. */
export function loadUPlot(): Promise<typeof uPlot> {
  uplotPromise ??= import('./uplot-capped')
    .then((m) => (loaded = m.default))
    .catch((e: unknown) => {
      uplotPromise = null; // a failed chunk load must not stick: the next call retries
      throw e;
    });
  return uplotPromise;
}

const TICK_STEPS_H = [1, 3, 6, 12, 24, 48];

/** Time ticks on local hour boundaries, spaced at least 56 px apart. */
function timeSplits(offset: number) {
  return (u: uPlot, _axis: number, min: number, max: number): number[] => {
    const plotWidth = Math.max(1, u.bbox.width / chartRatio());
    const pxPerHour = plotWidth / Math.max(1, (max - min) / 3600);
    const stepH = TICK_STEPS_H.find((s) => s * pxPerHour >= 56) ?? 96;
    const step = stepH * 3600;
    const out: number[] = [];
    for (let t = Math.ceil((min + offset) / step) * step - offset; t <= max; t += step) out.push(t);
    return out;
  };
}

/** The box the panel scrolls in, or null when the page itself scrolls: without a map (see mobile.css). */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  return document.documentElement.hasAttribute('data-nomap') ? null : el.closest<HTMLElement>('.point-panel__body');
}

const MIN_CHART_WIDTH = 240;
const widthOf = (host: HTMLElement) => Math.max(MIN_CHART_WIDTH, host.clientWidth || 360);

/** A chart is built this far before it is seen, and freed as far after. */
const CHART_AHEAD = '500px 0px';
/** Room of uPlot's legend under the plot. */
const LEGEND_PX = 44;

export interface BaseOptionsInput {
  zone: TimeZoneInfo;
  width: number;
  height: number;
  /** Unit label for the left axis. */
  yLabel?: string;
  /** Format a y value for the axis and the legend. */
  yFormat?: (v: number) => string;
  /** Cursor sync group (charts of one tab share their cursor). */
  sync?: string;
  yRange?: [number | null, number | null];
  /** Smallest height of the y axis, in the unit drawn: a calm wind must not look like a storm. */
  minSpan?: number;
  legend?: boolean;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** Width the y axis needs for its labels (« Moyenne »), never less than the usual 52 px. */
function yAxisSize(values: (string | number)[] | null | undefined, font: string, hasLabel: boolean): number {
  const MIN = 52;
  if (!values?.length) return MIN;
  if (measureCtx === undefined) measureCtx = typeof document === 'undefined' ? null : (document.createElement('canvas').getContext('2d') ?? null);
  if (!measureCtx) return MIN;
  measureCtx.font = font;
  const widest = Math.max(...values.map((v) => measureCtx!.measureText(String(v)).width));
  // tick (10) + gap (8) + the unit label's column when there is one
  return Math.max(MIN, Math.ceil(widest) + 18 + (hasLabel ? 16 : 0));
}

/** Options shared by every time chart in the panel: French time axis, tokens, cursor sync. */
export function baseOptions(input: BaseOptionsInput): uPlot.Options {
  const axisColour = token('--color-chart-axis');
  const grid = token('--color-chart-grid');
  const font = `12px ${token('--font-sans') || 'sans-serif'}`;
  const { zone } = input;
  const yFormat = input.yFormat ?? ((v: number) => new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 }).format(v));
  const [rMin, rMax] = input.yRange ?? [null, null];
  return {
    width: input.width,
    height: input.height,
    // Room on the right for half of the last hour label
    padding: [8, 20, 0, 0],
    legend: { show: input.legend ?? true, live: true },
    cursor: {
      ...(input.sync ? { sync: { key: input.sync } } : {}),
      points: { size: 6 },
      drag: { x: false, y: false },
      // uPlot's double click resets its own scales behind the shared time window's back
      bind: { dblclick: () => null }
    },
    scales: {
      x: { time: true },
      y: {
        range: (_u, dMin, dMax) => {
          let lo = rMin ?? dMin;
          let hi = rMax ?? dMax;
          if (lo === hi || lo === null || hi === null || !Number.isFinite(lo) || !Number.isFinite(hi)) {
            lo = (lo ?? 0) - 1;
            hi = (hi ?? 0) + 1;
          }
          const pad = (hi - lo) * 0.08;
          let bottom = rMin ?? lo - pad;
          let top = rMax ?? hi + pad;
          const lacking = (input.minSpan ?? 0) - (top - bottom);
          if (lacking > 0) {
            // A free end takes the slack; two free ends share it, so the curve stays centred
            if (rMin === null && rMax === null) bottom -= lacking / 2;
            else if (rMin === null) bottom -= lacking;
            if (rMax === null) top = bottom + (input.minSpan ?? 0);
          }
          return [bottom, top];
        }
      }
    },
    axes: [
      {
        stroke: axisColour,
        font,
        grid: { stroke: grid, width: 1 },
        ticks: { stroke: grid, width: 1 },
        splits: timeSplits(zone.offset),
        values: (_u, splits) =>
          splits.map((t) => {
            const local = (((t + zone.offset) % 86400) + 86400) % 86400;
            return local < 1800 || local > 84600 ? formatDay(t, zone.tz) : formatHour(t, zone.tz);
          })
      },
      {
        stroke: axisColour,
        font,
        size: (_u, values) => yAxisSize(values, font, input.yLabel !== undefined),
        label: input.yLabel,
        labelFont: font,
        labelSize: 16,
        grid: { stroke: grid, width: 1 },
        ticks: { stroke: grid, width: 1 },
        values: (_u, splits) => splits.map((v) => yFormat(v))
      }
    ],
    series: [{ label: L('Heure', 'Time'), value: (_u, t) => (t === null ? '—' : formatDayHour(t, zone.tz)) }]
  };
}

export interface LineSeriesInput {
  label: string;
  colour: string;
  width?: number;
  dash?: number[];
  format?: (v: number) => string;
  fill?: string;
  scale?: string;
  show?: boolean;
}

/** Drop keys whose value is undefined: uPlot merges options over its defaults, so an explicit
 * `show: undefined` would hide the series. */
export function defined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

export function lineSeries(s: LineSeriesInput): uPlot.Series {
  return defined({
    label: s.label,
    stroke: s.colour,
    width: s.width ?? 2,
    dash: s.dash,
    fill: s.fill,
    scale: s.scale,
    show: s.show,
    spanGaps: false,
    points: { show: false },
    value: (_u: uPlot, v: number | null) => (v === null || v === undefined ? '—' : s.format ? s.format(v) : String(v))
  });
}

export async function barSeries(s: LineSeriesInput): Promise<uPlot.Series> {
  const U = await loadUPlot();
  return {
    ...lineSeries(s),
    fill: s.fill ?? s.colour,
    width: 0,
    // An hourly total belongs to the hour before its time: the bar ends there
    paths: U.paths.bars!({ size: [0.8, 40], align: -1 })
  };
}

// ---------------------------------------------------------------------------------------------
// Plugins (canvas drawing in device pixels)

/** Shade the hours where `isDay` is 0. */
export function nightPlugin(time: number[], isDay: Values): uPlot.Plugin {
  return {
    hooks: {
      drawClear: (u) => {
        const { ctx, bbox } = u;
        ctx.save();
        ctx.fillStyle = token('--color-chart-night');
        const half = time.length > 1 ? (time[1] - time[0]) / 2 : 1800;
        let start: number | null = null;
        for (let i = 0; i <= time.length; i++) {
          const night = i < time.length && isDay[i] === 0;
          if (night && start === null) start = time[i] - half;
          if (!night && start !== null) {
            const x0 = Math.max(bbox.left, u.valToPos(start, 'x', true));
            const x1 = Math.min(bbox.left + bbox.width, u.valToPos(time[i - 1] + half, 'x', true));
            if (x1 > x0) ctx.fillRect(x0, bbox.top, x1 - x0, bbox.height);
            start = null;
          }
        }
        ctx.restore();
      }
    }
  };
}

/** Vertical line at the current time. */
export function nowPlugin(): uPlot.Plugin {
  return {
    hooks: {
      draw: (u) => {
        const now = Date.now() / 1000;
        const { min, max } = u.scales.x;
        if (min === undefined || max === undefined || now < min || now > max) return;
        const x = Math.round(u.valToPos(now, 'x', true));
        const { ctx, bbox } = u;
        ctx.save();
        ctx.strokeStyle = token('--color-chart-now');
        ctx.lineWidth = 1.5 * chartRatio();
        ctx.beginPath();
        ctx.moveTo(x, bbox.top);
        ctx.lineTo(x, bbox.top + bbox.height);
        ctx.stroke();
        ctx.restore();
      }
    }
  };
}

/** Dashed line and a small label where a model's data stops before the end of the chart. */
export function horizonPlugin(ends: { t: number; label: string; colour?: string }[]): uPlot.Plugin {
  return {
    hooks: {
      draw: (u) => {
        const max = u.scales.x.max;
        if (max === undefined) return;
        const { ctx, bbox } = u;
        const dpr = chartRatio();
        ctx.save();
        ctx.font = `${11 * dpr}px ${token('--font-sans') || 'sans-serif'}`;
        ctx.textBaseline = 'top';
        ends.forEach((end, i) => {
          if (end.t >= max - 1 || end.t < (u.scales.x.min ?? end.t)) return;
          const x = Math.round(u.valToPos(end.t, 'x', true));
          ctx.strokeStyle = end.colour ?? token('--color-chart-axis');
          ctx.setLineDash([4 * dpr, 4 * dpr]);
          ctx.lineWidth = dpr;
          ctx.beginPath();
          ctx.moveTo(x, bbox.top);
          ctx.lineTo(x, bbox.top + bbox.height);
          ctx.stroke();
          if (end.label) {
            ctx.fillStyle = token('--color-chart-axis');
            const w = ctx.measureText(end.label).width;
            const tx = x + 4 * dpr + w < bbox.left + bbox.width ? x + 4 * dpr : Math.max(bbox.left + 2 * dpr, x - 4 * dpr - w);
            ctx.fillText(end.label, tx, bbox.top + (4 + i * 14) * dpr);
          }
        });
        ctx.restore();
      }
    }
  };
}

/** Dashed line at the hour shown on the map, when the user picked one. */
export function selectedPlugin(selected: () => number | null): uPlot.Plugin {
  return {
    hooks: {
      draw: (u) => {
        const t = selected();
        const { min, max } = u.scales.x;
        if (t === null || min === undefined || max === undefined || t < min || t > max) return;
        const x = Math.round(u.valToPos(t, 'x', true));
        const dpr = chartRatio();
        const { ctx, bbox } = u;
        ctx.save();
        ctx.strokeStyle = token('--color-accent');
        ctx.setLineDash([3 * dpr, 3 * dpr]);
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath();
        ctx.moveTo(x, bbox.top);
        ctx.lineTo(x, bbox.top + bbox.height);
        ctx.stroke();
        ctx.restore();
      }
    }
  };
}

/**
 * Direction arrows in a band above the plot, thinned to one every ~28 px.
 * `from` directions (wind, waves) are drawn pointing where the flow goes.
 */
export function arrowsPlugin(time: number[], directions: Values, convention: 'from' | 'to', colour: string): uPlot.Plugin {
  return {
    // A band of their own above the plot, so they never lie on the curves
    opts: (_u, opts) => {
      opts.padding = [24, 20, 0, 0];
    },
    hooks: {
      draw: (u) => {
        const { ctx, bbox } = u;
        const dpr = chartRatio();
        const spacing = 28 * dpr;
        const y = bbox.top - 12 * dpr;
        const len = 7 * dpr;
        let lastX = -Infinity;
        ctx.save();
        ctx.strokeStyle = colour;
        ctx.fillStyle = colour;
        ctx.lineWidth = 1.5 * dpr;
        for (let i = 0; i < time.length; i++) {
          const d = directions[i];
          if (d === null || d === undefined) continue;
          const x = u.valToPos(time[i], 'x', true);
          if (x < bbox.left || x > bbox.left + bbox.width || x - lastX < spacing) continue;
          lastX = x;
          const to = ((convention === 'from' ? d + 180 : d) * Math.PI) / 180;
          // Screen coordinates: north is up, angles clockwise
          const dx = Math.sin(to);
          const dy = -Math.cos(to);
          ctx.beginPath();
          ctx.moveTo(x - dx * len, y - dy * len);
          ctx.lineTo(x + dx * len, y + dy * len);
          ctx.stroke();
          ctx.beginPath();
          const hx = x + dx * len;
          const hy = y + dy * len;
          const back = 4 * dpr;
          ctx.moveTo(hx, hy);
          ctx.lineTo(hx - dx * back - dy * back * 0.7, hy - dy * back + dx * back * 0.7);
          ctx.lineTo(hx - dx * back + dy * back * 0.7, hy - dy * back - dx * back * 0.7);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
    }
  };
}

// ---------------------------------------------------------------------------------------------
// Chart cards and groups

export interface TableSpec {
  head: string[];
  rows: () => string[][];
}

export interface ChartCard {
  el: HTMLElement;
  plot: HTMLElement;
}

/** A titled chart with its text summary and a « Voir le tableau » toggle. */
export function chartCard(title: string, summary: string, table: TableSpec, extra?: HTMLElement | null): ChartCard {
  const titleId = uid('chart');
  const summaryId = uid('chart-sum');
  const tableId = uid('chart-table');
  const plot = h('div.chart__plot', { role: 'img', 'aria-labelledby': titleId, 'aria-describedby': summaryId });
  const tableHost = h('div.chart__table', { id: tableId, hidden: true });
  const toggle = h('button.btn.btn--quiet.chart__toggle', { type: 'button', 'aria-expanded': 'false', 'aria-controls': tableId }, L('Voir le tableau', 'Show the table'));
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? L('Masquer le tableau', 'Hide the table') : L('Voir le tableau', 'Show the table');
    tableHost.hidden = !open;
    if (open && !tableHost.firstChild) tableHost.append(dataTable(title, table));
  });
  const el = h(
    'figure.chart',
    null,
    h('div.chart__head', null, h('h3.chart__title', { id: titleId }, title), toggle),
    h('p.chart__summary', { id: summaryId }, summary),
    extra ?? null,
    plot,
    tableHost
  );
  return { el, plot };
}

function dataTable(caption: string, spec: TableSpec): HTMLElement {
  return h(
    'div.chart__table-scroll',
    { tabindex: '0', role: 'region', 'aria-label': L(`Tableau : ${caption}`, `Table: ${caption}`) },
    h(
      'table.data-table',
      null,
      h('caption.sr-only', null, caption),
      h('thead', null, h('tr', null, spec.head.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', null, spec.rows().map((r) => h('tr', null, r.map((c, i) => (i === 0 ? h('th', { scope: 'row' }, c) : h('td', null, c))))))
    )
  );
}

/** The legend reads the current hour while nothing is pointed at, instead of a row of dashes. */
function restLegend(u: uPlot): void {
  if (!u.setLegend || (u.cursor.left ?? -1) >= 0) return;
  const now = Date.now() / 1000;
  const time = u.data[0];
  if (!time.length || now < time[0] || now > time[time.length - 1]) return;
  u.setLegend({ idx: u.valToIdx(now) }, false);
}

/** What the charts draw with, read together: each one on its own would make the browser lay out a page being filled. */
const CHART_TOKENS = [
  ...['--font-sans', '--color-accent', '--color-surface-solid', '--color-chart-axis', '--color-chart-grid', '--color-chart-night', '--color-chart-now'],
  ...['wind', 'gust', 'temp', 'dew', 'precip', 'pressure', 'band', 'member', 1, 2, 3, 4, 5, 6, 7].map((s) => `--series-${s}`)
];

export interface ChartGroupOptions {
  /** Time window shared by the charts of the tab: they zoom and pan together. */
  window?: TimeWindow;
  /** Hour shown on the map (UNIX seconds), or null for now. */
  selected?: () => number | null;
}

/** Owns the uPlot instances of one tab render: sizes them with their host, destroys them together. */
export class ChartGroup {
  /** Zone of the place, for the window's day presets. */
  zone: DayZone = 0;
  private plots = new Set<uPlot>();
  private watcher: IntersectionObserver | null = null;
  /** What to do when a chart's place comes near the screen or leaves it. */
  private places = new Map<Element, (near: boolean, width?: number) => void>();
  private stops: (() => void)[] = [];
  private frame = 0;
  private disposed = false;

  constructor(private options: ChartGroupOptions = {}) {
    for (const name of CHART_TOKENS) token(name);
    const win = options.window;
    // Several finger moves can land in one frame: the charts are redrawn once
    if (win)
      this.stops.push(
        win.subscribe(() => {
          if (!this.frame) this.frame = requestAnimationFrame(() => this.applyWindow());
        })
      );
  }

  /** The period on screen, shared by the charts of the tab. */
  get window(): TimeWindow | undefined {
    return this.options.window;
  }

  /** Called when that period changes, until the charts go away. */
  onWindow(fn: () => void): void {
    if (this.options.window) this.stops.push(this.options.window.subscribe(fn));
  }

  private applyWindow(): void {
    this.frame = 0;
    const span = this.options.window?.span;
    if (span && !this.disposed) for (const p of this.plots) p.setScale?.('x', span);
  }

  /** Redraw the canvases with the same data (the map's hour moved). */
  redraw(): void {
    for (const p of this.plots) p.redraw?.(false);
  }

  /**
   * Add a chart. It is built when its place comes near the screen and freed when it goes away: a tab
   * has up to six, and a phone closes a page that keeps them all.
   */
  async add(host: HTMLElement, make: (width: number) => uPlot.Options, data: uPlot.AlignedData): Promise<void> {
    const U = await loadUPlot();
    if (this.disposed) return;
    const win = this.options.window;
    if (win && data[0].length > 1) {
      // Up to the last hour with a value: « Tout » must not end on an empty stretch
      const last = Math.max(1, ...data.slice(1).map((s) => lastIndex(s as Values)));
      win.include(data[0][0], data[0][last], this.zone);
      host.tabIndex = 0;
      host.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight + - 0');
      const onKey = (e: KeyboardEvent) => {
        if (!e.ctrlKey && !e.metaKey && !e.altKey && win.key(e.key)) e.preventDefault();
      };
      host.addEventListener('keydown', onKey);
      this.stops.push(() => host.removeEventListener('keydown', onKey));
    }
    let free: (() => void) | null = null;
    const near = (on: boolean, width?: number) => {
      if (on && !free && !this.disposed) free = this.build(U, host, make, data, width);
      else if (!on && free) {
        host.style.minHeight = `${host.offsetHeight || parseInt(host.style.minHeight) || 0}px`;
        free();
        free = null;
      }
    };
    this.stops.push(() => {
      free?.();
      free = null;
    });
    if (typeof IntersectionObserver !== 'function') return near(true);
    // For its height alone: the width is measured once the chart is built
    const o = make(MIN_CHART_WIDTH);
    host.style.minHeight = `${o.height + (o.legend?.show === false ? 0 : LEGEND_PX)}px`;
    this.watcher ??= new IntersectionObserver((entries) => {
      // Measured together, before the first chart changes the page
      const widths = entries.map((e) => (e.isIntersecting ? widthOf(e.target as HTMLElement) : 0));
      entries.forEach((e, i) => this.places.get(e.target)?.(e.isIntersecting, widths[i]));
    }, { root: scrollerOf(host), rootMargin: CHART_AHEAD });
    this.places.set(host, near);
    this.watcher.observe(host);
  }

  /** Build one chart now; returns what frees it. */
  private build(U: typeof uPlot, host: HTMLElement, make: (width: number) => uPlot.Options, data: uPlot.AlignedData, width = widthOf(host)): () => void {
    const opts = make(width);
    const win = this.options.window;
    const stops: (() => void)[] = [];
    if (this.options.selected) opts.plugins = [...(opts.plugins ?? []), selectedPlugin(this.options.selected)];
    opts.hooks = { ...opts.hooks, setCursor: [...(opts.hooks?.setCursor ?? []), restLegend] };
    const plot = new U(opts, data, host);
    this.plots.add(plot);
    restLegend(plot);
    if (win && data[0].length > 1) {
      if (win.span) plot.setScale?.('x', win.span);
      if (plot.over) stops.push(attachGestures(plot.over, win));
    }
    if (typeof ResizeObserver === 'function') {
      let last = width;
      const ro = new ResizeObserver(() => {
        const w = Math.max(MIN_CHART_WIDTH, host.clientWidth);
        if (Math.abs(w - last) < 2) return;
        last = w;
        plot.setSize({ width: w, height: opts.height });
      });
      ro.observe(host);
      stops.push(() => ro.disconnect());
    }
    return () => {
      for (const s of stops) s();
      this.plots.delete(plot);
      // Safari keeps the memory of a removed canvas for a while, unless it has no size
      const canvas = host.querySelector('canvas');
      plot.destroy();
      if (canvas) canvas.width = canvas.height = 0;
    };
  }

  destroy(): void {
    this.disposed = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    for (const s of this.stops) s();
    this.stops = [];
    this.watcher?.disconnect();
    this.watcher = null;
    this.places.clear();
  }
}

// ---------------------------------------------------------------------------------------------
// Tab loading states

export function skeleton(count = 2): HTMLElement {
  return h(
    'div.tab-skeleton',
    { 'aria-busy': 'true', role: 'status' },
    h('span.sr-only', null, L('Chargement des prévisions', 'Loading the forecast')),
    Array.from({ length: count }, () => h('div.skeleton.skeleton--chart'))
  );
}

export function emptyState(text: string): HTMLElement {
  return h('div.state', { role: 'status' }, h('p', null, text));
}

export function staleBanner(fetchedAt: number): HTMLElement {
  return h('p.tab-stale', { role: 'status' }, icon(ICONS.info), L(`Données hors ligne du ${formatFetchedAt(fetchedAt)}`, `Offline data from ${formatFetchedAt(fetchedAt)}`));
}

export function errorState(ctx: AppContext, err: unknown, retry: () => void): HTMLElement {
  const button = h('button.btn', { type: 'button', onclick: retry }, icon(ICONS.refresh), L('Réessayer', 'Try again'));
  if (err instanceof RateLimitedError) {
    ctx.notices.rateLimited(err, retry);
    const until = Date.now() + err.retryAfterSeconds * 1000;
    const wait = h('p.small', null);
    const node = h(
      'div.state.state--error',
      { role: 'alert' },
      h('p', null, err.local ? L('Kornog a atteint la part de l’offre gratuite qu’il s’autorise pour cet appareil.', 'Kornog has used the share of the free service it allows itself on this device.') : L('Open-Meteo limite temporairement les requêtes depuis votre connexion.', 'Open-Meteo is temporarily limiting requests from your connection.')),
      wait,
      button
    );
    const tick = () => {
      if (!node.isConnected && wait.textContent) return void clearInterval(timer);
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      wait.textContent = left > 0 ? L(`Nouvel essai possible dans ${formatWait(left)}.`, `You can try again in ${formatWait(left)}.`) : L('Vous pouvez réessayer.', 'You can try again.');
      if (left === 0) clearInterval(timer);
    };
    const timer = setInterval(tick, 1000);
    tick();
    return node;
  }
  const message =
    err instanceof UpstreamError
      ? L(`Open-Meteo a refusé la demande (${err.message}).`, `Open-Meteo refused the request (${err.message}).`)
      : L('Impossible de joindre Open-Meteo. Vérifiez votre connexion.', 'Cannot reach Open-Meteo. Check your connection.');
  return h('div.state.state--error', { role: 'alert' }, h('p', null, message), button);
}

/** Hour shown on the map in UNIX seconds, null while it follows the clock. */
export function mapTime(ctx: AppContext): number | null {
  const iso = ctx.store?.get().time;
  return iso ? Date.parse(iso) / 1000 : null;
}

/** What a tab reports back to the panel. */
export interface PlaceCallbacks {
  /** Called with the response's time zone (IANA name and abbreviation) once known. */
  onZone?: (tz: string, abbreviation?: string) => void;
  /** Whether the place is the home port or a favourite, and when that changes. */
  kept?: { is: () => boolean; subscribe: (f: () => void) => () => void };
}

/** Report the time zone of an Open-Meteo response. */
export function reportZone(cb: PlaceCallbacks | undefined, d: Partial<OpenMeteoHourly> & { timezone_abbreviation?: string }): void {
  if (d?.timezone) cb?.onZone?.(d.timezone, d.timezone_abbreviation);
}

export interface LoaderOptions<T> {
  /** Performs the request (through ctx.client). */
  fetch: () => Promise<Result<T>>;
  /** Draws the loaded data into `body` (cleared first). */
  draw: (data: T, body: HTMLElement, charts: ChartGroup) => void | Promise<void>;
  /** Message when the data holds nothing for this place, or null. */
  empty?: (data: T) => string | null;
  /** Treat this error as « no data here » instead of a failure. */
  emptyOnError?: (err: unknown) => string | null;
  /** What the device can work out by itself, shown under the failure. */
  withoutData?: () => HTMLElement | null;
  skeletonCount?: number;
  /** Time charts: zoomable together, opening on this preset. */
  zoom?: Preset;
  /** Called once per successful load. */
  onLoaded?: (data: T) => void;
  /**
   * A smaller request that is drawn the moment it lands, before the main one: the wind first.
   * The skeleton stays below it for what is still pending; the main result replaces it. A failure
   * here is silent (the main request carries on and reports its own errors).
   */
  early?: {
    fetch: () => Promise<Result<unknown>>;
    draw: (data: any, body: HTMLElement) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
}

/**
 * Loading lifecycle of one tab: skeleton, then the charts, an empty state or an error with
 * « Réessayer »; offline (stale) results carry their date.
 */
export class TabLoader<T> {
  readonly el: HTMLElement;
  private content: HTMLElement;
  private data: Result<T> | null = null;
  private window: TimeWindow | undefined;
  private bar: ZoomBar | undefined;
  private stopTime: (() => void) | undefined;
  private charts: ChartGroup;
  private seq = 0;
  private disposed = false;
  /** Tab left: nothing is drawn until render() is called again. */
  private suspended = false;

  constructor(private ctx: AppContext, private opts: LoaderOptions<T>, top?: HTMLElement) {
    this.el = h('div.tab-body');
    if (top) this.el.append(top);
    this.content = h('div.tab-content', { 'aria-live': 'polite' });
    this.el.append(this.content);
    if (opts.zoom) {
      this.window = new TimeWindow(opts.zoom);
      this.bar = createZoomBar(this.window);
      this.stopTime = ctx.store?.on(['time'], () => this.charts.redraw());
    }
    this.charts = this.newCharts();
  }

  private newCharts(): ChartGroup {
    return new ChartGroup({ window: this.window, selected: this.window ? () => mapTime(this.ctx) : undefined });
  }

  async load(): Promise<void> {
    const seq = ++this.seq;
    this.charts.destroy();
    clear(this.content);
    this.content.append(skeleton(this.opts.skeletonCount));
    // The skeleton shows where; the map loading bar shows that the app is working
    this.ctx.loading.begin('tab');
    let failed = false;
    let mainDone = false;
    const early = this.opts.early;
    if (early) {
      this.ctx.loading.begin('tab-early');
      early.fetch().then(
        (r) => {
          if (this.disposed || this.suspended || seq !== this.seq || mainDone) return;
          const body = h('div.tab-charts');
          clear(this.content);
          if (r.stale) this.content.append(staleBanner(r.fetchedAt));
          this.content.append(body, skeleton(Math.max(1, (this.opts.skeletonCount ?? 2) - 1)));
          try {
            early.draw(r.data, body);
          } catch (e) {
            console.error(e);
          }
        },
        () => undefined
      ).finally(() => this.ctx.loading.end('tab-early'));
    }
    try {
      const result = await this.opts.fetch();
      mainDone = true;
      if (this.disposed || seq !== this.seq) return;
      this.data = result;
      this.opts.onLoaded?.(result.data);
      // Tab left meanwhile: keep the data, draw when it is shown again
      if (!this.suspended) this.render();
    } catch (err) {
      if (this.disposed || seq !== this.seq) return;
      if ((err as { name?: string })?.name === 'AbortError') return;
      const emptyText = this.opts.emptyOnError?.(err);
      failed = !emptyText;
      clear(this.content);
      this.content.append(emptyText ? emptyState(emptyText) : errorState(this.ctx, err, () => void this.load()));
      const known = failed ? this.opts.withoutData?.() : null;
      if (known) this.content.append(known);
    } finally {
      if (failed) this.ctx.loading.fail('tab');
      else this.ctx.loading.end('tab');
    }
  }

  /** Leaving the tab: destroy the uPlot instances and their observers, and drop the drawn DOM. */
  suspend(): void {
    if (this.suspended || this.disposed) return;
    this.suspended = true;
    this.charts.destroy();
    this.charts = this.newCharts();
    clear(this.content);
  }

  render(): void {
    if (this.disposed) return;
    const resumed = this.suspended;
    this.suspended = false;
    if (!this.data) {
      // Back on a tab whose request is still pending: the skeleton again
      if (resumed && !this.content.firstChild) this.content.append(skeleton(this.opts.skeletonCount));
      return;
    }
    this.charts.destroy();
    this.charts = this.newCharts();
    clear(this.content);
    const { data, stale, fetchedAt } = this.data;
    const emptyText = this.opts.empty?.(data);
    if (emptyText) {
      this.content.append(emptyState(emptyText));
      return;
    }
    if (stale) this.content.append(staleBanner(fetchedAt));
    const body = h('div.tab-charts');
    if (this.bar) this.content.append(this.bar.el);
    this.content.append(body);
    void Promise.resolve(this.opts.draw(data, body, this.charts)).catch((err) => {
      console.error(err);
      clear(this.content);
      this.content.append(h('div.state.state--error', { role: 'alert' }, h('p', null, L('Ce graphique n’a pas pu être affiché.', 'This graph could not be displayed.'))));
    });
  }

  destroy(): void {
    this.disposed = true;
    this.stopTime?.();
    this.bar?.destroy();
    this.charts.destroy();
  }
}

/** One data-table row per time step: first column is the local date and hour. */
export function timeRows(time: number[], tz: string, columns: ((i: number) => string)[], step = 1): string[][] {
  const rows: string[][] = [];
  // From the current hour: nobody scrolls through the night before to read the morning. A copy
  // whose hours are all past is shown whole.
  const now = Date.now() / 1000 - 3600;
  const first = Math.max(0, time.findIndex((t) => t > now));
  for (let i = first; i < time.length; i += step) rows.push([formatDayHour(time[i], tz), ...columns.map((c) => c(i))]);
  return rows;
}
