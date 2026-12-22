/**
 * Modèles tab: up to six point models on the same temperature, precipitation and wind charts,
 * from one multi-model forecast request. Each legend entry carries the model's run time.
 */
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

export const MAX_COMPARE = 6;
const VARIABLES = ['temperature_2m', 'precipitation', 'wind_speed_10m'] as const;
const SERIES_TOKENS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6'];

interface CompareResponse extends OpenMeteoHourly {
  hourly: Record<string, Values>;
}

interface CompareData {
  forecast: CompareResponse;
  /** Model api id → run initialisation time (UNIX seconds), when known. */
  runs: Record<string, number | null>;
  models: PointModel[];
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

/** « run 06 UTC » from the run initialisation time in UNIX seconds. */
export function runLabel(init: number | null | undefined): string {
  if (init === null || init === undefined || !Number.isFinite(init)) return '';
  return `run ${String(new Date(init * 1000).getUTCHours()).padStart(2, '0')} UTC`;
}

function displayName(m: PointModel): string {
  return m.label.replace(/\s*\(IA\)\s*$/, '');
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
        title: inZone ? undefined : 'Ce modèle ne couvre pas ce point'
      },
      displayName(m),
      m.ai ? h('span.badge', null, 'IA') : null,
      inZone ? null : h('span.sr-only', null, ' (hors zone)')
    );
    chip.addEventListener('click', () => toggle(m.api, chip));
    return chip;
  });
  const controls = h(
    'div.tab-controls.tab-controls--stack',
    null,
    h('div.chip-group', { role: 'group', 'aria-label': `Modèles comparés (${MAX_COMPARE} au plus)` }, chips),
    status
  );

  let debounce: ReturnType<typeof setTimeout> | undefined;
  const toggle = (api: string, chip: HTMLButtonElement) => {
    const on = selected.includes(api);
    if (on && selected.length === 1) {
      status.textContent = 'Gardez au moins un modèle.';
      return;
    }
    if (!on && selected.length >= MAX_COMPARE) {
      status.textContent = `${MAX_COMPARE} modèles au plus : retirez-en un d’abord.`;
      return;
    }
    selected = on ? selected.filter((x) => x !== api) : [...selected, api];
    chip.setAttribute('aria-pressed', String(!on));
    status.textContent = `${selected.length} modèle${selected.length > 1 ? 's' : ''} sélectionné${selected.length > 1 ? 's' : ''}.`;
    ctx.settings.update({ compareModels: [...selected] });
    // Wait for the user to finish toggling before spending a request.
    clearTimeout(debounce);
    debounce = setTimeout(() => void loader.load(), 600);
  };

  const fetchAll = async (): Promise<Result<CompareData>> => {
    const models = selected.map((api) => POINT_MODELS.find((m) => m.api === api)!).filter(Boolean);
    const days = Math.min(16, Math.max(...models.map((m) => m.days)));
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
        if (!m.runDomain) return [m.api, null];
        try {
          const r = await ctx.client.get<{ last_run_initialisation_time?: number }>(API.runMeta(m.runDomain), { cost: 0, ttlMs: 10 * 60_000 });
          return [m.api, r.data.last_run_initialisation_time ?? null];
        } catch {
          return [m.api, null];
        }
      })
    );
    const forecast = await ctx.client.get<CompareResponse>(url, {
      cost: estimateCost({ variables: VARIABLES.length, models: models.length, days }),
      ttlMs: 30 * 60_000
    });
    const runs = Object.fromEntries(await runsP);
    return { data: { forecast: forecast.data, runs, models }, stale: forecast.stale, fetchedAt: forecast.fetchedAt };
  };

  const loader = new TabLoader<CompareData>(
    ctx,
    {
      skeletonCount: 3,
      zoom: 'all',
      fetch: fetchAll,
      empty: (d) => (!d.forecast.hourly?.time?.length ? 'Pas de prévision disponible pour ce point.' : null),
      onLoaded: (d) => reportZone(cb, d.forecast),
      draw: (d, body, charts) => drawCompare(ctx, d, body, charts)
    },
    controls
  );
  void loader.load();
  return {
    el: loader.el,
    render: () => loader.render(),
    suspend: () => loader.suspend(),
    destroy: () => {
      clearTimeout(debounce);
      loader.destroy();
    }
  };
}

