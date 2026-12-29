/**
 * Modèles tab, first block: one row per model, one column per hour, each cell with the wind, the
 * gusts and the direction. Read down a column, it shows where the models agree.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { compass, formatNumber, unitLabel } from '../data/units';
import { h, token } from '../ui/dom';
import { cellColours, spreadOver } from './cell-colour';
import { formatDay, formatDayHour, lastIndex, mapTime, type Values } from './charts';
import { fromCompass } from './sailing';
import { buildColumns } from './table-model';
import { createWideTable, pad, type Range } from './wide-table';

export interface ModelWind {
  name: string;
  /** « run 22/12, 03 UTC », or empty. */
  run: string;
  wind: Values;
  gust: Values;
  dir: Values;
}

/** Smallest arc holding all these directions, degrees. */
export function directionSpread(dirs: number[]): number {
  if (dirs.length < 2) return 0;
  const s = dirs.map((d) => ((d % 360) + 360) % 360).sort((a, b) => a - b);
  let gap = 360 - s[s.length - 1] + s[0];
  for (let i = 1; i < s.length; i++) gap = Math.max(gap, s[i] - s[i - 1]);
  return 360 - gap;
}

/** Under this (5 kt) a direction means little: light airs turn all day. */
const LIGHT = 2.6;

/** How far apart the models are on the wind direction, over the next 24 hours. */
export function disagreement(time: number[], models: ModelWind[], now: number, tz: string): string {
  const known = (i: number) => models.filter((m) => (m.wind[i] ?? 0) >= LIGHT && typeof m.dir[i] === 'number');
  let spread = 0;
  let at = -1;
  time.forEach((t, i) => {
    if (t < now - 3600 || t > now + 24 * 3600) return;
    const ms = known(i);
    if (ms.length < 2) return;
    const x = directionSpread(ms.map((m) => m.dir[i] as number));
    if (at < 0 || x > spread) {
      spread = x;
      at = i;
    }
  });
  if (at < 0) return '';
  if (spread < 20) return L('Direction : les modèles s’accordent à moins de 20° sur 24 h, hors vent faible.', 'Direction: the models agree to within 20° over 24 h, light winds aside.');
  const each = known(at)
    .map((m) => `${m.name} ${compass(m.dir[at] as number)}`)
    .join(', ');
  return L(
    `Direction : jusqu’à ${Math.round(spread)}° d’écart dans les 24 h, ${formatDayHour(time[at], tz)} (${each}).`,
    `Direction: up to ${Math.round(spread)}° apart in the next 24 h, ${formatDayHour(time[at], tz)} (${each}).`
  );
}

export interface ModelWindTable {
  el: HTMLElement;
  start: () => void;
  syncTime: () => void;
  /** A line under the table and a few words under the name of each model, once they are known. */
  note: (line: HTMLElement, each: string[]) => void;
}

/**
 * Insert under `above` without moving what is read further down: where the insertion is out of sight
 * above, the scroll follows it (some browsers do so by themselves, others not).
 */
function keepingReader(above: HTMLElement, insert: () => void): void {
  let scroller = above.parentElement;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const next = above.nextElementSibling;
  if (!scroller || !next || above.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top) return insert();
  const before = next.getBoundingClientRect().top;
  insert();
  scroller.scrollTop += next.getBoundingClientRect().top - before;
}

