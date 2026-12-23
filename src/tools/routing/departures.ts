/**
 * Departure planner: the user's route sailed at every whole hour of the next days with the polar
 * time-step engine, on one shared wind function, then judged against the sailor's own limits (wind,
 * gusts, waves, daylight) and only then ranked by time. Pure functions; the sweep yields between
 * batches so the page stays responsive and can be cancelled.
 */
import { KN_PER_MS } from '../../data/units';
import type { WindowLimits } from '../../panels/window';
import { parseStoredObject, safeStorage } from '../../state/storage';
import { KM_PER_NM, type LatLon } from '../geo';
import { mostlyCalm, windsAlong } from './calm';
import { inTheDark, passageLight, type PassageLight } from './daylight';
import { gateCrossings, gateMissed, type GateCrossing } from './gates';
import { crossings, trackNodes, type PassageCrossing } from './passages';
import type { PlanLeg } from './plan';
import { timeStepRoute, timeAtDistance, type TimeStepInput } from './timestep';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Days covered by the sweep. */
export const SWEEP_DAYS = 5;
export const MIN_MAX_WIND_KN = 10;
export const MAX_MAX_WIND_KN = 60;
/** Where older versions kept one accepted wind, before the limits were shared with the Fenêtre tab. */
const OLDER_KEY = 'kornog.departures.v1';
const OLDER_GUST_FACTOR = 1.35;

/** Gust (knots) at one of the route's sample points and a time; null when unknown. */
export type GustFn = (sampleIndex: number, tMs: number) => number | null;
/** Wave height (m), the same way. */
export type WaveFn = (sampleIndex: number, tMs: number) => number | null;

/** How long after the departure the forecast must reach: at least a day, the distance at 2 kn, at most 10 days. */
export function passageHorizonMs(totalKm: number): number {
  return Math.min(10 * DAY, Math.max(DAY, (totalKm / (2 * KM_PER_NM)) * HOUR));
}

export interface DepartureOk {
  ok: true;
  departureMs: number;
  etaMs: number;
  durationH: number;
  /** Strongest mean wind met along the passage, knots. */
  maxWindKn: number;
  /** Strongest gust met at the route's sample points, knots; null when no gust is known. */
  maxGustKn: number | null;
  /** Sample points passed with no known gust: the strongest gust may then be understated. */
  gustGaps: number;
  /** Highest waves met, metres; null when none is known. */
  maxWaveM: number | null;
  /** Sample points passed with no known wave height. */
  waveGaps: number;
  light: PassageLight;
  /** Known narrows on the way, with the tidal stream at the time the boat is there. */
  passages: PassageCrossing[];
  /** Passes with a sourced rule on the way, and whether their hour is right. */
  gates?: GateCrossing[];
  /** Share of the passage time spent tacking (0-1). */
  beatingShare: number;
  motorH: number;
  /** Mean wind at even times along the way, knots: what « trop calme » is read on. */
  windsKn?: number[];
}

export interface DepartureFail {
  ok: false;
  departureMs: number;
  /** Why the passage cannot be computed (the engine's own sentence). */
  reason: string;
}

export type DepartureEval = DepartureOk | DepartureFail;

/** The limits a departure is judged on, in knots and metres. */
export interface DepartureLimits {
  /** Under it the passage is « trop calme »: told, never forbidden. */
  windMinKn?: number;
  windMaxKn: number;
  gustMaxKn: number;
  waveMaxM: number;
  daylightOnly: boolean;
}

export const departureLimits = (l: WindowLimits): DepartureLimits => ({ windMinKn: l.windMin * KN_PER_MS, windMaxKn: l.windMax * KN_PER_MS, gustMaxKn: l.gustMax * KN_PER_MS, waveMaxM: l.waveMax, daylightOnly: l.daylightOnly });

/**
 * What forbids recommending a departure: outside the limits, unknown (which cannot be inside them),
 * a narrows crossed against a strong stream or with the wind against it, or a pass at the wrong hour.
 */
export type Breach = 'wind' | 'gust' | 'wave' | 'night' | 'stream' | 'crossStream' | 'windAgainstStream' | 'gate' | 'gustUnknown' | 'waveUnknown';

export type JudgedOk = DepartureOk & {
  breaches: Breach[];
  /** How far outside the limits, 0 when inside: only used to order the departures that do not fit. */
  excess: number;
  /** Less wind than the sailor wants most of the way: possible, probably under engine. */
  calm: boolean;
};
export type JudgedDeparture = JudgedOk | DepartureFail;

export interface DepartureVerdict {
  results: JudgedDeparture[];
  /** The shortest passage among the departures inside every limit; null when there is none. */
  recommended: JudgedOk | null;
  /** When none fits: the one closest to the limits. Never a recommendation. */
  leastBad: JudgedOk | null;
}

