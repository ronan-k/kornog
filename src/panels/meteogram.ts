/**
 * Prévision tab: one 16-day hourly forecast (best match) drawn as a meteogram with a daily
 * summary row above it.
 */
import { L, LOCALE } from '../i18n';
import { dayKey, type DayZone } from '../data/day';
import type uPlot from 'uplot';
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, NetworkError, RateLimitedError, type Result } from '../data/point-client';
import { forecastWindUrl, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { beaufort, compass, convert, formatValue, GROUPING, unitLabel, type UnitKind, type UnitPrefs } from '../data/units';
import { clear, debounced, h, token } from '../ui/dom';
import type { MarineResponse } from './marine';
import { drawSeaCard, fetchSea } from './sea-card';
import {
  arrowsPlugin,
  barSeries,
  baseOptions,
  chartCard,
  emptyState,
  errorState,
  extent,
  formatDay,
  formatWeekday,
  horizonPlugin,
  lastIndex,
  lineSeries,
  nightPlugin,
  nowPlugin,
  reportZone,
  staleBanner,
  skeleton,
  mapTime,
  timeRows,
  ChartGroup,
  type OpenMeteoHourly,
  type PlaceCallbacks,
  type TabView,
  type Values
} from './charts';
import { createZoomBar } from './chart-zoom';
import { createForecastTable } from './table-view';
import { fetchSources, modelsBetween, sourceText, withRun, WAVE_MODEL, type Sources } from './sources';
import { TimeWindow } from './time-window';
import { dayOutlooks, daySamples, turnText } from './day-outlook';
import { windRange } from './days-ahead';
import { fromCompass } from './sailing';
import { changeMemory, createChangeLine, seenSnapshot } from './change-line';
import { createToday } from './today';
import { createMapWind, windOfMap, type MapWindView } from './map-wind-view';
import { createObserved } from './observed';
import { fillObservedLine } from './observed-line';

export interface ForecastResponse extends OpenMeteoHourly {
  elevation?: number;
  hourly: Record<string, Values>;
}

export { WIND_VARIABLES, forecastWindUrl };

/** Everything the meteogram draws except the wind: the second, larger request (10 series). */
export const REST_VARIABLES = [
  'temperature_2m',
  'dew_point_2m',
  'precipitation',
  'rain',
  'showers',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'pressure_msl',
  'is_day'
] as const;

/** All of it in one request (what the panel sent before the split). */
export const FORECAST_VARIABLES = [...REST_VARIABLES, ...WIND_VARIABLES] as const;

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
  /** Sea-level pressure as the model gives it (hPa), for the trend. */
  pressureHpa: Values;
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
    pressureHpa: get('pressure_msl'),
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
  /** Strongest mean wind of the day (user unit) and where it blows from (degrees). */
  wind: number | null;
  windDir: number | null;
}

/**
 * Local-day aggregates (in the units of `data`): min/max temperature, total precipitation, max gust.
 * `zone` is the place's IANA zone (follows daylight saving) or a fixed UTC offset in seconds.
 */
export function dailySummary(data: MeteogramData, zone: DayZone, fallbackOffsetSeconds = 0): DaySummary[] {
  const days = new Map<string, DaySummary>();
  data.time.forEach((t, i) => {
    // A day exists as soon as any series has a value: the wind alone arrives first
    if (data.temperature[i] === null && data.precipitation[i] === null && data.windGusts[i] === null && data.windSpeed[i] === null) return;
    const key = dayKey(t, zone, fallbackOffsetSeconds);
    let d = days.get(key);
    if (!d) {
      d = { start: t, min: null, max: null, precipitation: 0, gust: null, wind: null, windDir: null };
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
    const w = data.windSpeed[i];
    if (w !== null && (d.wind === null || w > d.wind)) {
      d.wind = w;
      d.windDir = data.windDirection[i];
    }
  });
  return [...days.values()];
}

export interface PressureTrend {
  /** Change over the last 3 h, in hPa. */
  delta: number;
  label: string;
}

const STEADY = L('stable', 'steady');

/** Pressure tendency at `now` (UNIX seconds): the change over the previous 3 h, WMO-style wording. */
export function pressureTrend(time: number[], hpa: Values, now: number): PressureTrend | null {
  let i = -1;
  for (let k = 0; k < time.length; k++) if (time[k] <= now) i = k;
  if (i < 3) return null;
  const a = hpa[i];
  const b = hpa[i - 3];
  if (a === null || b === null) return null;
  const delta = Math.round((a - b) * 10) / 10;
  const abs = Math.abs(delta);
  if (abs < 1) return { delta, label: STEADY };
  const rising = delta > 0;
  return { delta, label: abs >= 5 ? (rising ? L('en forte hausse', 'rising quickly') : L('en forte baisse', 'falling quickly')) : rising ? L('en hausse', 'rising') : L('en baisse', 'falling') };
}

// ---------------------------------------------------------------------------------------------
// Formatting in user units: values in MeteogramData are already converted, so format with
// identity conversions and the user's unit label.

const NUMBER = new Map<number, Intl.NumberFormat>();
export function num(v: number, decimals: number): string {
  let f = NUMBER.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, ...GROUPING });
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

