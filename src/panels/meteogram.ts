/**
 * Prévision tab: one 16-day hourly forecast (best match) drawn as a meteogram with a daily
 * summary row above it.
 */
import { dayKey, type DayZone } from '../data/day';
import type uPlot from 'uplot';
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost } from '../data/point-client';
import { convert, formatValue, unitLabel, type UnitKind, type UnitPrefs } from '../data/units';
import { h } from '../ui/dom';
import {
  arrowsPlugin,
  barSeries,
  baseOptions,
  chartCard,
  extent,
  formatDay,
  formatWeekday,
  horizonPlugin,
  lineSeries,
  nightPlugin,
  nowPlugin,
  reportZone,
  TabLoader,
  timeRows,
  token,
  type ChartGroup,
  type OpenMeteoHourly,
  type PlaceCallbacks,
  type TabView,
  type Values
} from './charts';

export interface ForecastResponse extends OpenMeteoHourly {
  elevation?: number;
  hourly: Record<string, Values>;
}

export const FORECAST_VARIABLES = [
  'temperature_2m',
  'dew_point_2m',
  'precipitation',
  'rain',
  'showers',
  'snowfall',
  'wind_speed_10m',
  'wind_gusts_10m',
  'wind_direction_10m',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'pressure_msl',
  'is_day'
] as const;

const FORECAST_DAYS = 16;

/** Meteogram series in the user's units; null marks a gap (missing hour or past the horizon). */
export interface MeteogramData {
  /** UNIX seconds. */
  time: number[];
  temperature: Values;
  dewPoint: Values;
  /** Liquid part (rain + showers), water equivalent. */
  rain: Values;
  /** Solid part (precipitation − rain − showers), water equivalent. */
  snow: Values;
  precipitation: Values;
  windSpeed: Values;
  windGusts: Values;
  /** Degrees the wind blows from. */
  windDirection: Values;
  cloudLow: Values;
  cloudMid: Values;
  cloudHigh: Values;
  pressure: Values;
  isDay: Values;
  /** Last index where the model has data (temperature), −1 when none. */
  lastIndex: number;
}

function series(hourly: Record<string, Values>, key: string, length: number): Values {
  const v = hourly[key];
  return Array.isArray(v) ? v.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null)) : new Array<number | null>(length).fill(null);
}

function converted(values: Values, kind: UnitKind, prefs: UnitPrefs): Values {
  return values.map((v) => (v === null ? null : convert(v, kind, prefs)));
}

/** Split a forecast response (wind in m/s, `timeformat=unixtime`) into converted meteogram series. */
export function prepareMeteogram(response: ForecastResponse, prefs: UnitPrefs): MeteogramData {
  const hourly = response.hourly;
  const time = (hourly.time ?? []).map((t) => Number(t));
  const n = time.length;
  const get = (k: string) => series(hourly, k, n);
  const precipitation = get('precipitation');
  const hasLiquid = Array.isArray(hourly.rain) || Array.isArray(hourly.showers);
  const rainRaw = get('rain');
  const showersRaw = get('showers');
  const liquid: Values = precipitation.map((p, i) => {
    if (p === null) return null;
    if (!hasLiquid) return p;
    return Math.min(p, (rainRaw[i] ?? 0) + (showersRaw[i] ?? 0));
  });
  const solid: Values = precipitation.map((p, i) => (p === null ? null : Math.max(0, p - (liquid[i] ?? 0))));
  const temperatureRaw = get('temperature_2m');
  let last = -1;
  for (let i = n - 1; i >= 0; i--)
    if (temperatureRaw[i] !== null) {
      last = i;
      break;
    }
  return {
    time,
    temperature: converted(temperatureRaw, 'temperature', prefs),
    dewPoint: converted(get('dew_point_2m'), 'temperature', prefs),
    rain: converted(liquid, 'precipitation', prefs),
    snow: converted(solid, 'precipitation', prefs),
    precipitation: converted(precipitation, 'precipitation', prefs),
    windSpeed: converted(get('wind_speed_10m'), 'speed', prefs),
    windGusts: converted(get('wind_gusts_10m'), 'speed', prefs),
    windDirection: get('wind_direction_10m'),
    cloudLow: get('cloud_cover_low'),
    cloudMid: get('cloud_cover_mid'),
    cloudHigh: get('cloud_cover_high'),
    pressure: converted(get('pressure_msl'), 'pressure', prefs),
    isDay: get('is_day'),
    lastIndex: last
  };
}

