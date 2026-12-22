/**
 * Departure planner: the user's route sailed at every whole hour of the next days with the polar
 * time-step engine, on one shared wind function, then scored. Pure functions; the sweep yields
 * between batches so the page stays responsive and can be cancelled.
 */
import type { LatLon } from '../geo';
import { timeStepRoute, timeAtDistance, type TimeStepInput } from './timestep';

const HOUR = 3_600_000;
/** Days covered by the sweep. */
export const SWEEP_DAYS = 5;
/** A gust above the accepted wind by more than this factor puts the departure beyond the limit. */
export const GUST_FACTOR = 1.35;
/** Score weights: speed against the fastest departure, then time not spent beating. */
export const SPEED_WEIGHT = 65;
export const COMFORT_WEIGHT = 35;
export const DEFAULT_MAX_WIND_KN = 25;
export const MIN_MAX_WIND_KN = 10;
export const MAX_MAX_WIND_KN = 60;
export const DEPARTURE_STORAGE_KEY = 'kornog.departures.v1';

/** Strongest gust (knots) near a distance along the route and a time; null when unknown. */
export type GustFn = (distKm: number, tMs: number) => number | null;

export interface DepartureOk {
  ok: true;
  departureMs: number;
  etaMs: number;
  durationH: number;
  /** Strongest mean wind met along the passage, knots. */
  maxWindKn: number;
  /** Strongest gust met at the route's sample points, knots; null when no gust is known. */
  maxGustKn: number | null;
  /** Share of the passage time spent tacking (0-1). */
  beatingShare: number;
  motorH: number;
}

export interface DepartureFail {
  ok: false;
  departureMs: number;
  /** Why the passage cannot be computed (the engine's own sentence). */
  reason: string;
}

export type DepartureEval = DepartureOk | DepartureFail;
export type ScoredDeparture = (DepartureOk & { score: number; overLimit: boolean }) | DepartureFail;

export interface DepartureScores {
  results: ScoredDeparture[];
  /** The best score among calculable departures within the limit; null when there is none. */
  recommended: (DepartureOk & { score: number; overLimit: boolean }) | null;
}

/** Whole hours from the next whole hour, `days` long. */
export function departureCandidates(nowMs: number, days = SWEEP_DAYS, stepMs = HOUR): number[] {
  const first = Math.ceil(nowMs / HOUR) * HOUR;
  const n = Math.floor((days * 24 * HOUR) / stepMs);
  return Array.from({ length: n }, (_, i) => first + i * stepMs);
}

export type SweepInput = Omit<TimeStepInput, 'departureMs'>;

/**
 * One departure: the route sailed by the engine. The strongest wind is read along the recorded
 * track (every engine step), the strongest gust at the sample distances given.
 */
export function evaluateDeparture(input: SweepInput, departureMs: number, gustAt: GustFn, sampleKm: number[]): DepartureEval {
  const res = timeStepRoute({ ...input, departureMs });
  if (!res.ok) return { ok: false, departureMs, reason: res.error.message };
  const origin: LatLon = input.points[0];
  let maxWindKn = 0;
  for (const tp of res.track) {
    const w = input.wind(origin, tp.tMs, tp.distKm);
    if (w && w.twsKn > maxWindKn) maxWindKn = w.twsKn;
  }
  let maxGustKn: number | null = null;
  for (const km of sampleKm) {
    const g = gustAt(km, timeAtDistance(res.track, km));
    if (g !== null && Number.isFinite(g) && (maxGustKn === null || g > maxGustKn)) maxGustKn = g;
  }
  const durationH = (res.etaMs - departureMs) / HOUR;
  const beatingH = res.legs.reduce((s, l) => s + l.tackH, 0);
  const motorH = res.legs.reduce((s, l) => s + l.motorH, 0);
  return { ok: true, departureMs, etaMs: res.etaMs, durationH, maxWindKn, maxGustKn, beatingShare: durationH > 0 ? Math.min(1, beatingH / durationH) : 0, motorH };
}

/** True when the wind or the gusts exceed what the sailor accepts. */
export function beyondLimit(d: Pick<DepartureOk, 'maxWindKn' | 'maxGustKn'>, maxWindKn: number): boolean {
  return d.maxWindKn > maxWindKn || (d.maxGustKn !== null && d.maxGustKn > maxWindKn * GUST_FACTOR);
}

/** Scores out of 100 and the recommended departure (best score within the limit, earliest on a tie). */
export function scoreDepartures(evals: DepartureEval[], maxWindKn: number): DepartureScores {
  const ok = evals.filter((e): e is DepartureOk => e.ok);
  const fastest = ok.length ? Math.min(...ok.map((e) => e.durationH)) : 0;
  let recommended: DepartureScores['recommended'] = null;
  const results = evals.map((e): ScoredDeparture => {
    if (!e.ok) return e;
    const speed = e.durationH > 0 ? fastest / e.durationH : 1;
    const score = Math.round(SPEED_WEIGHT * speed + COMFORT_WEIGHT * (1 - e.beatingShare));
    const scored = { ...e, score, overLimit: beyondLimit(e, maxWindKn) };
    if (!scored.overLimit && (!recommended || score > recommended.score)) recommended = scored;
    return scored;
  });
  return { results, recommended };
}

export interface SweepOptions {
  /** Departures per batch between yields. */
  batch?: number;
  /** Awaited between batches (a macrotask in the app, immediate in tests). */
  yieldFn?: () => Promise<void>;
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
    for (const t of candidates.slice(i, i + batch)) out.push(evaluateDeparture(input, t, gustAt, sampleKm));
    opts.onProgress?.(out.length, candidates.length);
    if (i + batch < candidates.length) await yieldFn();
  }
  return opts.isCancelled?.() ? null : out;
}

/** The accepted wind kept between visits (10-60 kn, 25 by default). */
export function loadMaxWind(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): number {
  try {
    const raw = storage?.getItem(DEPARTURE_STORAGE_KEY);
    const v = raw ? (JSON.parse(raw) as { maxWindKn?: unknown }).maxWindKn : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? clampMaxWind(v) : DEFAULT_MAX_WIND_KN;
  } catch {
    return DEFAULT_MAX_WIND_KN;
  }
}

export function saveMaxWind(kn: number, storage: Pick<Storage, 'setItem'> | undefined = safeStorage()): void {
  try {
    storage?.setItem(DEPARTURE_STORAGE_KEY, JSON.stringify({ maxWindKn: clampMaxWind(kn) }));
  } catch {
    // storage full or blocked: the value simply is not kept
  }
}

export const clampMaxWind = (kn: number) => Math.min(MAX_MAX_WIND_KN, Math.max(MIN_MAX_WIND_KN, Math.round(kn)));

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