/** Smallest height of a y axis: 15 kt of wind, 1 m of sea, 2 mm of rain, 6 °C, 10 hPa, whatever the unit. */
export function yFloor(kind: UnitKind, prefs: UnitPrefs): number {
  const base = { speed: 7.72, waveHeight: 1, precipitation: 2, temperature: 6, pressure: 10 }[kind as string];
  return base === undefined ? 0 : convert(base, kind, prefs) - convert(0, kind, prefs);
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

/** Temperature, rain, clouds, pressure: the request that follows the wind. */
export function forecastRestUrl(lat: number, lon: number): string {
  return buildUrl(API.forecast, {
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: [...REST_VARIABLES],
    models: 'best_match',
    forecast_days: FORECAST_DAYS,
    timezone: 'auto',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
}

/** Join the two answers into one response; whichever has not arrived simply leaves its series out. */
export function mergeForecast(wind: ForecastResponse | null, rest: ForecastResponse | null): ForecastResponse | null {
  const first = wind ?? rest;
  if (!first) return null;
  const time = (wind ?? rest)!.hourly.time;
  return { ...(rest ?? first), ...(wind ?? first), hourly: { ...alignOnto(time, rest?.hourly), ...(wind?.hourly ?? {}), time } };
}

/** The series of `hourly` on the hours of `time`, joined by timestamp (null where an hour is absent). */
function alignOnto(time: ForecastResponse['hourly']['time'], hourly: ForecastResponse['hourly'] | undefined): Record<string, unknown> {
  if (!hourly) return {};
  const own = hourly.time ?? [];
  if (own.length === time.length && own.every((t, i) => Number(t) === Number(time[i]))) return hourly;
  const at = new Map(own.map((t, i) => [Number(t), i]));
  const out: Record<string, unknown> = {};
  for (const [key, series] of Object.entries(hourly)) {
    if (key === 'time' || !Array.isArray(series)) continue;
    out[key] = time.map((t) => {
      const i = at.get(Number(t));
      return i === undefined ? null : (series[i] ?? null);
    });
  }
  return out;
}

/** Scrubbing the timeline steps through many hours: redraw once it settles. */
const TIME_REDRAW_MS = 300;

/** Count of half hours: the « current hour » changes with it. */
const halfHour = () => Math.floor(Date.now() / 1_800_000);

type Phase = 'wind' | 'rest';
interface PhaseState {
  result: Result<ForecastResponse> | null;
  error: unknown;
}

/**
 * Prévision tab, loaded in two steps: the wind (3 series, one small call) is drawn the moment it
 * lands; temperature, rain, clouds and pressure follow and fill in, with skeletons of the right
 * height while they are pending. Both calls cost the floor of one call each (see estimateCost).
 * `air` is a fold placed before the graphs; it has its own service, so it stays when the forecast fails.
 */
export function createForecastTab(ctx: AppContext, place: { lat: number; lon: number }, cb?: PlaceCallbacks, air?: HTMLElement): TabView {
  // No live region here: the table alone holds thousands of cells
  const el = h('div.tab-body.tab-body--forecast');
  const banner = h('div', { 'aria-live': 'polite' });
  const problem = h('div');
  const strip = h('div.day-strip-host');
  const sourceNote = h('p.forecast-source');
  const table = createForecastTable(ctx, place);
  const changes = createChangeLine(ctx, place);
  const changesNote = h('p.today__changes-note', { hidden: true });
  /** The day chosen on every part of the tab: the tile and its sentence, the table, the graphs. */
  const showDay = (t: number, day: string, at: number | null) => {
    ctx.store.update({ time: at === null ? null : new Date(at * 1000).toISOString() });
    win.showDay(t);
    table.scrollToDay(day);
  };
  const today = createToday(ctx, place, {
    onDay: (d) => showDay(d.at, d.day, d.day === dayKey(Date.now() / 1000, d.zone) ? null : d.at),
    changes: changes.el, provenance: [changesNote, table.provenance, sourceNote]
  });
  fillObservedLine(today.observed, ctx, place);
  const win = new TimeWindow('48h');
  const bar = createZoomBar(win);
  const content = h('div.tab-content');
  const graphs = h('section.forecast-charts', { 'aria-label': L('Graphiques', 'Graphs') }, bar.el, content);
  const main = h('div.forecast', null, today.el, table.el, createObserved(ctx, place).el, strip, air, graphs);
  el.append(banner, problem, main);
  /** Rewrites the wind card's « at the displayed hour » sentence. */
  let windSentence: (() => void) | null = null;
  const newCharts = () => new ChartGroup({ window: win, selected: () => mapTime(ctx) });
  const phases: Record<Phase, PhaseState> = { wind: { result: null, error: null }, rest: { result: null, error: null } };
  const askWind = (quiet = false) => ctx.client.get<ForecastResponse>(forecastWindUrl(place.lat, place.lon), { cost: estimateCost({ variables: WIND_VARIABLES.length, days: WIND_DAYS }), ttlMs: 60 * 60_000, quiet });
  const fetchers: Record<Phase, () => Promise<Result<ForecastResponse>>> = {
    wind: () => askWind(),
    rest: () => ctx.client.get<ForecastResponse>(forecastRestUrl(place.lat, place.lon), { cost: estimateCost({ variables: REST_VARIABLES.length, days: FORECAST_DAYS }), ttlMs: 30 * 60_000 })
  };
  let charts = newCharts();
  let disposed = false;
  // The timeline moved: the wind sentence and the marks follow, nothing is rebuilt or requested
  const followSoon = debounced(() => {
    if (suspended) return;
    windSentence?.();
    markDay();
    // The tile of « Aujourd’hui » shows the hour of the timeline
    today.refresh();
    table.syncTime();
    charts.redraw();
  }, TIME_REDRAW_MS);
  const stopTime = ctx.store.on(['time'], () => followSoon());
  const stopPalette = ctx.store.on(['palette'], () => {
    if (suspended) return;
    today.refresh();
    table.refresh();
  });
  // « Now » moves on, also when the phone wakes the app hours later
  let clock = halfHour();
  const onClock = () => {
    if (suspended || document.hidden || clock === halfHour()) return;
    clock = halfHour();
    today.refresh();
    table.refresh();
  };
  const ticker = setInterval(onClock, 60_000);
  document.addEventListener('visibilitychange', onClock);
  /** Tab left: no chart is drawn (or kept) until it is shown again. */
  let suspended = false;
  let zoneReported = false;
  const seq: Record<Phase, number> = { wind: 0, rest: 0 };
  /** Waves and swell for coastal points: the Mer tab's own request, fetched once the wind is in. */
  let sea: MarineResponse | null = null;
  /** Age of the sea response: a cached copy must not pass for live next to fresh wind. */
  let seaStale = false;
  let seaFetchedAt = 0;
  let seaRequested = false;
  let seaSettled = false;
  /** Models behind the automatic forecast: undefined while looked for, null when unknown. */
  let sources: Sources | null | undefined;
  /** Set when the sea request failed: asks again. */
  let retrySea: (() => void) | null = null;

  /**
   * The home port and the favourites: what moved since the last visit, once the wind, the sea and the
   * models are known. A copy is not news: only a live answer is compared and kept.
   */
  let settled: Result<ForecastResponse> | null = null;
  const snapshot = () => {
    const wind = phases.wind.result;
    if (!wind || wind.stale || !sources) return null;
    return seenSnapshot(place, mergeForecast(wind.data, phases.rest.result?.data ?? null) as never, seaStale ? null : (sea as never), sources, wind.fetchedAt);
  };
  const compareSeen = () => {
    if (cb?.kept?.is()) {
      const wind = phases.wind.result;
      const zone = wind?.data.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (phases.wind.error) changes.settle(null, zone);
      else if (wind && settled !== wind && sources !== undefined && seaSettled) {
        settled = wind;
        changes.settle(snapshot(), zone);
      }
    }
    changes.refresh();
    changesNote.textContent = changes.detail() ?? '';
    changesNote.hidden = !changesNote.textContent;
  };
  if (cb?.kept?.is()) changes.begin(Intl.DateTimeFormat().resolvedOptions().timeZone);
  // Starred while its forecast is on screen: kept from now on, with nothing to compare yet
  const stopKept = cb?.kept?.subscribe(() => {
    const seen = !disposed && seaSettled && cb.kept!.is() ? snapshot() : null;
    if (seen) changeMemory().keep(seen);
  });

  /** The wind of the map, while there is no forecast; false once it had nothing for this place. */
  let mapWind: MapWindView | false | null = null;
  const standIn = (err: unknown): MapWindView | false => {
    mapWind ??= createMapWind(ctx, {
      ask: async () => {
        // In the background, so that the wind stays on screen while the answer is still no
        const r = await askWind(true);
        if (outdated(r)) throw noAnswer(ctx);
        if (!disposed) load(['wind', 'rest']);
      },
      nothing: () => {
        if (mapWind) mapWind.destroy();
        mapWind = false;
        draw();
      },
      read: windOfMap(ctx, place)
    });
    if (mapWind) mapWind.say(err);
    return mapWind;
  };

  const draw = () => {
    if (disposed || suspended) return;
    charts.destroy();
    charts = newCharts();
    windSentence = null;
    clear(content);
    clear(banner);
    clear(problem);
    main.hidden = false;
    if (air && air.parentElement !== main) graphs.before(air);
    const merged = mergeForecast(phases.wind.result?.data ?? null, phases.rest.result?.data ?? null);
    // Nothing came at all, or nothing exists here: say it once instead of in every block
    const lost = !merged && phases.wind.error && phases.rest.error;
    // A copy whose hours are all past says less than the wind of the map
    const past = !!phases.wind.result && outdated(phases.wind.result);
    const instead = lost || past ? standIn(lost ? phases.wind.error : noAnswer(ctx)) : null;
    if (!lost && !past) {
      if (mapWind) mapWind.destroy();
      mapWind = null;
    }
    if (instead) {
      // Said in the panel, with a better idea of when
      ctx.notices?.dismiss('rate-limit');
      main.hidden = true;
      if (air) el.append(air);
      problem.append(instead.el);
      return;
    }
    if (lost || (merged && !merged.hourly?.time?.length)) {
      main.hidden = true;
      if (air) el.append(air);
      problem.append(lost ? errorState(ctx, phases.wind.error ?? phases.rest.error, () => load(['wind', 'rest'])) : emptyState(L('Pas de prévision disponible pour ce point.', 'No forecast available for this point.')));
      return;
    }
    const status = (p: Phase) => (phases[p].result ? 'ready' : phases[p].error ? 'failed' : 'pending');
    const shared = { forecast: merged as ForecastResponse | null, sea, seaSettled, retrySea, sources, rest: status('rest') } as const;
    today.update({ ...shared, wind: status('wind') });
    compareSeen();
    table.update(shared);
    clear(strip);
    clear(sourceNote);
    if (!merged) {
      content.append(skeleton(3));
      return;
    }
    const stale = [phases.wind.result, phases.rest.result].filter((r): r is Result<ForecastResponse> => !!r && r.stale);
    const staleAt = stale.map((r) => r.fetchedAt);
    if (sea && seaStale) staleAt.push(seaFetchedAt);
    if (staleAt.length) banner.append(staleBanner(Math.min(...staleAt)));
    const body = h('div.tab-charts');
    content.append(body);
    const pending = (p: Phase) => phases[p].result === null && phases[p].error === null;
    const failed = (p: Phase) => (phases[p].result === null && phases[p].error !== null ? p : null);
    void drawMeteogram(ctx, merged, body, charts, {
      pending: { wind: pending('wind'), rest: pending('rest') },
      failed: { wind: failed('wind') !== null, rest: failed('rest') !== null },
      retry: (p) => load([p]),
      errorFor: (p) => phases[p].error,
      sea,
      strip,
      place,
      onDay: (t, day, at) => {
        showDay(t, day, at);
        // The answer for that day is at the top of the panel, far above this strip
        today.el.scrollIntoView?.({ block: 'start', behavior: ctx.settings.reducedMotion() ? 'auto' : 'smooth' });
      },
      onWindSentence: (fn) => (windSentence = fn)
    }).then(paintSources).catch((err) => {
      console.error(err);
      clear(content);
      content.append(h('div.state.state--error', { role: 'alert' }, h('p', null, L('Ce graphique n’a pas pu être affiché.', 'This graph could not be displayed.'))));
    });
  };

  /** The day of the timeline, marked on the strip as on the days above. */
  const markDay = () => {
    const zone = (phases.wind.result ?? phases.rest.result)?.data.timezone;
    if (!zone) return;
    const day = dayKey(mapTime(ctx) ?? Date.now() / 1000, zone);
    for (const b of strip.querySelectorAll<HTMLElement>('.day-strip__day')) b.setAttribute('aria-pressed', String(b.dataset.day === day));
  };

  const refreshHead = () => {
    const merged = mergeForecast(phases.wind.result?.data ?? null, phases.rest.result?.data ?? null);
    if (disposed || suspended || !merged) return;
    const status = (p: Phase) => (phases[p].result ? 'ready' : phases[p].error ? 'failed' : 'pending');
    const shared = { forecast: merged, sea, seaSettled, retrySea, sources, rest: status('rest') } as const;
    today.update({ ...shared, wind: status('wind') });
    compareSeen();
    table.update(shared);
    paintSources();
  };

  /** Names of the models on the day cards and above the charts. */
  const paintSources = () => {
    markDay();
    const tz = (phases.wind.result ?? phases.rest.result)?.data.timezone;
    if (disposed || suspended || !tz) return;
    for (const el of strip.querySelectorAll<HTMLElement>('.day-strip__model')) el.textContent = sources ? modelsBetween(sources.segments, Number(el.dataset.from), Number(el.dataset.from) + 24 * 3600) || L('modèle inconnu', 'model unknown') : '';
    const seaText = sea ? L(` Vagues : ${withRun(WAVE_MODEL.label, sources?.runs ?? {})}.`, ` Waves: ${withRun(WAVE_MODEL.label, sources?.runs ?? {})}.`) : '';
    sourceNote.textContent = sources ? L(`Courbes : ${sourceText(sources.segments, sources.runs, tz)}.${seaText}`, `Curves: ${sourceText(sources.segments, sources.runs, tz)}.${seaText}`) : sources === null ? L(`Courbes : modèles mis bout à bout par Open-Meteo, sans dire lesquels.${seaText}`, `Curves: models joined end to end by Open-Meteo, without saying which.${seaText}`) : '';
  };

  const loadSources = (r: Result<ForecastResponse>) => {
    const hourly = r.data.hourly;
    if (!hourly?.time?.length || !hourly.wind_speed_10m) return;
    sources = undefined;
    void fetchSources(ctx, place, { time: hourly.time.map(Number), wind: hourly.wind_speed_10m, fetchedAt: r.fetchedAt }).then((x) => {
      if (disposed || phases.wind.result !== r) return;
      sources = x;
      refreshHead();
    });
  };

  const loadSea = () => {
    seaSettled = false;
    retrySea = null;
    fetchSea(ctx, place).then(
      (r) => {
        if (disposed) return;
        seaSettled = true;
        // Inland: only the lines that were waiting for the sea change, the charts stay
        if (!r) return refreshHead();
        sea = r.data;
        seaStale = r.stale;
        seaFetchedAt = r.fetchedAt;
        draw();
      },
      () => {
        if (disposed) return;
        seaSettled = true;
        retrySea = () => {
          loadSea();
          refreshHead();
        };
        refreshHead();
      }
    );
  };

  const load = (which: Phase[]) => {
    for (const p of which) {
      const mine = ++seq[p];
      phases[p] = { result: null, error: null };
      // Skeleton while pending; the map loading bar shows that the app is working
      ctx.loading.begin('tab');
      let failedNow = false;
      fetchers[p]().then(
        (result) => {
          if (disposed || mine !== seq[p]) return;
          phases[p] = { result, error: null };
          if (!zoneReported) {
            zoneReported = true;
            reportZone(cb, result.data);
          }
          if (p === 'wind') loadSources(result);
          if (p === 'wind' && !seaRequested) {
            seaRequested = true;
            loadSea();
          }
        },
        (err: unknown) => {
          if (disposed || mine !== seq[p] || (err as { name?: string })?.name === 'AbortError') return;
          failedNow = true;
          phases[p] = { result: null, error: err };
        }
      ).finally(() => {
        if (failedNow) ctx.loading.fail('tab');
        else ctx.loading.end('tab');
        if (!disposed && mine === seq[p]) draw();
      });
    }
    draw();
  };

  load(['wind', 'rest']);
  return {
    el,
    render: () => {
      const resumed = suspended;
      suspended = false;
      if (resumed) table.refresh();
      if (mapWind) mapWind.refresh();
      if (resumed || phases.wind.result || phases.rest.result) draw();
    },
    suspend: () => {
      if (suspended || disposed) return;
      suspended = true;
      charts.destroy();
      charts = newCharts();
      windSentence = null;
      table.suspend();
      clear(content);
    },
    destroy: () => {
      disposed = true;
      if (mapWind) mapWind.destroy();
      stopKept?.();
      stopTime();
      stopPalette();
      clearInterval(ticker);
      document.removeEventListener('visibilitychange', onClock);
      followSoon.cancel();
      bar.destroy();
      table.destroy();
      charts.destroy();
    }
  };
}

/** A copy kept on the device whose last hour is over. */
function outdated(r: Result<ForecastResponse>): boolean {
  const time = r.data.hourly?.time;
  return r.stale && !!time?.length && Number(time[time.length - 1]) * 1000 < Date.now();
}

/** Why the client answered with a copy. */
function noAnswer(ctx: AppContext): Error {
  const wait = ctx.client.budget?.refusedFor() ?? 0;
  return wait > 0 ? new RateLimitedError(wait, false, ctx.client.budget.renewal) : new NetworkError('');
}

interface DrawState {
  pending: Record<Phase, boolean>;
  failed: Record<Phase, boolean>;
  retry: (p: Phase) => void;
  errorFor: (p: Phase) => unknown;
  /** Marine data when the place is at sea, else null (the card is then left out). */
  sea: MarineResponse | null;
  /** Where the 16-day summary goes: above the table, outside the charts. */
  strip: HTMLElement;
  /** A day of the summary was chosen: its first hour, its key and the hour to look at (null: now). */
  onDay: (t: number, day: string, at: number | null) => void;
  place: { lat: number; lon: number };
  onWindSentence: (fn: () => void) => void;
}

/** Heights of the charts below, so a pending card holds exactly the room its chart will take. */
const CARD_PLOT_HEIGHT = { temp: 200, precip: 160, wind: 230, cloud: 120, pressure: 170 } as const;

/** Titles of the cards, by place in the reading order: wind, sea (own tab), rain, pressure, temperature, clouds. */
const CARD_TITLE = {
  temp: L('Température et point de rosée', 'Temperature and dew point'),
  precip: L('Précipitations', 'Precipitation'),
  wind: L('Vent et rafales', 'Wind and gusts'),
  cloud: L('Nébulosité par étage', 'Cloud cover by level'),
  pressure: L('Pression au niveau de la mer', 'Pressure at sea level')
} as const;

/** Stand-in for a card whose data has not arrived: its title, then a block as tall as the chart. */
function pendingCard(slot: keyof typeof CARD_TITLE, phase: Phase, state: DrawState): HTMLElement {
  const title = CARD_TITLE[slot];
  const plotHeight = CARD_PLOT_HEIGHT[slot];
  const failed = state.failed[phase];
  return h(
    'figure.chart.chart--pending',
    { 'aria-busy': failed ? 'false' : 'true', ...(phase === 'wind' ? { 'data-lead': 'wind' } : { 'data-slot': slot }) },
    h('div.chart__head', null, h('h3.chart__title', null, title)),
    failed
      ? h('div.state.state--error', { role: 'alert', style: `min-height: ${plotHeight}px` }, h('p', null, L('Cette partie de la prévision n’a pas pu être chargée.', 'This part of the forecast could not be loaded.')), h('button.btn', { type: 'button', onclick: () => state.retry(phase) }, L('Réessayer', 'Try again')))
      : h('div.skeleton.skeleton--chart', { style: `height: ${plotHeight}px`, role: 'status', 'aria-label': L(`Chargement : ${title}`, `Loading: ${title}`) })
  );
}

function rainSummary(days: DaySummary[], tz: string): string {
  if (!days.length) return '';
  const wettest = days.reduce((a, b) => (b.precipitation > a.precipitation ? b : a));
  const total = days.reduce((s, d) => s + d.precipitation, 0);
  if (wettest.precipitation < 0.5 * (total > 0 ? 1 : 0) || total < 1) return L('pas de pluie notable', 'no significant rain');
  return L(`pluie surtout ${formatWeekday(wettest.start, tz)}`, `rain mostly on ${formatWeekday(wettest.start, tz)}`);
}

/** « À l’heure affichée : 24 nd de NO, rafales 31 nd. » The one number a sailor opens the panel for. */
function atShown(m: ReturnType<typeof prepareMeteogram>, shown: string | null, speed: (v: number | null) => string): string {
  const target = (shown ? Date.parse(shown) : Date.now()) / 1000;
  let best = -1;
  for (let i = 0; i < m.time.length; i++) {
    if (m.windSpeed[i] === null || m.windSpeed[i] === undefined) continue;
    if (best < 0 || Math.abs(m.time[i] - target) < Math.abs(m.time[best] - target)) best = i;
  }
  if (best < 0 || Math.abs(m.time[best] - target) > 3600 * 3) return '';
  const dir = m.windDirection[best];
  const gust = m.windGusts[best];
  return L(`${shown ? 'À l’heure affichée' : 'Maintenant'} : ${speed(m.windSpeed[best])}${dir === null || dir === undefined ? '' : ` ${fromCompass(dir)}`}${gust === null || gust === undefined ? '' : `, rafales ${speed(gust)}`}. `, `${shown ? 'At the time shown' : 'Now'}: ${speed(m.windSpeed[best])}${dir === null || dir === undefined ? '' : ` ${fromCompass(dir)}`}${gust === null || gust === undefined ? '' : `, gusts ${speed(gust)}`}. `);
}

async function drawMeteogram(ctx: AppContext, response: ForecastResponse, body: HTMLElement, charts: ChartGroup, state: DrawState): Promise<void> {
  const prefs = ctx.settings.get().units;
  const m = prepareMeteogram(response, prefs);
  const zone = { tz: response.timezone, offset: response.utc_offset_seconds };
  const tz = zone.tz;
  charts.zone = zone.tz || zone.offset;
  const sync = `meteogram-${response.timezone}-${m.time[0]}`;
  const days = dailySummary(m, zone.tz || zone.offset, zone.offset);
  const t = (v: number | null) => fmtConverted(v, 'temperature', prefs);
  const p = (v: number | null, rate = false) => fmtConverted(v, 'precipitation', prefs, rate);
  const s = (v: number | null) => fmtConverted(v, 'speed', prefs);
  const haveRest = !state.pending.rest && !state.failed.rest;
  const haveWind = !state.pending.wind && !state.failed.wind;
  const hole = (phase: Phase) => h('span.skeleton.skeleton--text', { 'aria-hidden': 'true' }, state.failed[phase] ? '—' : '');

  // Each day by its daylight, by the one rule of `day-outlook`; judged once wind, rain and waves are all there
  const dayOf = (t: number) => dayKey(t, tz || zone.offset, zone.offset);
  const limits = ctx.settings.get().window;
  const now = Date.now() / 1000;
  const whole = new Map(haveWind ? dayOutlooks(daySamples(response, state.sea, state.place, 0), limits, tz || zone.offset).map((d) => [d.day, d]) : []);
  const ahead = new Map(state.sea && haveWind && haveRest ? dayOutlooks(daySamples(response, state.sea, state.place, now), limits, tz || zone.offset).map((d) => [d.day, d]) : []);
  const seaKnown = new Set((state.sea?.hourly.time ?? []).filter((_, i) => typeof state.sea!.hourly.wave_height?.[i] === 'number').map((x) => dayOf(Number(x))));
  // Past the end of the wave model there is nothing to judge
  const verdictOf = (start: number): string => (seaKnown.has(dayOf(start)) ? (ahead.get(dayOf(start))?.reason ?? '') : '');
  const blow = (v: number | null) => (v === null ? '—' : formatValue(v, 'speed', prefs));
  const windOf = (start: number): (HTMLElement | string)[] => {
    const d = whole.get(dayOf(start));
    if (!d?.wind) return ['—'];
    const from = turnText(d.dirs);
    return [
      // An arrow is one direction: a shift is written
      d.dirs.length === 1 ? h('span.day-strip__arrow', { 'aria-hidden': 'true', style: `transform: rotate(${Math.round(d.dirs[0] + 180)}deg)` }, '↑') : '',
      h('strong', null, `${windRange(d.wind, prefs)}\u00a0${unitLabel('speed', prefs)}`),
      h('span.day-strip__force', null, ` F${beaufort(d.wind[1])}`),
      from ? h('span.day-strip__from', null, from) : ''
    ];
  };
  const gustOf = (start: number): string => {
    const d = whole.get(dayOf(start));
    return `${blow(d?.gust ?? null)}${d?.nightGust ? L(`, nuit ${blow(d.nightGust)}`, `, night ${blow(d.nightGust)}`) : ''}`;
  };

  // Daily summary row
  state.strip.append(
    h('p.day-strip__caption', null, L('Jour par jour : vent et rafales du lever au coucher du soleil, températures et pluie de minuit à minuit.', 'Day by day: wind and gusts from sunrise to sunset, temperatures and rain from midnight to midnight.')),
    h(
      'ol.day-strip',
      { 'aria-label': L('Jour par jour : choisir un jour pour l’afficher dans le tableau et les graphiques', 'Day by day: choose a day to show it in the table and the graphs') },
      days.map((d, di) =>
        h(
          'li',
          null,
          h('button.day-strip__day', { type: 'button', dataset: { day: dayOf(d.start) }, onclick: () => state.onDay(d.start, dayOf(d.start), dayOf(d.start) === dayOf(now) ? null : (whole.get(dayOf(d.start))?.at ?? d.start + 12 * 3600)) },
          h('span.day-strip__name', null, formatDay(d.start, tz)),
          // The sentence above speaks of the hours left; this card of the whole day
          h('span.day-strip__scope', null, di === 0 ? L('jour entier', 'whole day') : ''),
          // Wind first: mean wind with Beaufort and where it blows from, then gusts, then the weather
          h(
            'span.day-strip__wind',
            null,
            haveWind ? windOf(d.start) : hole('wind')
          ),
          h('span.day-strip__gust', null, L('rafales ', 'gusts '), haveWind ? gustOf(d.start) : hole('wind')),
          h('span.day-strip__temps', null, haveRest ? [h('span.day-strip__min', null, t(d.min)), h('span.day-strip__max', null, t(d.max))] : hole('rest')),
          h('span.day-strip__rain', null, h('span.sr-only', null, L('Précipitations ', 'Precipitation ')), haveRest ? p(d.precipitation) : hole('rest')),
          verdictOf(d.start) ? h('span.day-strip__verdict', null, h('span.sr-only', null, L('Selon vos limites : ', 'Against your limits: ')), verdictOf(d.start)) : null,
          h('span.day-strip__model', { dataset: { from: String(d.start) } }))
        )
      )
    )
  );

  const end = m.lastIndex >= 0 && m.lastIndex < m.time.length - 1 ? [{ t: m.time[m.lastIndex], label: L('fin des données du modèle', 'end of model data') }] : [];
  const common = [nightPlugin(m.time, m.isDay), nowPlugin(), horizonPlugin(end)];
  // Until the temperature arrives, the wind marks the end of the data itself
  const windLast = m.lastIndex >= 0 ? m.lastIndex : Math.max(lastIndex(m.windGusts), lastIndex(m.windSpeed));
  const windEnd = windLast >= 0 && windLast < m.time.length - 1 ? [{ t: m.time[windLast], label: L('fin des données du modèle', 'end of model data') }] : [];
  const windCommon = [nightPlugin(m.time, m.isDay), nowPlugin(), horizonPlugin(windEnd)];
  const tempExt = extent([...m.temperature, ...m.dewPoint]);
  const rows = (cols: ((i: number) => string)[], last = m.lastIndex) => () => timeRows(m.time.slice(0, last + 1), tz, cols);

  // Temperature and dew point, then precipitation (second request)
  if (!haveRest) {
    body.append(pendingCard('temp', 'rest', state), pendingCard('precip', 'rest', state));
  } else {
  const tempCard = chartCard(
    CARD_TITLE.temp,
    tempExt ? L(`Températures de ${t(extent(m.temperature)?.[0] ?? null)} à ${t(extent(m.temperature)?.[1] ?? null)}, ${rainSummary(days, tz)}.`, `Temperatures from ${t(extent(m.temperature)?.[0] ?? null)} to ${t(extent(m.temperature)?.[1] ?? null)}, ${rainSummary(days, tz)}.`) : L('Pas de données de température.', 'No temperature data.'),
    { head: [L('Heure', 'Time'), L(`Température (${unitLabel('temperature', prefs)})`, `Temperature (${unitLabel('temperature', prefs)})`), L(`Point de rosée (${unitLabel('temperature', prefs)})`, `Dew point (${unitLabel('temperature', prefs)})`)], rows: rows([(i) => t(m.temperature[i]), (i) => t(m.dewPoint[i])]) }
  );
  tempCard.el.dataset.slot = 'temp';
  body.append(tempCard.el);
  const fmtT = (v: number) => t(v);
  await charts.add(
    tempCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: CARD_PLOT_HEIGHT.temp, minSpan: yFloor('temperature', prefs), yLabel: unitLabel('temperature', prefs), yFormat: (v) => num(v, 0), sync });
      o.series.push(
        lineSeries({ label: L('Température', 'Temperature'), colour: token('--series-temp'), width: 2.5, format: fmtT }),
        lineSeries({ label: L('Point de rosée', 'Dew point'), colour: token('--series-dew'), width: 1.5, dash: [5, 4], format: fmtT })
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
    CARD_TITLE.precip,
    totalRain < 0.1
      ? L('Pas de précipitations prévues.', 'No precipitation forecast.')
      : L(`Cumul de ${p(totalRain)} sur la période${snowTotal >= 0.1 ? `, dont ${p(snowTotal)} sous forme de neige (équivalent en eau)` : ''}, ${rainSummary(days, tz)}.`, `Total of ${p(totalRain)} over the period${snowTotal >= 0.1 ? `, of which ${p(snowTotal)} as snow (water equivalent)` : ''}, ${rainSummary(days, tz)}.`),
    {
      head: [L('Heure', 'Time'), L(`Pluie (${unitLabel('precipitation', prefs)})`, `Rain (${unitLabel('precipitation', prefs)})`), L(`Neige, équivalent en eau (${unitLabel('precipitation', prefs)})`, `Snow, water equivalent (${unitLabel('precipitation', prefs)})`)],
      rows: rows([(i) => p(m.rain[i]), (i) => p(m.snow[i])])
    },
    legendKey([
      [L('Pluie', 'Rain'), '--series-precip'],
      [L('Neige', 'Snow'), '--series-6']
    ])
  );
  precipCard.el.dataset.slot = 'precip';
  body.append(precipCard.el);
  const rainBars = await barSeries({ label: L('Pluie', 'Rain'), colour: token('--series-precip'), format: (v) => p(v, true) });
  const snowBars = await barSeries({ label: L('Neige', 'Snow'), colour: token('--series-6'), format: (v) => p(v, true) });
  // Snow bars stack on top of rain: draw the total behind, rain in front.
  const stackedSnow = m.rain.map((r, i) => (r === null && m.snow[i] === null ? null : (r ?? 0) + (m.snow[i] ?? 0)));
  await charts.add(
    precipCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: CARD_PLOT_HEIGHT.precip, minSpan: yFloor('precipitation', prefs), yLabel: unitLabel('precipitation', prefs, true), yFormat: (v) => num(v, prefs.precipitation === 'in' ? 2 : 1), sync, yRange: [0, null] });
      o.series.push({ ...snowBars, value: (_u, _v, _s, idx) => (idx === null || idx === undefined ? '—' : p(m.snow[idx], true)) }, rainBars);
      o.plugins = common;
      return o;
    },
    [m.time, stackedSnow, m.rain]
  );

  }

  // Wind (first request)
  if (!haveWind) body.append(pendingCard('wind', 'wind', state));
  else {
  const windExt = extent(m.windGusts) ?? extent(m.windSpeed);
  const windSummary = () =>
    windExt ? L(`${atShown(m, ctx.store.get().time, s)}Vent moyen jusqu’à ${s(extent(m.windSpeed)?.[1] ?? null)}, rafales jusqu’à ${s(windExt[1])}. Flèches dans le sens où souffle le vent : un vent d’ouest (O) pointe vers l’est.`, `${atShown(m, ctx.store.get().time, s)}Mean wind up to ${s(extent(m.windSpeed)?.[1] ?? null)}, gusts up to ${s(windExt[1])}. Arrows point where the wind is blowing to: a west wind (W) points east.`) : L('Pas de données de vent.', 'No wind data.');
  const windCard = chartCard(CARD_TITLE.wind, windSummary(), {
      head: [L('Heure', 'Time'), L(`Vent (${unitLabel('speed', prefs)})`, `Wind (${unitLabel('speed', prefs)})`), L(`Rafales (${unitLabel('speed', prefs)})`, `Gusts (${unitLabel('speed', prefs)})`), 'Direction'],
      rows: rows([(i) => s(m.windSpeed[i]), (i) => s(m.windGusts[i]), (i) => (m.windDirection[i] === null ? '—' : `${compass(m.windDirection[i] as number)} ${formatValue(m.windDirection[i], 'direction', prefs)}`)], windLast)
    }
  );
  // A sailor reads the wind first: shown right under the daily summary (order set in panels.css)
  windCard.el.dataset.lead = 'wind';
  state.onWindSentence(() => {
    const p = windCard.el.querySelector('.chart__summary');
    if (p) p.textContent = windSummary();
  });
  body.append(windCard.el);
  await charts.add(
    windCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: CARD_PLOT_HEIGHT.wind, minSpan: yFloor('speed', prefs), yLabel: unitLabel('speed', prefs), yFormat: (v) => num(v, 0), sync, yRange: [0, null] });
      o.series.push(
        lineSeries({ label: L('Vent', 'Wind'), colour: token('--series-wind'), width: 2, format: s }),
        lineSeries({ label: L('Rafales', 'Gusts'), colour: token('--series-gust'), width: 1.5, dash: [5, 4], format: s })
      );
      o.plugins = [...windCommon, arrowsPlugin(m.time, m.windDirection, 'from', token('--series-wind'))];
      return o;
    },
    [m.time, m.windSpeed, m.windGusts]
  );
  }

  if (state.sea) await drawSeaCard(ctx, state.sea, body, charts);

  if (!haveRest) {
    body.append(pendingCard('cloud', 'rest', state), pendingCard('pressure', 'rest', state));
    return;
  }

  // Cloud cover bands
  const meanCloud = (v: Values) => {
    const ok = v.filter((x): x is number => x !== null);
    return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
  };
  const cloudCard = chartCard(
    CARD_TITLE.cloud,
    L(`Couverture moyenne : basse ${formatValue(meanCloud(m.cloudLow), 'percent', prefs)}, moyenne ${formatValue(meanCloud(m.cloudMid), 'percent', prefs)}, haute ${formatValue(meanCloud(m.cloudHigh), 'percent', prefs)}. Plus la bande est sombre, plus le ciel est couvert.`, `Average cover: low ${formatValue(meanCloud(m.cloudLow), 'percent', prefs)}, mid ${formatValue(meanCloud(m.cloudMid), 'percent', prefs)}, high ${formatValue(meanCloud(m.cloudHigh), 'percent', prefs)}. The darker the band, the more overcast the sky.`),
    {
      head: [L('Heure', 'Time'), L('Basse (%)', 'Low (%)'), L('Moyenne (%)', 'Mid (%)'), L('Haute (%)', 'High (%)')],
      rows: rows([(i) => formatValue(m.cloudLow[i], 'percent', prefs), (i) => formatValue(m.cloudMid[i], 'percent', prefs), (i) => formatValue(m.cloudHigh[i], 'percent', prefs)])
    }
  );
  cloudCard.el.dataset.slot = 'cloud';
  body.append(cloudCard.el);
  const pct = (v: number) => formatValue(v, 'percent', prefs);
  await charts.add(
    cloudCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: CARD_PLOT_HEIGHT.cloud, yFormat: (v) => ([L('Basse', 'Low'), L('Moyenne', 'Mid'), L('Haute', 'High')][Math.round(v - 0.5)] ?? ''), sync, yRange: [0, 3] });
      const axis = o.axes![1];
      axis.splits = () => [0.5, 1.5, 2.5];
      axis.grid = { show: false };
      const hidden = { paths: () => null, points: { show: false } };
      o.series.push(
        { ...lineSeries({ label: L('Basse', 'Low'), colour: token('--series-7'), format: pct }), ...hidden },
        { ...lineSeries({ label: L('Moyenne', 'Mid'), colour: token('--series-7'), format: pct }), ...hidden },
        { ...lineSeries({ label: L('Haute', 'High'), colour: token('--series-7'), format: pct }), ...hidden }
      );
      o.plugins = [...common, cloudBandsPlugin(m.time, [m.cloudLow, m.cloudMid, m.cloudHigh])];
      return o;
    },
    [m.time, m.cloudLow, m.cloudMid, m.cloudHigh]
  );

  // Pressure
  const pExt = extent(m.pressure);
  const pressFmt = (v: number | null) => fmtConverted(v, 'pressure', prefs);
  const trend = pressureTrend(m.time, m.pressureHpa, Date.now() / 1000);
  const trendText = trend ? L(`. Tendance sur 3 h : ${trend.label}${trend.label === 'stable' ? '' : ` (${trend.delta > 0 ? '+' : ''}${num(trend.delta, 1)} hPa)`}`, `. Trend over 3 h: ${trend.label}${trend.label === STEADY ? '' : ` (${trend.delta > 0 ? '+' : ''}${num(trend.delta, 1)} hPa)`}`) : '';
  const pressureCard = chartCard(
    CARD_TITLE.pressure,
    pExt ? L(`Pression de ${pressFmt(pExt[0])} à ${pressFmt(pExt[1])}${trendText}.`, `Pressure from ${pressFmt(pExt[0])} to ${pressFmt(pExt[1])}${trendText}.`) : L('Pas de données de pression.', 'No pressure data.'),
    { head: [L('Heure', 'Time'), L(`Pression (${unitLabel('pressure', prefs)})`, `Pressure (${unitLabel('pressure', prefs)})`)], rows: rows([(i) => pressFmt(m.pressure[i])]) }
  );
  pressureCard.el.dataset.slot = 'pressure';
  body.append(pressureCard.el);
  await charts.add(
    pressureCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: CARD_PLOT_HEIGHT.pressure, minSpan: yFloor('pressure', prefs), yLabel: unitLabel('pressure', prefs), yFormat: (v) => num(v, prefs.pressure === 'inHg' ? 2 : 0), sync });
      o.series.push(lineSeries({ label: L('Pression', 'Pressure'), colour: token('--series-pressure'), width: 2, format: pressFmt }));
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
