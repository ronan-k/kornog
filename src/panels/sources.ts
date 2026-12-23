/**
 * Which model is behind the numbers. Open-Meteo's automatic forecast joins several models end to end
 * and does not say which. One light request asks the likely ones for the same wind: hours where a
 * model's value is exactly the forecast's are that model's. Nothing is named without that match.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost } from '../data/point-client';
import { formatDayHour, type Values } from './charts';

interface Candidate {
  api: string;
  label: string;
  /** Data set whose metadata carries the run. */
  domain: string;
}

/** What the automatic forecast is made of, region by region (checked against live answers). */
const CANDIDATES: Candidate[] = [
  { api: 'meteofrance_arome_seamless', label: 'AROME', domain: 'meteofrance_arome_france_hd' },
  { api: 'meteofrance_arpege_europe', label: 'ARPEGE Europe', domain: 'meteofrance_arpege_europe' },
  { api: 'icon_d2', label: 'ICON-D2', domain: 'dwd_icon_d2' },
  { api: 'icon_eu', label: 'ICON-EU', domain: 'dwd_icon_eu' },
  { api: 'icon_global', label: 'ICON', domain: 'dwd_icon' },
  { api: 'ukmo_seamless', label: 'UKMO', domain: 'ukmo_global_deterministic_10km' },
  { api: 'metno_nordic', label: 'MET Nordic', domain: 'metno_nordic_pp' },
  { api: 'gfs_hrrr', label: 'HRRR', domain: 'ncep_hrrr_conus' },
  { api: 'ecmwf_ifs', label: 'ECMWF', domain: 'ecmwf_ifs' },
  { api: 'gfs_global', label: 'GFS', domain: 'ncep_gfs013' }
];

/** The automatic wave forecast: same values as this model at every point compared. */
export const WAVE_MODEL = { label: 'MFWAM', domain: 'meteofrance_wave' } as const;

const DAYS = 16;
/** Equal values in a row before a model is named: rounded winds do meet by chance. */
const MIN_RUN = 4;

export interface Segment {
  label: string;
  /** First and last hour, UNIX seconds. */
  from: number;
  to: number;
}

/** Run start by label, UNIX seconds. */
export type Runs = Record<string, number | null>;

export interface Sources {
  segments: Segment[];
  runs: Runs;
}

export function attribute(time: number[], blend: Values, series: Record<string, Values>): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < time.length; ) {
    let run = 0;
    let label = '';
    for (const c of CANDIDATES) {
      const v = series[c.api];
      if (!v) continue;
      let j = i;
      while (j < time.length && typeof blend[j] === 'number' && v[j] === blend[j]) j++;
      if (j - i > run) {
        run = j - i;
        label = c.label;
      }
    }
    if (run < MIN_RUN) {
      i++;
      continue;
    }
    const last = out[out.length - 1];
    if (last?.label === label) last.to = time[i + run - 1];
    else out.push({ label, from: time[i], to: time[i + run - 1] });
    i += run;
  }
  return out;
}

export function segmentAt(segments: Segment[], t: number): Segment | null {
  return segments.find((s) => t >= s.from && t < s.to + 3600) ?? null;
}

/** Models that make a day, in order: « AROME, ARPEGE Europe ». */
export function modelsBetween(segments: Segment[], from: number, to: number): string {
  return segments
    .filter((s) => s.to >= from && s.from < to)
    .map((s) => s.label)
    .join(', ');
}

/** « run 22/12, 03 UTC » */
export function runText(init: number | null | undefined): string {
  if (init === null || init === undefined || !Number.isFinite(init)) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  const d = new Date(init * 1000);
  // No-break spaces: « 03 UTC » alone on a line says nothing
  return `run\u00a0${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}, ${two(d.getUTCHours())}\u00a0UTC`;
}

export function withRun(label: string, runs: Runs): string {
  const run = runText(runs[label]);
  return run ? `${label} (${run})` : label;
}

/** « AROME (run 22/12, 03 UTC) jusqu’à jeu. 24, 02 h, puis ARPEGE Europe » */
export function sourceText(segments: Segment[], runs: Runs, tz: string): string {
  return segments.map((s, i) => L(`${withRun(s.label, runs)}${i < segments.length - 1 ? ` jusqu’à ${formatDayHour(s.to, tz)}` : ''}`, `${withRun(s.label, runs)}${i < segments.length - 1 ? ` until ${formatDayHour(s.to, tz)}` : ''}`)).join(L(', puis ', ', then '));
}