export interface DaySummary {
  /** UNIX seconds of the first hour of the local day present in the data. */
  start: number;
  min: number | null;
  max: number | null;
  precipitation: number;
  gust: number | null;
}

/**
 * Local-day aggregates (in the units of `data`): min/max temperature, total precipitation, max gust.
 * `zone` is the place's IANA zone (follows daylight saving) or a fixed UTC offset in seconds.
 */
export function dailySummary(data: MeteogramData, zone: DayZone, fallbackOffsetSeconds = 0): DaySummary[] {
  const days = new Map<string, DaySummary>();
  data.time.forEach((t, i) => {
    if (data.temperature[i] === null && data.precipitation[i] === null) return;
    const key = dayKey(t, zone, fallbackOffsetSeconds);
    let d = days.get(key);
    if (!d) {
      d = { start: t, min: null, max: null, precipitation: 0, gust: null };
      days.set(key, d);
    }
    const temp = data.temperature[i];
    if (temp !== null) {
      d.min = d.min === null ? temp : Math.min(d.min, temp);
      d.max = d.max === null ? temp : Math.max(d.max, temp);
    }
    d.precipitation += data.precipitation[i] ?? 0;
    const g = data.windGusts[i];
    if (g !== null) d.gust = d.gust === null ? g : Math.max(d.gust, g);
  });
  return [...days.values()];
}

// ---------------------------------------------------------------------------------------------
// Formatting in user units: values in MeteogramData are already converted, so format with
// identity conversions and the user's unit label.

const NUMBER = new Map<number, Intl.NumberFormat>();
export function num(v: number, decimals: number): string {
  let f = NUMBER.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    NUMBER.set(decimals, f);
  }
  const s = f.format(v);
  return /^-0([,.]0*)?$/.test(s) ? s.slice(1) : s;
}

/** Format an already-converted value with the user's unit. */
export function fmtConverted(v: number | null | undefined, kind: UnitKind, prefs: UnitPrefs, rate = false): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const unit = unitLabel(kind, prefs, rate);
  let d = 0;
  if (kind === 'precipitation') d = prefs.precipitation === 'in' ? 2 : Math.abs(v) < 10 ? 1 : 0;
  else if (kind === 'speed') d = prefs.speed === 'ms' && Math.abs(v) < 10 ? 1 : 0;
  else if (kind === 'pressure') d = prefs.pressure === 'inHg' ? 2 : 0;
  else if (kind === 'waveHeight' || kind === 'length') d = 1;
  else if (kind === 'concentration') d = Math.abs(v) < 10 ? 1 : 0;
  const n = num(v, d);
  if (kind === 'temperature' || kind === 'percent' || kind === 'direction') return `${n}${unit}`;
  return unit ? `${n} ${unit}` : n;
}

// ---------------------------------------------------------------------------------------------
// Tab