/** Whole hours from the first one at or after `fromMs`, `days` long. */
export function departureCandidates(fromMs: number, days = SWEEP_DAYS, stepMs = HOUR): number[] {
  const first = Math.ceil(fromMs / HOUR) * HOUR;
  const n = Math.floor((days * 24 * HOUR) / stepMs);
  return Array.from({ length: n }, (_, i) => first + i * stepMs);
}

export type SweepInput = Omit<TimeStepInput, 'departureMs'>;

/**
 * One departure: the route sailed by the engine. The strongest wind is the engine's own (the one
 * the plan shows), the strongest gust is read at the sample distances given.
 */
export function evaluateDeparture(input: SweepInput, departureMs: number, gustAt: GustFn, sampleKm: number[], waveAt: WaveFn = () => null): DepartureEval {
  const res = timeStepRoute({ ...input, departureMs });
  if (!res.ok) return { ok: false, departureMs, reason: res.error.message };
  const maxWindKn = Math.max(0, ...res.legs.map((l) => l.maxTws.kn));
  let maxGustKn: number | null = null;
  let gustGaps = 0;
  let maxWaveM: number | null = null;
  let waveGaps = 0;
  sampleKm.forEach((km, i) => {
    const t = timeAtDistance(res.track, km);
    const w = waveAt(i, t);
    if (w === null || !Number.isFinite(w)) waveGaps++;
    else if (maxWaveM === null || w > maxWaveM) maxWaveM = w;
    const g = gustAt(i, t);
    if (g === null || !Number.isFinite(g)) gustGaps++;
    else if (maxGustKn === null || g > maxGustKn) maxGustKn = g;
  });
  const durationH = (res.etaMs - departureMs) / HOUR;
  const beatingH = res.legs.reduce((s, l) => s + l.tackH, 0);
  const motorH = res.legs.reduce((s, l) => s + l.motorH, 0);
  const light = passageLight([{ ...input.points[0], tMs: departureMs }, ...res.legs.map((l) => ({ ...input.points[l.index + 1], tMs: l.endMs }))]);
  const nodes = trackNodes(input.points, res.track);
  const passages = crossings(nodes, input.wind);
  return { ok: true, departureMs, etaMs: res.etaMs, durationH, maxWindKn, maxGustKn, gustGaps, maxWaveM, waveGaps, light, passages, gates: gateCrossings(nodes), beatingShare: durationH > 0 ? Math.min(1, beatingH / durationH) : 0, motorH, windsKn: windsAlong(nodes, input.wind) };
}

/** A plan already sailed (the optimised route) read as a departure, so that the same limits judge it. */
export function evaluatePlan(legs: PlanLeg[], wind: SweepInput['wind'], waveAt: (p: LatLon, tMs: number) => number | null): DepartureOk {
  const from = legs[0];
  const to = legs[legs.length - 1];
  const nodes = [{ ...from.from, tMs: from.startMs, distKm: 0 }, ...legs.map((l) => ({ ...l.to, tMs: l.endMs, distKm: l.cumKm }))];
  const known = (values: (number | null)[]) => values.filter((v): v is number => v !== null && Number.isFinite(v));
  const gusts = known(legs.map((l) => l.gustKn));
  const waves = nodes.map((n) => waveAt(n, n.tMs));
  const sea = known(waves);
  const durationH = (to.endMs - from.startMs) / HOUR;
  const beatingH = legs.reduce((s, l) => s + (l.mode === 'tack' ? l.durationH : 0), 0);
  return {
    ok: true,
    departureMs: from.startMs,
    etaMs: to.endMs,
    durationH,
    maxWindKn: Math.max(0, ...legs.map((l) => l.maxTwsKn)),
    maxGustKn: gusts.length ? Math.max(...gusts) : null,
    gustGaps: legs.length - gusts.length,
    maxWaveM: sea.length ? Math.max(...sea) : null,
    waveGaps: waves.length - sea.length,
    light: passageLight(nodes),
    passages: crossings(nodes, wind),
    gates: gateCrossings(nodes),
    beatingShare: durationH > 0 ? Math.min(1, beatingH / durationH) : 0,
    motorH: legs.reduce((s, l) => s + l.motorH, 0),
    windsKn: windsAlong(nodes, wind)
  };
}

/** Values stored in m/s come back from knots with a rounding error. */
const EPS = 1e-6;
const over = (v: number | null, max: number) => (v !== null && v > max + EPS ? (v - max) / Math.max(max, 0.1) : 0);

