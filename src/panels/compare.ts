/**
 * Modèles tab: up to six point models side by side, from one multi-model request. The wind comes
 * first, hour by hour with gusts and direction, each model with its run; then the charts.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { bboxContains, DEFAULT_COMPARE, frenchFirst, METEO_FRANCE_FIRST_API, POINT_MODELS, type PointModel } from '../data/catalogue';
import { API, buildUrl, estimateCost, type Result } from '../data/point-client';
import { convert, unitLabel, type UnitKind } from '../data/units';
import { h, token } from '../ui/dom';
import {
  baseOptions,
  chartCard,
  extent,
  horizonPlugin,
  lastIndex,
  lineSeries,
  nowPlugin,
  reportZone,
  TabLoader,
  timeRows,
  type ChartGroup,
  type OpenMeteoHourly,
  type PlaceCallbacks,
  type TabView,
  type Values
} from './charts';
import { fmtConverted, num, yFloor } from './meteogram';
import { createModelRight, type RightInput } from './model-right';
import { modelWindTable, type ModelWindTable } from './model-wind';
import { fetchRun, runText } from './sources';

export const MAX_COMPARE = 6;
const VARIABLES = ['wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m', 'precipitation', 'temperature_2m'] as const;
/** Two weeks: beyond, the request weighs more and the models have little left to say. */
const MAX_DAYS = 14;
const SERIES_TOKENS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6'];

interface CompareResponse extends OpenMeteoHourly {
  hourly: Record<string, Values>;
}

interface CompareData {
  forecast: CompareResponse;
  /** Model api id → run initialisation time (UNIX seconds), when known. */
  runs: Record<string, number | null>;
  models: PointModel[];
  stale: boolean;
}

/**
 * One model's series from a multi-model response: variables come back as `<variable>_<model>`,
 * except when a single model was requested.
 */
export function modelSeries(hourly: Record<string, Values>, variable: string, model: string, single: boolean): Values {
  const v = hourly[`${variable}_${model}`] ?? (single ? hourly[variable] : undefined);
  return Array.isArray(v) ? v.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null)) : [];
}

/** Running total that stays null where the model has no data. */
export function cumulative(values: Values): Values {
  let sum = 0;
  return values.map((v) => {
    if (v === null) return null;
    sum += v;
    return sum;
  });
}

function displayName(m: PointModel): string {
  return m.label.replace(/\s*\((?:IA|AI)\)\s*$/, '');
}

/** Name that holds in a table row. */
function shortName(m: PointModel): string {
  return displayName(m).replace(/\s*\(AROME\/ARPEGE\)$/, '').replace('UK Met Office', 'UKMO').replace('MeteoSwiss ', '');
}

/** Météo-France first, then the order of the choice. */
const ordered = (apis: string[]) => frenchFirst(apis, (a) => a, METEO_FRANCE_FIRST_API);

/** Where the joined Météo-France answer starts with AROME. */
const AROME_ZONE: [number, number, number, number] = [-12, 37.5, 16, 55.4];

/** Data set whose run is shown: the joined Météo-France answer starts with AROME near France. */
function runDomain(m: PointModel, place: { lat: number; lon: number }): string | undefined {
  return m.api === 'meteofrance_seamless' && bboxContains(AROME_ZONE, place.lon, place.lat) ? 'meteofrance_arome_france_hd' : m.runDomain;
}

function covers(m: PointModel, lat: number, lon: number): boolean {
  return m.region === null || bboxContains(m.region, lon, lat);
}