export function modelWindTable(ctx: AppContext, time: number[], tz: string, models: ModelWind[]): ModelWindTable {
  const prefs = ctx.settings.get().units;
  const mode = ctx.store.get().palette ?? 'default';
  const surface = token('--color-surface-solid') || '#ffffff';
  const ends = models.map((m) => lastIndex(m.wind));
  const now = Date.now() / 1000;
  const all = buildColumns(time, 1, tz, Math.max(...ends));
  // Past hours are of no use to compare; a forecast kept from an earlier day is still shown whole
  const ahead = all.filter((c) => c.t > now - 3600);
  const columns = ahead.length ? ahead : all;
  const unit = unitLabel('speed', prefs);
  // One range for all the models: the same wind has the same colour on each row
  const spread = spreadOver('wind', models.flatMap((m) => columns.map((c) => m.wind[c.i])));

  let notes: string[] = [];
  const noteOf = (mi: number) => (notes[mi] ? h('small.model-wind__note', null, notes[mi]) : null);

  const syncTime = () => {
    const table = wide.table;
    if (!table) return;
    for (const c of table.querySelectorAll('.is-picked')) c.classList.remove('is-picked');
    const t = mapTime(ctx);
    const k = t === null ? -1 : columns.findIndex((c) => Math.abs(c.t - t) <= 1800);
    if (k < 0) return;
    for (const r of [...table.rows].slice(1)) wide.cell(r, k)?.classList.add('is-picked');
  };
  const wide = createWideTable({
    label: L('Vent par modèle, heure par heure, défilement horizontal', 'Wind by model, hour by hour, scrolls sideways'),
    onPick: (k) => ctx.store.update({ time: new Date(columns[k].t * 1000).toISOString() }),
    onDraw: syncTime
  });

  const build = ({ from, to }: Range): HTMLTableElement => {
    const view = columns.slice(from, to);
    const row = (first: HTMLElement, cells: HTMLElement[]) => h('tr', null, first, pad(from), cells, pad(columns.length - to));
    const days: { day: string; t: number; n: number }[] = [];
    for (const c of view) {
      const d = days[days.length - 1];
      if (d?.day === c.day) d.n++;
      else days.push({ day: c.day, t: c.t, n: 1 });
    }
    const body = models.map((m, mi) => {
      const cells: HTMLElement[] = [];
      for (const c of view) {
        if (c.i > ends[mi]) break;
        const v = m.wind[c.i];
        const g = m.gust[c.i];
        const d = m.dir[c.i];
        if (v === null || v === undefined) {
          cells.push(h('td', null, h('span', { 'aria-hidden': 'true' }, '–'), h('span.sr-only', null, L('donnée manquante', 'no data'))));
          continue;
        }
        const col = cellColours('wind', mode, spread(v), surface);
        cells.push(
          h(
            'td.is-coloured.is-trio',
            { style: `background: ${col.background}; color: ${col.color}` },
            h('b', null, formatNumber(v, 'speed', prefs)),
            h('small', null, h('span.sr-only', null, L('rafales ', 'gusts ')), typeof g === 'number' ? formatNumber(g, 'speed', prefs) : '–'),
            typeof d === 'number'
              ? h('small', { title: `${fromCompass(d)}, ${Math.round(d)}°` }, h('span.table-arrow', { 'aria-hidden': 'true', style: `transform: rotate(${Math.round(d + 180)}deg)` }, '↑'), compass(d))
              : null
          )
        );
      }
      const rest = view.length - cells.length;
      if (rest > 0) cells.push(h('td.is-absent', { colSpan: rest }, h('span', null, ends[mi] < 0 ? L('Rien pour ce lieu', 'Nothing for this place') : L(`Fin de ${m.name}, ${formatDayHour(time[ends[mi]], tz)}`, `End of ${m.name}, ${formatDayHour(time[ends[mi]], tz)}`))));
      return row(h('th', { scope: 'row' }, h('span', null, m.name), m.run ? h('small', null, m.run) : null, noteOf(mi)), cells);
    });
    return h(
      'table.wg.wg--models',
      { 'aria-colcount': String(columns.length + 1) },
      h('caption.sr-only', null, L(`Vent, rafales et direction par modèle, en ${unit}`, `Wind, gusts and direction by model, in ${unit}`)),
      h(
        'thead',
        null,
        row(h('td'), days.map((d) => h('th', { scope: 'colgroup', colSpan: d.n }, h('span', null, formatDay(d.t, tz))))),
        row(
          h('th', { scope: 'row' }, L('Heure', 'Time')),
          view.map((c, i) =>
            h(
              'th',
              { scope: 'col', class: Math.abs(c.t - now) <= 1800 ? 'is-now' : undefined },
              h('button', { type: 'button', tabindex: i === 0 ? '0' : '-1', 'aria-label': L(`${formatDayHour(c.t, tz)} : caler la carte`, `${formatDayHour(c.t, tz)}: set the chart to this time`), dataset: { k: String(from + i) } }, String(c.hour).padStart(2, '0'))
            )
          )
        )
      ),
      h('tbody', null, body)
    ) as HTMLTableElement;
  };

  const summary = disagreement(time, models, now, tz);
  const el = h(
    'section.forecast-table.model-wind',
    { 'aria-label': L('Vent par modèle', 'Wind by model') },
    h('h3.chart__title', null, L(`Vent, rafales et direction (${unit})`, `Wind, gusts and direction (${unit})`)),
    summary ? h('p.chart__summary', null, summary) : null,
    wide.el,
    h(
      'p.forecast-table__legend',
      null,
      L('Dans chaque case : vent moyen, rafales, provenance du vent. Open-Meteo interpole les heures des modèles dont le pas est de 3 h ou plus. Si le vent varie peu, les couleurs sont écartées pour montrer les différences : elles ne sont alors plus celles de la carte. Touchez une colonne pour caler la carte sur cette heure.', 'In each cell: mean wind, gusts, where the wind comes from. Open-Meteo fills in the hours of models with a step of 3 h or more. When the wind varies little, the colours are spread apart to show the differences: they are then no longer those of the chart. Tap a column to set the chart to that time.')
    )
  );
  const note = (line: HTMLElement, each: string[]) => {
    notes = each;
    // Under the table, which a finger may be on: it does not move
    keepingReader(wide.el, () => wide.el.after(line));
    // The names only: a redraw would take the finger's scroll and the focus
    [...(wide.table?.tBodies[0]?.rows ?? [])].forEach((r, mi) => {
      const small = noteOf(mi);
      if (small) r.cells[0].append(small);
    });
  };
  return { el, note, start: () => void (columns.length && wide.show(columns, build, 0)), syncTime };
}