async function drawCompare(ctx: AppContext, d: CompareData, body: HTMLElement, charts: ChartGroup): Promise<void> {
  const prefs = ctx.settings.get().units;
  const { forecast, models, runs } = d;
  const time = forecast.hourly.time.map(Number);
  const zone = { tz: forecast.timezone, offset: forecast.utc_offset_seconds };
  charts.zone = zone.tz || zone.offset;
  const sync = `compare-${time[0]}-${models.map((m) => m.api).join()}`;
  const single = models.length === 1;
  const names = models.map((m) => {
    const run = runLabel(runs[m.api]);
    return `${displayName(m)}${m.ai ? ' (IA)' : ''}${run ? `, ${run}` : ''}`;
  });
  const colours = models.map((_, i) => token(SERIES_TOKENS[i % SERIES_TOKENS.length]));

  const missing = models.filter((m) => !modelSeries(forecast.hourly, 'temperature_2m', m.api, single).some((v) => v !== null));
  if (missing.length) body.append(h('p.small.muted', null, `Pas de données pour ce point : ${missing.map(displayName).join(', ')}.`));

  const chart = async (title: string, variable: string, kind: UnitKind, transform: (v: Values) => Values, describe: (series: Values[]) => string, rate = false) => {
    const series = models.map((m) => transform(modelSeries(forecast.hourly, variable, m.api, single).map((v) => (v === null ? null : convert(v, kind, prefs)))));
    const f = (v: number | null) => fmtConverted(v, kind, prefs, rate);
    const last = Math.max(...series.map(lastIndex));
    const ends = series
      .map((s, i) => ({ t: time[lastIndex(s)], label: lastIndex(s) >= 0 && lastIndex(s) < time.length - 1 ? `fin des données : ${displayName(models[i])}` : '', colour: colours[i] }))
      .filter((e) => e.label);
    const card = chartCard(title, describe(series), {
      head: ['Heure', ...names.map((n) => `${n} (${unitLabel(kind, prefs, rate)})`)],
      rows: () => timeRows(time.slice(0, last + 1), zone.tz, series.map((s) => (i: number) => f(s[i])), 3)
    });
    body.append(card.el);
    await charts.add(
      card.plot,
      (width) => {
        const o = baseOptions({ zone, width, height: 210, minSpan: yFloor(kind, prefs), yLabel: unitLabel(kind, prefs, rate), yFormat: (v) => num(v, kind === 'precipitation' ? 1 : 0), sync, yRange: kind === 'temperature' ? [null, null] : [0, null] });
        series.forEach((_, i) => o.series.push(lineSeries({ label: names[i], colour: colours[i], width: i === 0 ? 2.5 : 1.75, dash: models[i].ai ? [6, 3] : undefined, format: f })));
        o.plugins = [nowPlugin(), horizonPlugin(ends)];
        return o;
      },
      [time, ...series]
    );
  };

  const spread = (series: Values[], fmt: (v: number | null) => string, what: string) => {
    const ext = series.map(extent).filter((e): e is [number, number] => !!e);
    if (!ext.length) return 'Pas de données.';
    const lo = Math.min(...ext.map((e) => e[0]));
    const hi = Math.max(...ext.map((e) => e[1]));
    return `${what} de ${fmt(lo)} à ${fmt(hi)} selon les modèles.`;
  };
  await chart('Température', 'temperature_2m', 'temperature', (v) => v, (s) => spread(s, (v) => fmtConverted(v, 'temperature', prefs), 'Températures'));
  await chart('Cumul des précipitations', 'precipitation', 'precipitation', cumulative, (s) => {
    const totals = s.map((v, i) => [names[i], extent(v)?.[1] ?? null] as const).filter(([, v]) => v !== null) as [string, number][];
    if (!totals.length) return 'Pas de données.';
    const wet = totals.reduce((a, b) => (b[1] > a[1] ? b : a));
    const dry = totals.reduce((a, b) => (b[1] < a[1] ? b : a));
    return `Cumul de ${fmtConverted(dry[1], 'precipitation', prefs)} (${dry[0]}) à ${fmtConverted(wet[1], 'precipitation', prefs)} (${wet[0]}) sur l’horizon de chaque modèle.`;
  });
  await chart('Vent moyen', 'wind_speed_10m', 'speed', (v) => v, (s) => spread(s, (v) => fmtConverted(v, 'speed', prefs), 'Vent'));
}