export function createCompareTab(ctx: AppContext, place: { lat: number; lon: number }, cb?: PlaceCallbacks): TabView {
  const available = (api: string) => {
    const m = POINT_MODELS.find((x) => x.api === api);
    return !!m && covers(m, place.lat, place.lon);
  };
  const initial = ctx.settings.get().compareModels.length ? ctx.settings.get().compareModels : DEFAULT_COMPARE;
  let selected = initial.filter(available).slice(0, MAX_COMPARE);
  if (!selected.length) selected = DEFAULT_COMPARE.filter(available).slice(0, MAX_COMPARE);
  selected = ordered(selected);

  const status = h('p.small.muted.compare__status', { 'aria-live': 'polite' });
  // Météo-France (AROME/ARPEGE) first, like the model picker
  const chips = frenchFirst(POINT_MODELS, (m) => m.api, METEO_FRANCE_FIRST_API).map((m) => {
    const inZone = covers(m, place.lat, place.lon);
    const chip = h(
      'button.chip',
      {
        type: 'button',
        'aria-pressed': String(selected.includes(m.api)),
        disabled: !inZone,
        title: inZone ? undefined : L('Ce modèle ne couvre pas ce point', 'This model does not cover this point')
      },
      displayName(m),
      m.ai ? h('span.badge', null, L('IA', 'AI')) : null,
      inZone ? null : h('span.sr-only', null, L(' (hors zone)', ' (outside its area)'))
    );
    chip.addEventListener('click', () => toggle(m.api, chip));
    return chip;
  });
  const controls = h(
    'div.tab-controls.tab-controls--stack',
    null,
    h('div.chip-group', { role: 'group', 'aria-label': L(`Modèles comparés (${MAX_COMPARE} au plus)`, `Models compared (${MAX_COMPARE} at most)`) }, chips),
    status
  );

  /** Marks the map's hour in the wind table on screen. */
  let syncTable: (() => void) | null = null;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const toggle = (api: string, chip: HTMLButtonElement) => {
    const on = selected.includes(api);
    if (on && selected.length === 1) {
      status.textContent = L('Gardez au moins un modèle.', 'Keep at least one model.');
      return;
    }
    if (!on && selected.length >= MAX_COMPARE) {
      status.textContent = L(`${MAX_COMPARE} modèles au plus : retirez-en un d’abord.`, `${MAX_COMPARE} models at most: remove one first.`);
      return;
    }
    selected = on ? selected.filter((x) => x !== api) : ordered([...selected, api]);
    chip.setAttribute('aria-pressed', String(!on));
    status.textContent = L(`${selected.length} modèle${selected.length > 1 ? 's' : ''} sélectionné${selected.length > 1 ? 's' : ''}.`, `${selected.length} model${selected.length === 1 ? '' : 's'} selected.`);
    ctx.settings.update({ compareModels: [...selected] });
    // Wait for the user to finish toggling before spending a request.
    clearTimeout(debounce);
    debounce = setTimeout(() => void loader.load(), 600);
  };

  const fetchAll = async (): Promise<Result<CompareData>> => {
    const models = selected.map((api) => POINT_MODELS.find((m) => m.api === api)!).filter(Boolean);
    const days = Math.min(MAX_DAYS, Math.max(...models.map((m) => m.days)));
    const url = buildUrl(API.forecast, {
      latitude: place.lat.toFixed(4),
      longitude: place.lon.toFixed(4),
      hourly: [...VARIABLES],
      models: models.map((m) => m.api),
      forecast_days: days,
      timezone: 'auto',
      wind_speed_unit: 'ms',
      timeformat: 'unixtime'
    });
    const runsP = Promise.all(
      models.map(async (m): Promise<[string, number | null]> => {
        const domain = runDomain(m, place);
        return [m.api, domain ? await fetchRun(ctx, domain) : null];
      })
    );
    const forecast = await ctx.client.get<CompareResponse>(url, {
      cost: estimateCost({ variables: VARIABLES.length, models: models.length, days }),
      ttlMs: 30 * 60_000
    });
    const runs = Object.fromEntries(await runsP);
    return { data: { forecast: forecast.data, runs, models, stale: forecast.stale }, stale: forecast.stale, fetchedAt: forecast.fetchedAt };
  };

  const right = createModelRight(ctx, place);
  const loader = new TabLoader<CompareData>(
    ctx,
    {
      skeletonCount: 3,
      zoom: 'all',
      fetch: fetchAll,
      empty: (d) => (!d.forecast.hourly?.time?.length ? L('Pas de prévision disponible pour ce point.', 'No forecast available for this point.') : null),
      onLoaded: (d) => reportZone(cb, d.forecast),
      draw: (d, body, charts) => drawCompare(ctx, d, body, charts, (table, input) => {
          syncTable = table.syncTime;
          right.show(input, table.note);
        })
    },
    controls
  );
  void loader.load();
  const stopTime = ctx.store?.on(['time'], () => syncTable?.());
  return {
    el: loader.el,
    render: () => loader.render(),
    suspend: () => {
      syncTable = null;
      right.leave();
      loader.suspend();
    },
    destroy: () => {
      stopTime?.();
      clearTimeout(debounce);
      right.leave();
      loader.destroy();
    }
  };
}

