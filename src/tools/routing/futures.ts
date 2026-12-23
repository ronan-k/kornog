/**
 * « Et si la prévision se trompe ? »: the track already found, sailed again with the wind of every
 * scenario of an ensemble, then judged on the sailor's limits as any departure is. What comes out is
 * a count of scenarios and what breaks first in the others, never a probability of safety.
 *
 * Cost, measured on the service's own `x-ratelimit-cost` header (2026-12-23): 51 members × 3 variables
 * / 10 = 15.3 weighted calls a place, whatever the days up to 14. Hence few places, one request, and
 * only on demand. The wave ensembles the service lists answered with nothing but empty values that
 * day: the waves stay those of the single forecast.
 */
import { API, buildUrl, estimateCost } from '../../data/point-client';
import { quantileSorted } from '../../panels/ensemble';
import { pathLength, samplePolyline, type LatLon } from '../geo';
import { byPreference, evaluateDeparture, judge, type Breach, type DepartureEval, type DepartureLimits, type JudgedDeparture, type JudgedOk, type SweepInput, type WaveFn } from './departures';
import { gateMissed } from './gates';
import { alongRouteWind, seriesFromBlock, type HourlySeries, type WindFn } from './wind';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const VARIABLES = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'] as const;
export const MAX_PLACES = 6;
/** Two departures nearer than this meet much the same weather: comparing them teaches nothing. */
const APART_MS = 3 * HOUR;
/** Share of the scenarios another departure must keep on top of ours to be worth a word. */
const CLEARLY = 0.15;

export interface Ensemble {
  api: string;
  label: string;
  gridKm: number;
  members: number;
  maxDays: number;
}
/** Both are the ensemble of the European Centre: its own grid, over Europe and six days, or the coarse one, everywhere and 15 days. */
export const ENSEMBLES: { fine: Ensemble; coarse: Ensemble } = {
  fine: { api: 'ecmwf_ifs_europe_ensemble', label: 'ECMWF ENS', gridKm: 9, members: 51, maxDays: 7 },
  coarse: { api: 'ecmwf_ifs025', label: 'ECMWF ENS', gridKm: 25, members: 51, maxDays: 15 }
};
/** The fine one ends 144 h after a run that may be more than a day old before the next comes out. */
const FINE_REACH_MS = 4.75 * DAY;

export const chooseEnsemble = (lastEtaMs: number, nowMs: number): Ensemble => (lastEtaMs - nowMs <= FINE_REACH_MS ? ENSEMBLES.fine : ENSEMBLES.coarse);

export interface Place extends LatLon {
  distKm: number;
}

/** About one place per cell of the ensemble, both ends included. */
export function futurePlaces(points: LatLon[], gridKm: number): Place[] {
  const total = pathLength(points);
  const n = Math.min(MAX_PLACES, Math.max(2, Math.round(total / gridKm) + 1));
  return samplePolyline(points, total / (n - 1)).map(({ lat, lon, distKm }) => ({ lat, lon, distKm }));
}

export function futuresRequest(places: Place[], e: Ensemble, toMs: number, nowMs: number): { url: string; cost: number } {
  const days = Math.min(e.maxDays, Math.max(1, Math.floor(toMs / DAY) - Math.floor(nowMs / DAY) + 1));
  const url = buildUrl(API.ensemble, {
    latitude: places.map((p) => p.lat.toFixed(4)),
    longitude: places.map((p) => p.lon.toFixed(4)),
    hourly: [...VARIABLES],
    models: e.api,
    // A cell taken for land has less wind than the water beside it
    cell_selection: 'sea',
    wind_speed_unit: 'kn',
    timeformat: 'unixtime',
    forecast_days: days
  });
  return { url, cost: estimateCost({ locations: places.length, variables: VARIABLES.length, members: e.members, days }) };
}

export interface EnsembleBlock {
  hourly?: Record<string, (number | null)[]>;
}
export interface Scenario {
  wind: WindFn;
  /** Gust, knots, at a distance along the route; null when unknown. */
  gust: (km: number, tMs: number) => number | null;
}

/** The figure stamped at an hour is the strongest gust of the hour before it. */
function hourGust(s: HourlySeries, tMs: number): number | null {
  const i = Math.ceil((tMs - s.timesMs[0]) / HOUR - 1e-9);
  return i < 0 ? null : (s.gustKn?.[i] ?? null);
}