export function forecastUrl(lat: number, lon: number): string {
  return buildUrl(API.forecast, {
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: [...FORECAST_VARIABLES],
    models: 'best_match',
    forecast_days: FORECAST_DAYS,
    timezone: 'auto',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
}

export function createForecastTab(ctx: AppContext, place: { lat: number; lon: number }, cb?: PlaceCallbacks): TabView {
  const loader = new TabLoader<ForecastResponse>(ctx, {
    skeletonCount: 3,
    fetch: () =>
      ctx.client.get<ForecastResponse>(forecastUrl(place.lat, place.lon), {
        cost: estimateCost({ variables: FORECAST_VARIABLES.length, days: FORECAST_DAYS }),
        ttlMs: 30 * 60_000
      }),
    empty: (d) => (!d.hourly?.time?.length ? 'Pas de prévision disponible pour ce point.' : null),
    onLoaded: (d) => reportZone(cb, d),
    draw: (d, body, charts) => drawMeteogram(ctx, d, body, charts)
  });
  void loader.load();
  return { el: loader.el, render: () => loader.render(), destroy: () => loader.destroy() };
}

function rainSummary(days: DaySummary[], tz: string): string {
  if (!days.length) return '';
  const wettest = days.reduce((a, b) => (b.precipitation > a.precipitation ? b : a));
  const total = days.reduce((s, d) => s + d.precipitation, 0);
  if (wettest.precipitation < 0.5 * (total > 0 ? 1 : 0) || total < 1) return 'pas de pluie notable';
  return `pluie surtout ${formatWeekday(wettest.start, tz)}`;
}

async function drawMeteogram(ctx: AppContext, response: ForecastResponse, body: HTMLElement, charts: ChartGroup): Promise<void> {
  const prefs = ctx.settings.get().units;
  const m = prepareMeteogram(response, prefs);
  const zone = { tz: response.timezone, offset: response.utc_offset_seconds };
  const tz = zone.tz;
  const sync = `meteogram-${response.timezone}-${m.time[0]}`;
  const days = dailySummary(m, zone.tz || zone.offset, zone.offset);
  const t = (v: number | null) => fmtConverted(v, 'temperature', prefs);
  const p = (v: number | null, rate = false) => fmtConverted(v, 'precipitation', prefs, rate);
  const s = (v: number | null) => fmtConverted(v, 'speed', prefs);

  // Daily summary row
  body.append(
    h(
      'ol.day-strip',
      { 'aria-label': 'Résumé par jour' },
      days.map((d) =>
        h(
          'li.day-strip__day',
          null,
          h('span.day-strip__name', null, formatDay(d.start, tz)),
          h('span.day-strip__temps', null, h('span.day-strip__min', null, t(d.min)), h('span.day-strip__max', null, t(d.max))),
          h('span.day-strip__rain', null, h('span.sr-only', null, 'Précipitations '), p(d.precipitation)),
          h('span.day-strip__gust', null, 'rafales ', s(d.gust))
        )
      )
    )
  );

  const end = m.lastIndex >= 0 && m.lastIndex < m.time.length - 1 ? [{ t: m.time[m.lastIndex], label: 'fin des données du modèle' }] : [];
  const common = [nightPlugin(m.time, m.isDay), nowPlugin(), horizonPlugin(end)];
  const tempExt = extent([...m.temperature, ...m.dewPoint]);
  const rows = (cols: ((i: number) => string)[]) => () => timeRows(m.time.slice(0, m.lastIndex + 1), tz, cols);

  // Temperature and dew point
  const tempCard = chartCard(
    'Température et point de rosée',
    tempExt ? `Températures de ${t(extent(m.temperature)?.[0] ?? null)} à ${t(extent(m.temperature)?.[1] ?? null)}, ${rainSummary(days, tz)}.` : 'Pas de données de température.',
    { head: ['Heure', `Température (${unitLabel('temperature', prefs)})`, `Point de rosée (${unitLabel('temperature', prefs)})`], rows: rows([(i) => t(m.temperature[i]), (i) => t(m.dewPoint[i])]) }
  );
  body.append(tempCard.el);
  const fmtT = (v: number) => t(v);
  await charts.add(
    tempCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 180, yLabel: unitLabel('temperature', prefs), yFormat: (v) => num(v, 0), sync });
      o.series.push(
        lineSeries({ label: 'Température', colour: token('--series-temp'), width: 2.5, format: fmtT }),
        lineSeries({ label: 'Point de rosée', colour: token('--series-dew'), width: 1.5, dash: [5, 4], format: fmtT })
      );
      o.plugins = common;
      return o;
    },
    [m.time, m.temperature, m.dewPoint]
  );

  // Precipitation
  const totalRain = days.reduce((a, d) => a + d.precipitation, 0);
  const snowTotal = m.snow.reduce<number>((a, v) => a + (v ?? 0), 0);
  const precipCard = chartCard(
    'Précipitations',
    totalRain < 0.1
      ? 'Pas de précipitations prévues.'
      : `Cumul de ${p(totalRain)} sur la période${snowTotal >= 0.1 ? `, dont ${p(snowTotal)} sous forme de neige (équivalent en eau)` : ''}, ${rainSummary(days, tz)}.`,
    {
      head: ['Heure', `Pluie (${unitLabel('precipitation', prefs)})`, `Neige, équivalent en eau (${unitLabel('precipitation', prefs)})`],
      rows: rows([(i) => p(m.rain[i]), (i) => p(m.snow[i])])
    },
    legendKey([
      ['Pluie', '--series-precip'],
      ['Neige', '--series-6']
    ])
  );
  body.append(precipCard.el);
  const rainBars = await barSeries({ label: 'Pluie', colour: token('--series-precip'), format: (v) => p(v, true) });
  const snowBars = await barSeries({ label: 'Neige', colour: token('--series-6'), format: (v) => p(v, true) });
  // Snow bars stack on top of rain: draw the total behind, rain in front.
  const stackedSnow = m.rain.map((r, i) => (r === null && m.snow[i] === null ? null : (r ?? 0) + (m.snow[i] ?? 0)));
  await charts.add(
    precipCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 130, yLabel: unitLabel('precipitation', prefs, true), yFormat: (v) => num(v, prefs.precipitation === 'in' ? 2 : 1), sync, yRange: [0, null] });
      o.series.push({ ...snowBars, value: (_u, _v, _s, idx) => (idx === null || idx === undefined ? '—' : p(m.snow[idx], true)) }, rainBars);
      o.plugins = common;
      return o;
    },
    [m.time, stackedSnow, m.rain]
  );

  // Wind
  const windExt = extent(m.windGusts) ?? extent(m.windSpeed);
  const windCard = chartCard(
    'Vent et rafales',
    windExt ? `Vent moyen jusqu’à ${s(extent(m.windSpeed)?.[1] ?? null)}, rafales jusqu’à ${s(windExt[1])}. Flèches dans le sens où souffle le vent : un vent d’ouest (O) pointe vers l’est.` : 'Pas de données de vent.',
    {
      head: ['Heure', `Vent (${unitLabel('speed', prefs)})`, `Rafales (${unitLabel('speed', prefs)})`, 'Direction'],
      rows: rows([(i) => s(m.windSpeed[i]), (i) => s(m.windGusts[i]), (i) => formatValue(m.windDirection[i], 'direction', prefs)])
    }
  );
  body.append(windCard.el);
  await charts.add(
    windCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 160, yLabel: unitLabel('speed', prefs), yFormat: (v) => num(v, 0), sync, yRange: [0, null] });
      o.series.push(
        lineSeries({ label: 'Vent', colour: token('--series-wind'), width: 2, format: s }),
        lineSeries({ label: 'Rafales', colour: token('--series-gust'), width: 1.5, dash: [5, 4], format: s })
      );
      o.plugins = [...common, arrowsPlugin(m.time, m.windDirection, 'from', token('--series-wind'))];
      return o;
    },
    [m.time, m.windSpeed, m.windGusts]
  );

  // Cloud cover bands
  const meanCloud = (v: Values) => {
    const ok = v.filter((x): x is number => x !== null);
    return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
  };
  const cloudCard = chartCard(
    'Nébulosité par étage',
    `Couverture moyenne : basse ${formatValue(meanCloud(m.cloudLow), 'percent', prefs)}, moyenne ${formatValue(meanCloud(m.cloudMid), 'percent', prefs)}, haute ${formatValue(meanCloud(m.cloudHigh), 'percent', prefs)}. Plus la bande est sombre, plus le ciel est couvert.`,
    {
      head: ['Heure', 'Basse (%)', 'Moyenne (%)', 'Haute (%)'],
      rows: rows([(i) => formatValue(m.cloudLow[i], 'percent', prefs), (i) => formatValue(m.cloudMid[i], 'percent', prefs), (i) => formatValue(m.cloudHigh[i], 'percent', prefs)])
    }
  );
  body.append(cloudCard.el);
  const pct = (v: number) => formatValue(v, 'percent', prefs);
  await charts.add(
    cloudCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 96, yFormat: (v) => (['Basse', 'Moyenne', 'Haute'][Math.round(v - 0.5)] ?? ''), sync, yRange: [0, 3] });
      const axis = o.axes![1];
      axis.splits = () => [0.5, 1.5, 2.5];
      axis.grid = { show: false };
      const hidden = { paths: () => null, points: { show: false } };
      o.series.push(
        { ...lineSeries({ label: 'Basse', colour: token('--series-7'), format: pct }), ...hidden },
        { ...lineSeries({ label: 'Moyenne', colour: token('--series-7'), format: pct }), ...hidden },
        { ...lineSeries({ label: 'Haute', colour: token('--series-7'), format: pct }), ...hidden }
      );
      o.plugins = [...common, cloudBandsPlugin(m.time, [m.cloudLow, m.cloudMid, m.cloudHigh])];
      return o;
    },
    [m.time, m.cloudLow, m.cloudMid, m.cloudHigh]
  );

  // Pressure
  const pExt = extent(m.pressure);
  const pressFmt = (v: number | null) => fmtConverted(v, 'pressure', prefs);
  const pressureCard = chartCard(
    'Pression au niveau de la mer',
    pExt ? `Pression de ${pressFmt(pExt[0])} à ${pressFmt(pExt[1])}.` : 'Pas de données de pression.',
    { head: ['Heure', `Pression (${unitLabel('pressure', prefs)})`], rows: rows([(i) => pressFmt(m.pressure[i])]) }
  );
  body.append(pressureCard.el);
  await charts.add(
    pressureCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 120, yLabel: unitLabel('pressure', prefs), yFormat: (v) => num(v, prefs.pressure === 'inHg' ? 2 : 0), sync });
      o.series.push(lineSeries({ label: 'Pression', colour: token('--series-pressure'), width: 2, format: pressFmt }));
      o.plugins = common;
      return o;
    },
    [m.time, m.pressure]
  );
}

