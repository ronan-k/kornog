/**
 * The hour-by-hour table, in the manner of Windguru: one column per hour, one row per parameter,
 * wind, waves, rain and temperature on the map's own palettes. One model at a time, named, with the
 * hour it ends; « Comparer » adds a wind row per model. Nothing is asked for until it is chosen:
 * the automatic blend is the forecast already loaded.
 */
import { wavesOutside } from '../data/tides';
import { L } from '../i18n';
import type { AppContext } from '../app';
import type { ModelInfo } from '../data/catalogue';
import { estimateCost, type Result } from '../data/point-client';
import { compass, formatNumber, unitLabel, type UnitKind } from '../data/units';
import { POINT_MODELS } from '../data/catalogue';
import { parseStoredObject, safeStorage } from '../state/storage';
import { solarElevation } from '../timeline/sun';
import { clear, h, token, uid } from '../ui/dom';
import { cellColours, spreadOver } from './cell-colour';
import { errorState, formatDay, formatDayHour, mapTime, skeleton, staleBanner } from './charts';
import { fromCompass } from './sailing';
import type { MarineResponse } from './marine';
import { fetchRun, runText, sourceText, withRun, WAVE_MODEL, type Sources } from './sources';
import { createWideTable, pad, type Range } from './wide-table';
import {
  buildColumns,
  cleanSeries,
  COMPARE_DAYS,
  COMPARE_VARIABLES,
  compareModels,
  compareRows,
  compareUrl,
  gustAt,
  lastWithData,
  rainAt,
  TABLE_VARIABLES,
  tableDays,
  tableModels,
  tableSeries,
  tableUrl,
  type Column,
  type CompareRow,
  type Step,
  type TableResponse,
  type TableSeries
} from './table-model';

type Values = (number | null)[];

/** The blend Open-Meteo makes itself: already loaded for the charts, so it costs nothing. */
export const AUTO = 'auto';
const KEY = 'kornog.table.v1';
const HOUR = 3600;

export interface TableData {
  forecast: TableResponse | null;
  sea: MarineResponse | null;
  seaSettled: boolean;
  retrySea?: (() => void) | null;
  rest: 'ready' | 'pending' | 'failed';
  /** Models behind the automatic forecast; undefined while they are looked for. */
  sources?: Sources | null;
}

export interface TableView {
  el: HTMLElement;
  /** Models behind the automatic blend, shown with the other sources. */
  provenance: HTMLElement;
  update(d: TableData): void;
  refresh(): void;
  /** Mark the hour shown on the map. */
  syncTime(): void;
  scrollToDay(day: string): void;
  /** Drop the drawn table (the tab was left); refresh() brings it back. */
  suspend(): void;
  destroy(): void;
}

interface Choice {
  model: string;
  step: Step;
  compare: boolean;
}

interface Loaded<T> {
  key: string;
  result: Result<T> | null;
  error: unknown;
}

