/**
 * Data behind the hour-by-hour table: which columns, what a three-hour step keeps, which models
 * are offered and where each of them ends. Values stay in base units; the view formats them.
 */
import { dayKey } from '../data/day';
import { frenchFirst, MODELS, modelCovers, type ModelInfo } from '../data/catalogue';
import { API, buildUrl } from '../data/point-client';

type Values = (number | null)[];

export interface TableResponse {
  timezone: string;
  utc_offset_seconds: number;
  hourly?: Record<string, Values>;
}

/** One model's series; a field is null when the model does not publish it at all. */
export interface TableSeries {
  time: number[];
  wind: Values | null;
  gust: Values | null;
  dir: Values | null;
  temp: Values | null;
  rain: Values | null;
  cloudLow: Values | null;
  cloudMid: Values | null;
  cloudHigh: Values | null;
  pressure: Values | null;
  isDay: Values | null;
}

/** Finite numbers or null; the whole series is null when it holds nothing. */
export function cleanSeries(v: Values | undefined): Values | null {
  if (!Array.isArray(v)) return null;
  const out = v.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null));
  return out.some((x) => x !== null) ? out : null;
}

export function tableSeries(d: TableResponse): TableSeries {
  const h = d.hourly ?? {};
  return {
    time: (h.time ?? []).map(Number),
    wind: cleanSeries(h.wind_speed_10m),
    gust: cleanSeries(h.wind_gusts_10m),
    dir: cleanSeries(h.wind_direction_10m),
    temp: cleanSeries(h.temperature_2m),
    rain: cleanSeries(h.precipitation),
    cloudLow: cleanSeries(h.cloud_cover_low),
    cloudMid: cleanSeries(h.cloud_cover_mid),
    cloudHigh: cleanSeries(h.cloud_cover_high),
    pressure: cleanSeries(h.pressure_msl),
    isDay: cleanSeries(h.is_day)
  };
}

const lastOf = (v: Values | null): number => {
  if (!v) return -1;
  for (let i = v.length - 1; i >= 0; i--) if (v[i] !== null) return i;
  return -1;
};

/** Last hour the model really forecasts: its wind or temperature (day and night are computed for ever). */
export function lastWithData(s: TableSeries): number {
  return Math.max(lastOf(s.wind), lastOf(s.temp));
}

// ---------------------------------------------------------------------------------------------
// Columns

export type Step = 1 | 3;

export interface Column {
  /** UNIX seconds. */
  t: number;
  /** Index in the series. */
  i: number;
  /** Local hour, 0 to 23. */
  hour: number;
  /** Local calendar day. */
  day: string;
  /** Indexes this column answers for: itself, and with a 3 h step the two hours before. */
  covers: number[];
}

const hourFormats = new Map<string, Intl.DateTimeFormat>();
/** Local hour (0 to 23) of a UNIX time. */
export function localHour(t: number, tz: string): number {
  let f = hourFormats.get(tz);
  if (!f) {
    const opts: Intl.DateTimeFormatOptions = { hour: '2-digit', hourCycle: 'h23' };
    try {
      f = new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: tz });
    } catch {
      f = new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: 'UTC' });
    }
    hourFormats.set(tz, f);
  }
  return Number(f.format(t * 1000).replace(/\D/g, ''));
}

export function buildColumns(time: number[], step: Step, tz: string, last: number): Column[] {
  const out: Column[] = [];
  for (let i = 0; i <= last && i < time.length; i++) {
    const hour = localHour(time[i], tz);
    if (hour % step !== 0) continue;
    const covers: number[] = [];
    for (let k = Math.max(0, i - step + 1); k <= i; k++) covers.push(k);
    out.push({ t: time[i], i, hour, day: dayKey(time[i], tz), covers });
  }
  return out;
}

/** Strongest gust of the hours the column answers for. */
export function gustAt(gust: Values, c: Column): number | null {
  const known = c.covers.map((k) => gust[k]).filter((v): v is number => v !== null && v !== undefined);
  return known.length ? Math.max(...known) : null;
}

/** Rain fallen over those hours; null when one of them is unknown (a partial total would mislead). */
export function rainAt(rain: Values, c: Column): number | null {
  let sum = 0;
  for (const k of c.covers) {
    const v = rain[k];
    if (v === null || v === undefined) return null;
    sum += v;
  }
  return sum;
}

// ---------------------------------------------------------------------------------------------
// Models

/** Weather models that cover the place and can be asked at a point, Météo-France first. */
export function tableModels(lat: number, lon: number): ModelInfo[] {
  return frenchFirst(
    MODELS.filter((m) => m.kind === 'atmosphere' && m.pointApi && modelCovers(m, lon, lat)),
    (m) => m.id
  );
}

/** Ten series: the most one unweighted call may carry. */
export const TABLE_VARIABLES = [
  'wind_speed_10m',
  'wind_gusts_10m',
  'wind_direction_10m',
  'temperature_2m',
  'precipitation',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'pressure_msl',
  'is_day'
] as const;

/** Regional models stop within a week; asking for less keeps the answer small on a phone. */
export const tableDays = (m: ModelInfo): number => (m.region ? 7 : 16);

export function tableUrl(m: ModelInfo, lat: number, lon: number): string {
  return buildUrl(API.forecast, {
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: [...TABLE_VARIABLES],
    models: m.pointApi,
    forecast_days: tableDays(m),
    timezone: 'auto',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
}

export const COMPARE_VARIABLES = ['wind_speed_10m', 'wind_gusts_10m'] as const;
export const COMPARE_DAYS = 7;
const COMPARE_ORDER = ['arome', 'arpege_europe', 'arpege_world', 'ecmwf_ifs', 'icon_eu', 'icon', 'gfs', 'ukmo_global'];

/** The models a sailor compares, French first; the finer grid stands in for its global parent. */
export function compareModels(lat: number, lon: number): ModelInfo[] {
  const here = new Map(tableModels(lat, lon).map((m) => [m.id, m]));
  if (here.has('arpege_europe')) here.delete('arpege_world');
  if (here.has('icon_eu')) here.delete('icon');
  return COMPARE_ORDER.map((id) => here.get(id))
    .filter((m): m is ModelInfo => !!m)
    .slice(0, 6);
}

export function compareUrl(models: ModelInfo[], lat: number, lon: number): string {
  return buildUrl(API.forecast, {
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: [...COMPARE_VARIABLES],
    models: models.map((m) => m.pointApi!),
    forecast_days: COMPARE_DAYS,
    timezone: 'auto',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
}

export interface CompareRow {
  model: ModelInfo;
  /** By UNIX second, so that rows line up with any table. */
  wind: Map<number, number>;
  gust: Map<number, number>;
  /** Last hour with wind, null when the model gave nothing here. */
  end: number | null;
  /** It ends because the comparison does, not because the model does. */
  limited: boolean;
}

export function compareRows(d: TableResponse, models: ModelInfo[]): CompareRow[] {
  const h = d.hourly ?? {};
  const time = (h.time ?? []).map(Number);
  const byTime = (v: Values | null) => {
    const m = new Map<number, number>();
    v?.forEach((x, i) => {
      if (x !== null) m.set(time[i], x);
    });
    return m;
  };
  return models.map((model) => {
    const pick = (name: string) => cleanSeries(h[`${name}_${model.pointApi}`] ?? (models.length === 1 ? h[name] : undefined));
    const wind = pick('wind_speed_10m');
    const last = lastOf(wind);
    return { model, wind: byTime(wind), gust: byTime(pick('wind_gusts_10m')), end: last < 0 ? null : time[last], limited: last === time.length - 1 };
  });
}