function cloudBandsPlugin(time: number[], layers: Values[]): uPlot.Plugin {
  return {
    hooks: {
      draw: (u: uPlot) => {
        const { ctx } = u;
        const base = token('--series-7');
        const half = time.length > 1 ? (time[1] - time[0]) / 2 : 1800;
        ctx.save();
        ctx.fillStyle = base;
        layers.forEach((layer, row) => {
          const y0 = u.valToPos(row + 0.95, 'y', true);
          const y1 = u.valToPos(row + 0.05, 'y', true);
          for (let i = 0; i < time.length; i++) {
            const v = layer[i];
            if (v === null || v <= 0) continue;
            const x0 = u.valToPos(time[i] - half, 'x', true);
            const x1 = u.valToPos(time[i] + half, 'x', true);
            ctx.globalAlpha = Math.min(1, v / 100) * 0.85;
            ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
          }
        });
        ctx.restore();
      }
    }
  };
}

/** Small colour key for charts whose uPlot legend would be misleading. */
export function legendKey(items: [label: string, tokenName: string, dashed?: boolean][]): HTMLElement {
  return h(
    'ul.chart__key',
    { 'aria-hidden': 'true' },
    items.map(([label, tokenName, dashed]) =>
      h('li', null, h('span.chart__swatch', { class: dashed ? 'chart__swatch--dashed' : '', style: `--swatch: var(${tokenName})` }), label)
    )
  );
}