/** Latest run of a data set, unless it came out after the forecast in hand was fetched. */
export async function fetchRun(ctx: AppContext, domain: string, fetchedAt = Infinity): Promise<number | null> {
  try {
    const r = await ctx.client.get<{ last_run_initialisation_time?: number; last_run_availability_time?: number }>(API.runMeta(domain), { cost: 0, ttlMs: 10 * 60_000 });
    if ((r.data.last_run_availability_time ?? 0) * 1000 > fetchedAt) return null;
    return r.data.last_run_initialisation_time ?? null;
  } catch {
    return null;
  }
}

/** Names the models of a loaded automatic forecast. Null when the comparison could not be made. */
export async function fetchSources(ctx: AppContext, place: { lat: number; lon: number }, forecast: { time: number[]; wind: Values; fetchedAt: number }): Promise<Sources | null> {
  try {
    const r = await ctx.client.get<{ hourly?: Record<string, Values> }>(
      buildUrl(API.forecast, {
        latitude: place.lat.toFixed(4),
        longitude: place.lon.toFixed(4),
        hourly: ['wind_speed_10m'],
        models: CANDIDATES.map((c) => c.api),
        forecast_days: DAYS,
        timezone: 'auto',
        wind_speed_unit: 'ms',
        timeformat: 'unixtime'
      }),
      { cost: estimateCost({ variables: 1, models: CANDIDATES.length, days: DAYS }), ttlMs: 60 * 60_000 }
    );
    const hourly = r.data.hourly ?? {};
    const at = new Map((hourly.time ?? []).map((t, i) => [Number(t), i]));
    const series: Record<string, Values> = {};
    for (const c of CANDIDATES) {
      const v = hourly[`wind_speed_10m_${c.api}`];
      if (v) series[c.api] = forecast.time.map((t) => v[at.get(t) ?? -1] ?? null);
    }
    const segments = attribute(forecast.time, forecast.wind, series);
    if (!segments.length) return null;
    const used = CANDIDATES.filter((c) => segments.some((s) => s.label === c.label));
    const runs = await Promise.all([...used, WAVE_MODEL].map(async (c) => [c.label, await fetchRun(ctx, c.domain, forecast.fetchedAt)] as const));
    return { segments, runs: Object.fromEntries(runs) };
  } catch {
    return null;
  }
}

/** The segments met between two hours (UNIX seconds), cut to them. */
export function clipSegments(segments: Segment[], from: number, to: number): Segment[] {
  return segments.filter((s) => s.to >= from && s.from <= to).map((s) => ({ label: s.label, from: Math.max(s.from, from), to: Math.min(s.to, to) }));
}

/**
 * Models and runs of the automatic forecast at one place between two hours (UNIX seconds), for a
 * calculation that read it there: « AROME (run 23/12, 03 UTC) jusqu’à …, puis ARPEGE Europe ».
 * Null when they cannot be told (offline, no match, request refused).
 */
export async function modelsAt(ctx: AppContext, place: { lat: number; lon: number }, from: number, to: number, tz: string): Promise<string | null> {
  try {
    const r = await ctx.client.get<{ hourly?: Record<string, Values> }>(
      buildUrl(API.forecast, {
        latitude: place.lat.toFixed(4),
        longitude: place.lon.toFixed(4),
        hourly: ['wind_speed_10m'],
        forecast_days: DAYS,
        timezone: 'auto',
        wind_speed_unit: 'ms',
        timeformat: 'unixtime'
      }),
      { cost: estimateCost({ variables: 1, days: DAYS }), ttlMs: 60 * 60_000 }
    );
    const time = (r.data.hourly?.time ?? []).map(Number);
    const wind = r.data.hourly?.wind_speed_10m ?? [];
    if (!time.length) return null;
    const sources = await fetchSources(ctx, place, { time, wind, fetchedAt: r.fetchedAt });
    const met = sources ? clipSegments(sources.segments, from, to) : [];
    return met.length && sources ? sourceText(met, sources.runs, tz) : null;
  } catch {
    return null;
  }
}