export function judge(d: DepartureOk, l: DepartureLimits): JudgedOk {
  const wind = over(d.maxWindKn, l.windMaxKn);
  const gust = over(d.maxGustKn, l.gustMaxKn);
  const wave = over(d.maxWaveM, l.waveMaxM);
  const night = l.daylightOnly && inTheDark(d.light);
  const gustUnknown = d.maxGustKn === null || d.gustGaps > 0;
  const waveUnknown = d.maxWaveM === null || d.waveGaps > 0;
  const stream = d.passages.some((p) => p.against);
  const across = d.passages.some((p) => p.across);
  const windAgainst = d.passages.some((p) => p.windAgainst);
  const gate = (d.gates ?? []).some(gateMissed);
  const breaches: Breach[] = [];
  if (wind > 0) breaches.push('wind');
  if (gust > 0) breaches.push('gust');
  if (wave > 0) breaches.push('wave');
  if (night) breaches.push('night');
  if (stream) breaches.push('stream');
  if (across) breaches.push('crossStream');
  if (windAgainst) breaches.push('windAgainstStream');
  if (gate) breaches.push('gate');
  if (gustUnknown) breaches.push('gustUnknown');
  if (waveUnknown) breaches.push('waveUnknown');
  // A passage all in the dark, a bad narrows or a value unknown weighs as much as twice the limit
  const dark = night ? (d.light.durationMs > 0 ? d.light.darkMs / d.light.durationMs : 1) : 0;
  return { ...d, breaches, excess: wind + gust + wave + dark + (stream ? 1 : 0) + (d.passages.some((p) => p.held === 'stopped') ? 1 : 0) + (across ? 1 : 0) + (windAgainst ? 1 : 0) + (gate ? 1 : 0) + (gustUnknown ? 1 : 0) + (waveUnknown ? 1 : 0), calm: mostlyCalm(d.windsKn, l.windMinKn) };
}

const minutes = (d: DepartureOk) => Math.round(d.durationH * 60);
/** Inside the limits first, those with wind enough before the calm ones, by time; then the closest to the limits; the earliest when equal. */
export const byPreference = (a: JudgedOk, b: JudgedOk): number =>
  Number(a.breaches.length > 0) - Number(b.breaches.length > 0) || (a.breaches.length || b.breaches.length ? 0 : Number(a.calm) - Number(b.calm)) || a.excess - b.excess || minutes(a) - minutes(b) || a.departureMs - b.departureMs;

export function judgeDepartures(evals: DepartureEval[], limits: DepartureLimits): DepartureVerdict {
  const results = evals.map((e): JudgedDeparture => (e.ok ? judge(e, limits) : e));
  const best = results.filter((r): r is JudgedOk => r.ok).sort(byPreference)[0] ?? null;
  const fits = best !== null && best.breaches.length === 0;
  return { results, recommended: fits ? best : null, leastBad: fits ? null : best };
}

export interface SweepOptions {
  /** Departures per batch between yields. */
  batch?: number;
  /** Awaited between batches (a macrotask in the app, immediate in tests). */
  yieldFn?: () => Promise<void>;
  /** Wave height along the route; unknown everywhere when absent. */
  waveAt?: WaveFn;
  onProgress?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
}

/** Every candidate evaluated in batches; null when cancelled. */
export async function sweepDepartures(input: SweepInput, candidates: number[], gustAt: GustFn, sampleKm: number[], opts: SweepOptions = {}): Promise<DepartureEval[] | null> {
  const batch = Math.max(1, opts.batch ?? 10);
  const yieldFn = opts.yieldFn ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  const out: DepartureEval[] = [];
  for (let i = 0; i < candidates.length; i += batch) {
    if (opts.isCancelled?.()) return null;
    for (const t of candidates.slice(i, i + batch)) out.push(evaluateDeparture(input, t, gustAt, sampleKm, opts.waveAt));
    opts.onProgress?.(out.length, candidates.length);
    if (i + batch < candidates.length) await yieldFn();
  }
  return opts.isCancelled?.() ? null : out;
}

/**
 * The accepted wind an older version kept for this planner alone, once: the shared limits with that
 * wind and the gusts it allowed when it is stricter than `now`, else null.
 */
export function takeOlderLimit(now: WindowLimits, storage = safeStorage() as Pick<Storage, 'getItem' | 'removeItem'> | undefined): WindowLimits | null {
  try {
    const kn = parseStoredObject(storage?.getItem(OLDER_KEY)).maxWindKn;
    storage?.removeItem(OLDER_KEY);
    if (typeof kn !== 'number' || !(kn > 0)) return null;
    const windMax = kn / KN_PER_MS;
    return windMax < now.windMax ? { ...now, windMin: Math.min(now.windMin, windMax), windMax, gustMax: Math.min(now.gustMax, windMax * OLDER_GUST_FACTOR) } : null;
  } catch {
    return null;
  }
}

export const clampMaxWind = (kn: number) => Math.min(MAX_MAX_WIND_KN, Math.max(MIN_MAX_WIND_KN, Math.round(kn * 10) / 10));