/** One scenario per member with a wind at every place; the others are left out, not counted as good. */
export function scenariosFrom(list: EnsembleBlock[], places: Place[]): Scenario[] {
  const first = list[0]?.hourly ?? {};
  const suffixes = Object.keys(first).filter((k) => k.startsWith(VARIABLES[0])).map((k) => k.slice(VARIABLES[0].length));
  return suffixes.flatMap((x) => {
    const series = places.map((_, i) => {
      const h = list[i]?.hourly;
      return h && seriesFromBlock({ time: h.time as number[], wind_speed_10m: h[`${VARIABLES[0]}${x}`], wind_direction_10m: h[`${VARIABLES[1]}${x}`], wind_gusts_10m: h[`${VARIABLES[2]}${x}`] }, 1);
    });
    if (!series.every((s): s is HourlySeries => !!s)) return [];
    const gust = (km: number, tMs: number) => {
      let i = 0;
      while (i < places.length - 2 && places[i + 1].distKm < km) i++;
      const a = hourGust(series[i], tMs);
      if (places.length < 2) return a;
      const b = hourGust(series[i + 1], tMs);
      const span = places[i + 1].distKm - places[i].distKm;
      const f = span > 0 ? Math.min(1, Math.max(0, (km - places[i].distKm) / span)) : 0;
      return a === null || b === null ? null : a + (b - a) * f;
    };
    return [{ wind: alongRouteWind(places, series), gust }];
  });
}

interface Mark {
  km: number;
  tMs: number;
  windKn: number;
  gustKn: number | null;
  waveM: number | null;
}
export interface ScenarioRun {
  met: DepartureEval;
  marks: Mark[];
  /** The scenario has no wind left before the arrival. */
  beyond: boolean;
  /** Where and when the boat was last sailed. */
  last: { km: number; tMs: number };
}

export interface SailOptions {
  isCancelled?: () => boolean;
  yieldFn?: () => Promise<void>;
}

/** The same track, from the same departure, in every scenario; null when cancelled. */
export async function sailScenarios(scenarios: Scenario[], input: Omit<SweepInput, 'wind'>, departureMs: number, sampleKm: number[], waveAt: WaveFn, opts: SailOptions = {}): Promise<ScenarioRun[] | null> {
  const out: ScenarioRun[] = [];
  for (let k = 0; k < scenarios.length; k++) {
    if (opts.isCancelled?.()) return null;
    if (k && k % 10 === 0) await (opts.yieldFn ?? (() => new Promise<void>((r) => setTimeout(r, 0))))();
    const s = scenarios[k];
    const marks: Mark[] = [];
    const run = { beyond: false, last: { km: 0, tMs: departureMs } };
    let sailing = true;
    const wind: WindFn = (p, tMs, km = 0) => {
      const w = s.wind(p, tMs, km);
      if (sailing) {
        run.last = { km, tMs };
        if (!w) run.beyond = true;
      }
      return w;
    };
    const met = evaluateDeparture({ ...input, wind }, departureMs, (i, tMs) => {
      // The passage is sailed by now: what is read from here on only describes it
      sailing = false;
      const km = sampleKm[i];
      const gustKn = s.gust(km, tMs);
      marks.push({ km, tMs, gustKn, windKn: s.wind(input.points[0], tMs, km)?.twsKn ?? 0, waveM: waveAt(i, tMs) });
      return gustKn;
    }, sampleKm, waveAt);
    out.push({ met, marks, ...run });
  }
  return opts.isCancelled?.() ? null : out;
}

export type BreakKind = Exclude<Breach, 'gustUnknown' | 'waveUnknown'> | 'calm';
interface Break {
  kind: BreakKind;
  tMs: number | null;
  /** Distance from the start; null when it is not a matter of place. */
  km: number | null;
  /** The pass concerned. */
  pass?: string;
}

export interface Futures {
  departureMs: number;
  /** Scenarios sailed. */
  total: number;
  /** Scenarios inside every limit all along the route. */
  kept: number;
  /** What breaks first most often in the others, and the middle one of those. */
  first: (Break & { count: number }) | null;
  /** Scenarios that reach the end. */
  arrived: number;
  /** Arrivals of eight scenarios out of ten, among those that arrive. */
  arrivals: [number, number] | null;
  /** Strongest gust of the passage, the same way; `gustMaxKn`: in the worst scenario. */
  gustKn: [number, number] | null;
  gustMaxKn: number | null;
  /** Something could not be compared with its limit, over all or part of the route. */
  gustUnchecked: boolean;
  waveUnchecked: boolean;
  /** The ensemble ends before the arrival: nothing can be answered. */
  beyond: boolean;
}