export function createForecastTable(ctx: AppContext, place: { lat: number; lon: number }): TableView {
  const storage = safeStorage();
  const models = tableModels(place.lat, place.lon);
  const stored = parseStoredObject(storage?.getItem(KEY));
  const choice: Choice = {
    // A model kept from another coast may not cover this one
    model: models.some((m) => m.id === stored.model) ? (stored.model as string) : AUTO,
    step: stored.step === 3 ? 3 : 1,
    compare: false
  };
  const save = () => {
    try {
      storage?.setItem(KEY, JSON.stringify({ model: choice.model, step: choice.step }));
    } catch {
      // private mode: the choice lasts as long as the panel
    }
  };

  let data: TableData | null = null;
  let own: Loaded<TableResponse> = { key: '', result: null, error: null };
  let compared: Loaded<CompareRow[]> = { key: '', result: null, error: null };
  let disposed = false;
  let suspended = false;
  let columns: Column[] = [];
  /** First column the reader left in sight: a redraw (data, units, theme) must not move it. */
  let keep: number | null = null;
  /** Run of the chosen model, by its id. */
  const runs = new Map<string, number | null>();

  // ------------------------------------------------------------------------------- controls
  const selectId = uid('table-model');
  const french = models.filter((m) => m.provider === 'Météo-France');
  const others = models.filter((m) => m.provider !== 'Météo-France');
  const option = (m: ModelInfo) => h('option', { value: m.id, selected: m.id === choice.model }, `${m.short}, ${m.resolution.replace(/^.* (?:sur la carte|on the chart), (.*) (?:au|at the) point$/, '$1')}`);
  const select = h(
    'select.select',
    { id: selectId, 'aria-label': L('Modèle du tableau', 'Model of the table') },
    h('optgroup', { label: 'Météo-France' }, french.map(option)),
    h('optgroup', { label: L('Autres modèles', 'Other models') }, others.map(option)),
    h('optgroup', { label: L('Plusieurs modèles bout à bout', 'Several models end to end') }, h('option', { value: AUTO, selected: choice.model === AUTO }, L('Automatique', 'Automatic')))
  );
  select.addEventListener('change', () => {
    choice.model = select.value;
    save();
    void loadModel();
  });
  const steps = ([1, 3] as Step[]).map((n) =>
    h('button', { type: 'button', 'aria-pressed': String(choice.step === n), 'aria-label': L(`Une colonne toutes les ${n} h`, `One column every ${n} h`), onclick: () => setStep(n) }, `${n} h`)
  );
  const setStep = (n: Step) => {
    if (choice.step === n) return;
    // Keep the same hour at the left edge
    const first = columns[wide.first]?.t;
    keep = null;
    choice.step = n;
    steps.forEach((b, k) => b.setAttribute('aria-pressed', String(k === (n === 1 ? 0 : 1))));
    save();
    draw();
    if (first !== undefined) scrollToTime(first);
  };
  const compareButton = h('button.table-compare', { type: 'button', 'aria-pressed': 'false' }, L('Comparer', 'Compare'));
  compareButton.title = L('Vent et rafales de chaque modèle, l’un sous l’autre', 'Wind and gusts of each model, one below the other');
  compareButton.addEventListener('click', () => {
    choice.compare = !choice.compare;
    compareButton.setAttribute('aria-pressed', String(choice.compare));
    if (choice.compare) void loadCompare();
    else draw();
  });

  const note = h('p.forecast-table__note');
  // The automatic blend says where it comes from under « Sources et limites »; a chosen model, here
  const provenance = h('p.forecast-table__blend');
  const wide = createWideTable({
    label: L('Prévision heure par heure, défilement horizontal', 'Forecast hour by hour, scrolls sideways'),
    onPick: (k) => {
      const c = columns[k];
      if (c) ctx.store.update({ time: new Date(c.t * 1000).toISOString() });
    },
    onDraw: () => syncTime()
  });
  const scroller = wide.el;
  const footer = h('p.forecast-table__legend');
  const el = h(
    'section.forecast-table',
    { 'aria-label': L('Tableau heure par heure', 'Hour-by-hour table') },
    h(
      'div.forecast-table__controls',
      null,
      h('label.forecast-table__model', { for: selectId }, h('span', null, L('Modèle', 'Model')), select),
      h('div.table-steps', { role: 'group', 'aria-label': L('Pas de temps', 'Time step') }, steps),
      compareButton
    ),
    note,
    scroller,
    footer
  );
  scroller.addEventListener('scroll', () => (keep = wide.first), { passive: true });

  // ------------------------------------------------------------------------------- requests
  const loadModel = async () => {
    keep = null;
    const m = models.find((x) => x.id === choice.model);
    if (!m) {
      own = { key: '', result: null, error: null };
      draw();
      return;
    }
    const key = m.id;
    own = { key, result: null, error: null };
    draw();
    if (!runs.has(key)) {
      const domain = POINT_MODELS.find((p) => p.api === m.pointApi)?.runDomain ?? m.domains[0];
      void fetchRun(ctx, domain).then((init) => {
        runs.set(key, init);
        if (!disposed && own.key === key && own.result) draw();
      });
    }
    ctx.loading.begin('table');
    try {
      const result = await ctx.client.get<TableResponse>(tableUrl(m, place.lat, place.lon), { cost: estimateCost({ variables: TABLE_VARIABLES.length, days: tableDays(m) }), ttlMs: 30 * 60_000 });
      if (own.key === key) own = { key, result, error: null };
      ctx.loading.end('table');
    } catch (error) {
      if (own.key === key) own = { key, result: null, error };
      ctx.loading.fail('table');
    }
    if (!disposed && own.key === key) draw();
  };

  const loadCompare = async () => {
    const list = compareModels(place.lat, place.lon);
    if (compared.result) return draw();
    const key = 'on';
    compared = { key, result: null, error: null };
    draw();
    ctx.loading.begin('table-compare');
    try {
      const r = await ctx.client.get<TableResponse>(compareUrl(list, place.lat, place.lon), { cost: estimateCost({ variables: COMPARE_VARIABLES.length, models: list.length, days: COMPARE_DAYS }), ttlMs: 30 * 60_000 });
      compared = { key, result: { ...r, data: compareRows(r.data, list) }, error: null };
      ctx.loading.end('table-compare');
    } catch (error) {
      compared = { key, result: null, error };
      ctx.loading.fail('table-compare');
    }
    if (!disposed) draw();
  };

  // ------------------------------------------------------------------------------- drawing
  const draw = () => {
    if (disposed || suspended) return;
    const at = keep;
    clear(note);
    clear(provenance);
    clear(footer);
    columns = [];
    const auto = choice.model === AUTO;
    const response = auto ? (data?.forecast ?? null) : (own.result?.data ?? null);
    if (!auto && own.error) {
      wide.clear();
      scroller.append(errorState(ctx, own.error, () => void loadModel()));
      return;
    }
    if (!response?.hourly?.time?.length) {
      wide.clear();
      scroller.append(skeleton(1));
      return;
    }
    const s = tableSeries(response);
    const tz = response.timezone;
    const last = lastWithData(s);
    const model = models.find((m) => m.id === choice.model) ?? null;
    if (last < 0) {
      wide.clear();
      note.append(L(`${model?.label ?? 'Ce modèle'} ne donne rien pour ce lieu. Choisissez-en un autre.`, `${model?.label ?? 'This model'} gives nothing for this place. Choose another.`));
      return;
    }
    const end = formatDayHour(s.time[last], tz);
    if (model) {
      if (own.result?.stale) note.append(staleBanner(own.result.fetchedAt));
      const run = runText(runs.get(model.id));
      note.append(h('strong', null, `${model.short}${run ? `, ${run}` : ''}`), L(` : s’arrête ${end}. Rien n’est ajouté au-delà.`, `: ends ${end}. Nothing is added beyond.`));
    } else {
      const src = data?.sources;
      provenance.append(
        h('strong', null, L('Automatique', 'Automatic')),
        src
          ? L(` : ${sourceText(src.segments, src.runs, tz)}, jusqu’à ${end}.`, `: ${sourceText(src.segments, src.runs, tz)}, until ${end}.`)
          : L(` : Open-Meteo met bout à bout les meilleurs modèles du lieu, jusqu’à ${end}${src === null ? ', sans dire lesquels' : ''}.`, `: Open-Meteo joins the best models for the place end to end, until ${end}${src === null ? ', without saying which' : ''}.`),
        L(' Choisissez un modèle pour n’en lire qu’un.', ' Choose a model to read only one.')
      );
    }
    if (data?.sea) (model ? note : provenance).append(L(` Mer : ${withRun(WAVE_MODEL.label, data.sources?.runs ?? {})}, modèle de vagues.`, ` Sea: ${withRun(WAVE_MODEL.label, data.sources?.runs ?? {})}, wave model.`));

    columns = buildColumns(s.time, choice.step, tz, last);
    if (!columns.length) return wide.clear();
    const now = nearest(Date.now() / 1000);
    // One column of the past stays visible, so « now » is not glued to the labels
    const first = at ?? Math.max(0, now - 1);
    wide.show(columns, (range) => buildTable({ s, tz, model, restState: auto ? (data?.rest ?? 'ready') : 'ready', range }), first);
    keep = first;
    footer.append(
      choice.step === 3 ? L('Pas de 3 h : vent à l’heure dite, rafale la plus forte et pluie totale des 3 h précédentes. ', '3 h step: wind at the time shown, strongest gust and total rain of the previous 3 h. ') : L('Pluie et rafales : dans l’heure qui précède. ', 'Rain and gusts: over the hour before. '),
      L('Si une ligne varie peu, ses couleurs sont écartées pour montrer les différences : elles ne sont alors plus celles de la carte. ', 'When a row varies little, its colours are spread apart to show the differences: they are then no longer those of the chart. '),
      L('Touchez une colonne pour caler la carte sur cette heure.', 'Tap a column to set the chart to that time.')
    );
  };

  const nearest = (t: number): number => {
    let best = -1;
    columns.forEach((c, k) => {
      if (best < 0 || Math.abs(c.t - t) < Math.abs(columns[best].t - t)) best = k;
    });
    return best >= 0 && Math.abs(columns[best].t - t) <= choice.step * HOUR ? best : -1;
  };

  const buildTable = ({ s, tz, model, restState, range: { from, to } }: { s: TableSeries; tz: string; model: ModelInfo | null; restState: TableData['rest']; range: Range }): HTMLTableElement => {
    /** Columns in the page, by their number in the whole table. */
    const view = Array.from({ length: to - from }, (_, n) => from + n);
    const line = (first: HTMLElement, cells: HTMLElement[]) => h('tr', null, first, pad(from), cells, pad(columns.length - to));
    const prefs = ctx.settings.get().units;
    const mode = ctx.store.get().palette ?? 'default';
    const surface = token('--color-surface-solid') || '#ffffff';
    const night = columns.map((c) => {
      const day = s.isDay?.[c.i];
      return day === 0 || day === 1 ? day === 0 : solarElevation(new Date(c.t * 1000), place.lat, place.lon) < -0.833;
    });
    const nowCol = nearest(Date.now() / 1000);
    const cls = (k: number, more = '') => [night[k] ? 'is-night' : '', k === nowCol ? 'is-now' : '', columns[k].hour < choice.step ? 'is-daystart' : '', more].filter(Boolean).join(' ') || undefined;
    const missing = () => [h('span', { 'aria-hidden': 'true' }, '–'), h('span.sr-only', null, L('donnée manquante', 'no data'))];
    const head = (label: string, unit = '') => h('th', { scope: 'row' }, h('span', null, label), unit ? h('small', null, unit) : null);

    /** A row of values, or one line of text when there is no series behind it. */
    const row = (label: string, unit: string, series: Values | null, absent: string | (() => Node), cell: (k: number) => HTMLElement) =>
      line(head(label, unit), series ? view.map(cell) : [h('td.is-absent', { colSpan: view.length }, h('span', null, typeof absent === 'string' ? absent : absent()))]);
    const coloured = (palette: string, kind: UnitKind, value: (k: number) => number | null) => {
      // Over the whole row, not the part in the page: colours must not change while it scrolls.
      // Read with the first cell: a row without data has none
      let spread: ((v: number) => number) | null = null;
      return (k: number) => {
        const v = value(k);
        if (v === null) return h('td', { class: cls(k) }, missing());
        spread ??= spreadOver(palette, columns.map((_, i) => value(i)));
        const c = cellColours(palette, mode, spread(v), surface);
        return h('td', { class: cls(k, 'is-coloured'), style: `background: ${c.background}; color: ${c.color}` }, formatNumber(v, kind, prefs));
      };
    };
    const arrow = (series: Values | null) => (k: number) => {
      const v = series?.[columns[k].i] ?? null;
      if (v === null) return h('td', { class: cls(k) }, missing());
      return h('td', { class: cls(k, 'is-dir'), title: `${fromCompass(v)}, ${Math.round(v)}°` }, h('span.table-arrow', { 'aria-hidden': 'true', style: `transform: rotate(${Math.round(v + 180)}deg)` }, '↑'), h('span', null, compass(v)));
    };

    const notGiven = model ? L(`Non fourni par ${model.short}`, `Not provided by ${model.short}`) : L('Non fourni', 'Not provided');
    const restAbsent = restState === 'pending' ? L('Chargement…', 'Loading…') : restState === 'failed' ? L('Non chargé : utilisez « Réessayer » plus bas', 'Not loaded: use “Try again” below') : notGiven;

    // Sea, by hour: it comes from a wave model of its own
    const seaTime = new Map((data?.sea?.hourly.time ?? []).map((t, k) => [Number(t), k]));
    const seaRow = (key: string): Values | null => {
      const v = cleanSeries(data?.sea?.hourly[key]);
      if (!v) return null;
      const out = s.time.map((t) => {
        const k = seaTime.get(t);
        return k === undefined ? null : v[k];
      });
      return out.some((x) => x !== null) ? out : null;
    };
    const wave = seaRow('wave_height');
    const period = seaRow('wave_period');
    const waveDir = seaRow('wave_direction');
    const again = data?.retrySea;
    const seaAbsent = !data?.seaSettled ? L('Chargement…', 'Loading…') : again ? () => h('span', null, L('Mer non chargée. ', 'Sea not loaded. '), h('button.table-retry', { type: 'button', onclick: again }, L('Réessayer', 'Try again'))) : L('Pas de données de mer ici', 'No sea data here');

    // Dry hours are left out of the range: they have no colour
    const rainCell = coloured('precipitation', 'precipitation', (k) => {
      const v = rainAt(s.rain!, columns[k]);
      return v !== null && v < 0.05 ? null : v;
    });

    const speed = unitLabel('speed', prefs);
    const body = h(
      'tbody',
      null,
      row(L('Vent', 'Wind'), speed, s.wind, notGiven, coloured('wind', 'speed', (k) => s.wind![columns[k].i])),
      row(L('Rafales', 'Gusts'), speed, s.gust, notGiven, coloured('wind', 'speed', (k) => gustAt(s.gust!, columns[k]))),
      row('Direction', '', s.dir, notGiven, arrow(s.dir)),
      row(wave && wavesOutside(place.lat, place.lon) ? L('Mer au large', 'Sea outside') : L('Mer', 'Sea'), unitLabel('waveHeight', prefs), wave, seaAbsent, coloured('waves', 'waveHeight', (k) => wave![columns[k].i])),
      wave && period ? row(L('Période', 'Period'), 's', period, seaAbsent, (k) => {
        const v = period[columns[k].i];
        return h('td', { class: cls(k) }, v === null ? missing() : String(Math.round(v)));
      }) : null,
      wave && waveDir ? row(L('Dir. mer', 'Sea dir.'), '', waveDir, seaAbsent, arrow(waveDir)) : null,
      row(L('Pluie', 'Rain'), unitLabel('precipitation', prefs), s.rain, restAbsent, (k) => {
        const v = rainAt(s.rain!, columns[k]);
        if (v !== null && v < 0.05) return h('td', { class: cls(k, 'is-zero') }, '0');
        return rainCell(k);
      }),
      row('Air', unitLabel('temperature', prefs), s.temp, restAbsent, coloured('temperature', 'temperature', (k) => s.temp![columns[k].i])),
      row(L('Nuages', 'Cloud'), '%', s.cloudLow ?? s.cloudMid ?? s.cloudHigh, restAbsent, (k) => {
        const at = (v: Values | null) => v?.[columns[k].i] ?? null;
        const layers: [string, number | null][] = [[L('hauts', 'high'), at(s.cloudHigh)], [L('moyens', 'mid'), at(s.cloudMid)], [L('bas', 'low'), at(s.cloudLow)]];
        if (layers.every(([, v]) => v === null)) return h('td', { class: cls(k) }, missing());
        const text = layers.map(([n, v]) => `${n} ${v === null ? L('inconnus', 'unknown') : L(`${Math.round(v)} %`, `${Math.round(v)}%`)}`).join(', ');
        return h('td', { class: cls(k, 'is-cloud'), title: L(`Nuages ${text}`, `Cloud: ${text}`) }, h('span.table-cloud', { 'aria-hidden': 'true' }, layers.map(([, v]) => h('i', { style: `opacity: ${((v ?? 0) / 100).toFixed(2)}` }))), h('span.sr-only', null, text));
      }),
      row(L('Pression', 'Pressure'), unitLabel('pressure', prefs), s.pressure, restAbsent, (k) => {
        const v = s.pressure![columns[k].i];
        return h('td', { class: cls(k, 'is-small') }, v === null ? missing() : formatNumber(v, 'pressure', prefs));
      })
    );

    // Day headers: the name stays in sight while its hours scroll by
    const days: { day: string; from: number; n: number }[] = [];
    view.forEach((k) => {
      const c = columns[k];
      const d = days[days.length - 1];
      if (d?.day === c.day) d.n++;
      else days.push({ day: c.day, from: k, n: 1 });
    });
    const stop = nowCol >= from && nowCol < to ? nowCol : from;
    const hourButton = (c: Column, k: number) =>
      h('button', { type: 'button', tabindex: k === stop ? '0' : '-1', 'aria-label': L(`${formatDayHour(c.t, tz)} : caler la carte`, `${formatDayHour(c.t, tz)}: set the chart to this time`), dataset: { k: String(k) } }, String(c.hour).padStart(2, '0'));
    const thead = h(
      'thead',
      null,
      line(h('td'), days.map((d) => h('th', { scope: 'colgroup', colSpan: d.n, dataset: { day: d.day } }, h('span', null, formatDay(columns[d.from].t, tz))))),
      line(h('th', { scope: 'row' }, L('Heure', 'Time')), view.map((k) => h('th', { scope: 'col', class: cls(k) }, hourButton(columns[k], k))))
    );
    const t = h('table.wg', { dataset: { step: String(choice.step) }, 'aria-colcount': String(columns.length + 1) }, h('caption.sr-only', null, L(`Prévision ${choice.step === 1 ? 'heure par heure' : 'toutes les 3 heures'}, ${model?.label ?? 'modèles bout à bout'}`, `Forecast ${choice.step === 1 ? 'hour by hour' : 'every 3 hours'}, ${model?.label ?? 'models end to end'}`)), thead, body, choice.compare ? comparison(tz, cls, missing) : null);
    return t;

    function comparison(zone: string, c: typeof cls, none: typeof missing): HTMLElement {
      const absent = (content: Node | string) => h('td.is-absent', { colSpan: view.length }, h('span', null, content));
      const message = (content: Node | string) => line(head(L('Modèles', 'Models')), [absent(content)]);
      if (compared.error) return h('tbody', null, message(h('span', null, L('La comparaison n’a pas pu être chargée. ', 'The comparison could not be loaded. '), h('button.btn', { type: 'button', onclick: () => void loadCompare() }, L('Réessayer', 'Try again')))));
      if (!compared.result) return h('tbody', null, message(L('Chargement de la comparaison…', 'Loading the comparison…')));
      const rows = compared.result.data;
      // One range for all the models: the same wind has the same colour on each row
      const spread = spreadOver('wind', rows.flatMap((r) => columns.map((x) => r.wind.get(x.t))));
      const title = h('tr.wg__group', null, h('th', { scope: 'rowgroup', colSpan: view.length + 3 }, h('span', null, L(`Vent (et rafales) par modèle, en ${speed}`, `Wind (and gusts) by model, in ${speed}`))));
      return h(
        'tbody.wg__compare',
        null,
        title,
        rows.map((r) => {
          const name = h('th', { scope: 'row' }, h('span', null, r.model.short));
          if (r.end === null) return line(name, [absent(L('Rien pour ce lieu', 'Nothing for this place'))]);
          const cells: HTMLElement[] = [];
          let k = from;
          for (; k < to && columns[k].t <= r.end; k++) {
            const v = r.wind.get(columns[k].t);
            const gusts = columns[k].covers.map((_, n) => r.gust.get(columns[k].t - n * HOUR)).filter((x): x is number => x !== undefined);
            if (v === undefined) {
              cells.push(h('td', { class: c(k) }, none()));
              continue;
            }
            const col = cellColours('wind', mode, spread(v), surface);
            const g = gusts.length ? Math.max(...gusts) : null;
            cells.push(h('td', { class: c(k, 'is-coloured is-pair'), style: `background: ${col.background}; color: ${col.color}` }, h('b', null, formatNumber(v, 'speed', prefs)), h('small', null, g === null ? '–' : formatNumber(g, 'speed', prefs))));
          }
          if (k < to) {
            const why = r.limited ? L(`Comparaison limitée à ${COMPARE_DAYS} jours`, `Comparison limited to ${COMPARE_DAYS} days`) : L(`Fin de ${r.model.short}, ${formatDayHour(r.end, zone)}`, `End of ${r.model.short}, ${formatDayHour(r.end, zone)}`);
            cells.push(h('td.is-absent', { colSpan: to - k }, h('span', null, why)));
          }
          return line(name, cells);
        })
      );
    }
  };

  // ------------------------------------------------------------------------------- time
  const syncTime = () => {
    const table = wide.table;
    if (!table) return;
    for (const c of table.querySelectorAll('.is-picked')) c.classList.remove('is-picked');
    const t = mapTime(ctx);
    const k = t === null ? -1 : nearest(t);
    if (k < 0) return;
    const rows = [table.tHead!.rows[1], ...[...table.tBodies].flatMap((b) => [...b.rows])];
    for (const r of rows) wide.cell(r, k)?.classList.add('is-picked');
  };

  const scrollToTime = (t: number) => {
    const k = columns.findIndex((c) => c.t >= t);
    if (k < 0) return;
    keep = Math.max(0, k - 1);
    wide.scrollToColumn(keep);
  };

  if (choice.model !== AUTO) void loadModel();
  return {
    el,
    provenance,
    update: (d) => {
      data = d;
      // Another model's table only takes the sea from this
      draw();
    },
    refresh: () => {
      suspended = false;
      draw();
    },
    syncTime,
    scrollToDay: (day) => {
      const c = columns.find((x) => x.day === day);
      if (c) scrollToTime(c.t);
    },
    suspend: () => {
      suspended = true;
      wide.clear();
    },
    destroy: () => {
      disposed = true;
      wide.clear();
    }
  };
}