async function drawCompare(ctx: AppContext, d: CompareData, body: HTMLElement, charts: ChartGroup, onTable: (table: ModelWindTable, input: RightInput) => void): Promise<void> {
  const prefs = ctx.settings.get().units;
  const { forecast, models, runs } = d;
  const time = forecast.hourly.time.map(Number);
  const zone = { tz: forecast.timezone, offset: forecast.utc_offset_seconds };
  charts.zone = zone.tz || zone.offset;
  const sync = `compare-${time[0]}-${models.map((m) => m.api).join()}`;
  const single = models.length === 1;
  const names = models.map((m) => {
    const run = runText(runs[m.api]);
    return `${displayName(m)}${m.ai ? L(' (IA)', ' (AI)') : ''}${run ? `, ${run}` : ''}`;
  });
  const colours = models.map((_, i) => token(SERIES_TOKENS[i % SERIES_TOKENS.length]));

  const missing = models.filter((m) => !modelSeries(forecast.hourly, 'wind_speed_10m', m.api, single).some((v) => v !== null));
  if (missing.length) body.append(h('p.small.muted', null, L(`Pas de données pour ce point : ${missing.map(displayName).join(', ')}.`, `No data for this point: ${missing.map(displayName).join(', ')}.`)));

  // Wind, gusts and direction, hour by hour: what a sailor compares
  const get = (variable: string, m: PointModel) => modelSeries(forecast.hourly, variable, m.api, single);
  const table = modelWindTable(
    ctx,
    time,
    zone.tz,
    models.map((m) => ({ name: shortName(m), run: runText(runs[m.api]), wind: get('wind_speed_10m', m), gust: get('wind_gusts_10m', m), dir: get('wind_direction_10m', m) }))
  );
  // Above the zoom bar, which only moves the charts
  (body.parentElement ?? body).prepend(table.el);
  table.start();
  onTable(table, { of: forecast, time, stale: d.stale, models: models.map((m) => ({ api: m.api, name: shortName(m), speed: get('wind_speed_10m', m), dir: get('wind_direction_10m', m) })) });

  const chart = async (title: string, variable: string, kind: UnitKind, transform: (v: Values) => Values, describe: (series: Values[]) => string, rate = false) => {
    const series = models.map((m) => transform(modelSeries(forecast.hourly, variable, m.api, single).map((v) => (v === null ? null : convert(v, kind, prefs)))));
    const f = (v: number | null) => fmtConverted(v, kind, prefs, rate);
    const last = Math.max(...series.map(lastIndex));
    const ends = series
      .map((s, i) => ({ t: time[lastIndex(s)], label: '', colour: colours[i], ends: lastIndex(s) >= 0 && lastIndex(s) < time.length - 1 }))
      .filter((e) => e.ends);
    const none = series.flatMap((s, i) => (lastIndex(s) < 0 ? [shortName(models[i])] : []));
    const card = chartCard(title, `${describe(series)}${none.length && none.length < models.length ? L(` Non fourni par ${none.join(', ')}.`, ` Not provided by ${none.join(', ')}.`) : ''}${ends.length ? L(' Trait vertical pointillé : fin des données du modèle de cette couleur.', ' Dotted vertical line: end of the data of the model in that colour.') : ''}`, {
      head: [L('Heure', 'Time'), ...names.map((n) => `${n} (${unitLabel(kind, prefs, rate)})`)],
      rows: () => timeRows(time.slice(0, last + 1), zone.tz, series.map((s) => (i: number) => f(s[i])), 3)
    });
    body.append(card.el);
    await charts.add(
      card.plot,
      (width) => {
        const o = baseOptions({ zone, width, height: 210, minSpan: yFloor(kind, prefs), yLabel: unitLabel(kind, prefs, rate), yFormat: (v) => num(v, kind === 'precipitation' ? 1 : 0), sync, yRange: kind === 'temperature' ? [null, null] : [0, null] });
        series.forEach((_, i) => o.series.push(lineSeries({ label: `${displayName(models[i])}${models[i].ai ? L(' (IA)', ' (AI)') : ''}`, colour: colours[i], width: i === 0 ? 2.5 : 1.75, dash: models[i].ai ? [6, 3] : undefined, format: f })));
        o.plugins = [nowPlugin(), horizonPlugin(ends)];
        return o;
      },
      [time, ...series]
    );
  };

  const spread = (series: Values[], fmt: (v: number | null) => string, what: string) => {
    const ext = series.map(extent).filter((e): e is [number, number] => !!e);
    if (!ext.length) return L('Pas de données.', 'No data.');
    const lo = Math.min(...ext.map((e) => e[0]));
    const hi = Math.max(...ext.map((e) => e[1]));
    return L(`${what} de ${fmt(lo)} à ${fmt(hi)} selon les modèles.`, `${what} from ${fmt(lo)} to ${fmt(hi)} depending on the model.`);
  };
  await chart(L('Vent moyen', 'Mean wind'), 'wind_speed_10m', 'speed', (v) => v, (s) => spread(s, (v) => fmtConverted(v, 'speed', prefs), L('Vent', 'Wind')));
  await chart(L('Rafales', 'Gusts'), 'wind_gusts_10m', 'speed', (v) => v, (s) => spread(s, (v) => fmtConverted(v, 'speed', prefs), L('Rafales', 'Gusts')));
  await chart(L('Cumul des précipitations', 'Total precipitation'), 'precipitation', 'precipitation', cumulative, (s) => {
    const totals = s.map((v, i) => [names[i], extent(v)?.[1] ?? null] as const).filter(([, v]) => v !== null) as [string, number][];
    if (!totals.length) return L('Pas de données.', 'No data.');
    const wet = totals.reduce((a, b) => (b[1] > a[1] ? b : a));
    const dry = totals.reduce((a, b) => (b[1] < a[1] ? b : a));
    return L(`Cumul de ${fmtConverted(dry[1], 'precipitation', prefs)} (${dry[0]}) à ${fmtConverted(wet[1], 'precipitation', prefs)} (${wet[0]}) sur l’horizon de chaque modèle.`, `Total from ${fmtConverted(dry[1], 'precipitation', prefs)} (${dry[0]}) to ${fmtConverted(wet[1], 'precipitation', prefs)} (${wet[0]}) over the range of each model.`);
  });
  await chart(L('Température', 'Temperature'), 'temperature_2m', 'temperature', (v) => v, (s) => spread(s, (v) => fmtConverted(v, 'temperature', prefs), L('Températures', 'Temperatures')));
}