function firstBreak(run: ScenarioRun, l: DepartureLimits): Break | null {
  const d = run.met;
  if (!d.ok) return { kind: 'calm', tMs: run.last.tMs, km: run.last.km };
  const breaches = judge(d, l).breaches.filter((b): b is Exclude<BreakKind, 'calm'> => b !== 'gustUnknown' && b !== 'waveUnknown');
  const at = (value: (m: Mark) => number | null, max: number): Omit<Break, 'kind'> => {
    // The strongest wind is the one of the steps sailed: between two marks, the nearest to it stands for it
    const m = run.marks.find((x) => (value(x) ?? 0) > max + 1e-6) ?? run.marks.reduce((a, b) => ((value(b) ?? 0) > (value(a) ?? 0) ? b : a));
    return { tMs: m.tMs, km: m.km };
  };
  const pass = (p: { name: string; fromMs: number } | undefined): Omit<Break, 'kind'> => ({ tMs: p?.fromMs ?? null, km: null, pass: p?.name });
  const where: Record<Exclude<BreakKind, 'calm'>, () => Omit<Break, 'kind'>> = {
    wind: () => at((m) => m.windKn, l.windMaxKn),
    gust: () => at((m) => m.gustKn, l.gustMaxKn),
    wave: () => at((m) => m.waveM, l.waveMaxM),
    night: () => ({ tMs: d.light.departureDark ? d.departureMs : d.light.sunset, km: null }),
    stream: () => pass(d.passages.find((p) => p.against)),
    crossStream: () => pass(d.passages.find((p) => p.across)),
    windAgainstStream: () => pass(d.passages.find((p) => p.windAgainst)),
    gate: () => {
      const g = (d.gates ?? []).find(gateMissed);
      return { tMs: g?.atMs ?? null, km: null, pass: g?.gate.name };
    }
  };
  const all = breaches.map((kind): Break => ({ kind, ...where[kind]() }));
  return all.length ? all.reduce((a, b) => ((b.tMs ?? Infinity) < (a.tMs ?? Infinity) ? b : a)) : null;
}

const spread = (values: number[]): [number, number] | null => {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return [quantileSorted(sorted, 0.1), quantileSorted(sorted, 0.9)];
};

export function countFutures(departureMs: number, runs: ScenarioRun[], limits: DepartureLimits): Futures {
  const none: Futures = { departureMs, total: runs.length, kept: 0, arrived: 0, first: null, arrivals: null, gustKn: null, gustMaxKn: null, gustUnchecked: false, waveUnchecked: false, beyond: true };
  if (!runs.length || runs.some((r) => r.beyond)) return none;
  const breaks = runs.map((r) => firstBreak(r, limits)).filter((b): b is Break => b !== null);
  const kinds = new Map<BreakKind, Break[]>();
  for (const b of breaks) kinds.set(b.kind, [...(kinds.get(b.kind) ?? []), b]);
  const main = [...kinds.values()].sort((a, b) => b.length - a.length)[0];
  const byTime = main?.slice().sort((a, b) => (a.tMs ?? Infinity) - (b.tMs ?? Infinity));
  const arrived = runs.flatMap((r) => (r.met.ok ? [r.met] : []));
  const gusts = arrived.flatMap((d) => (d.maxGustKn === null ? [] : [d.maxGustKn]));
  return {
    ...none,
    beyond: false,
    kept: runs.length - breaks.length,
    arrived: arrived.length,
    first: main ? { ...byTime[(main.length - 1) >> 1], count: main.length } : null,
    arrivals: spread(arrived.filter((d) => !d.passages.some((p) => p.held)).map((d) => d.etaMs)),
    gustKn: spread(gusts),
    gustMaxKn: gusts.length ? Math.max(...gusts) : null,
    gustUnchecked: arrived.some((d) => d.maxGustKn === null || d.gustGaps > 0),
    waveUnchecked: arrived.some((d) => d.maxWaveM === null || d.waveGaps > 0)
  };
}

/** The best others of a comparison, at most two, far enough apart to be other choices. */
export function pickDepartures(lookedMs: number, results: readonly JudgedDeparture[], max = 2): JudgedOk[] {
  const out: JudgedOk[] = [];
  for (const r of results.filter((x): x is JudgedOk => x.ok).sort(byPreference)) {
    if (out.length === max) break;
    if ([lookedMs, ...out.map((x) => x.departureMs)].every((t) => Math.abs(t - r.departureMs) >= APART_MS)) out.push(r);
  }
  return out;
}

/** Among the others, one that keeps many more scenarios than the first and that the forecast itself finds inside the limits. */
export function clearlyBetter(all: readonly Futures[], others: readonly JudgedOk[]): Futures | null {
  const [looked, ...rest] = all;
  if (!looked || looked.beyond) return null;
  const best = rest.filter((f) => !f.beyond && others.find((d) => d.departureMs === f.departureMs)?.breaches.length === 0).sort((a, b) => b.kept - a.kept)[0];
  return best && best.kept - looked.kept >= CLEARLY * looked.total ? best : null;
}
