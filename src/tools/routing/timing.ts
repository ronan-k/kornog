/**
 * Which departure meets the passes at their hour, and which one is the last that still arrives in
 * time. Both sail the route for real from each candidate and judge it as the departure planner does:
 * a time is never worked out by shifting another plan.
 */
import { withMargin } from '../polars';
import { judge, SWEEP_DAYS, type Breach, type DepartureEval, type DepartureLimits, type JudgedOk } from './departures';
import { gateWindows } from './gates';

const MIN = 60_000;
const HOUR = 60 * MIN;
const STEP_MS = 5 * MIN;
const BATCH = 12;
/** Without a margin of the sailor's own, « in time » still counts what the hour of arrival may be off by, %. */
export const MIN_MARGIN_PCT = 10;
/** How far around the departure planned a better one is sought: one tide before, two after. */
const BEFORE_MS = 13 * HOUR;
const AFTER_MS = 26 * HOUR;

/** The route sailed from one departure. */
export type Sail = (departureMs: number) => DepartureEval;

export interface SearchOptions {
  yieldFn?: () => Promise<void>;
  isCancelled?: () => boolean;
  onProgress?: (share: number) => void;
}
const macrotask = () => new Promise<void>((r) => setTimeout(r, 0));

const passesMet = (r: JudgedOk) => (r.gates ?? []).every((g) => g.state === 'good');
const steps = (ms: number) => Math.ceil(ms / STEP_MS) * STEP_MS;

/**
 * The departure nearest to `departureMs` that meets every pass in its window, inside the limits when
 * there is one; else the nearest that meets the passes, its breaches told. Null when there is none.
 */
export async function fittingDeparture(sail: Sail, departureMs: number, limits: DepartureLimits, opts: SearchOptions & { notBeforeMs: number }): Promise<JudgedOk | null> {
  const planned = sail(departureMs);
  if (!planned.ok || !planned.gates?.length) return null;
  // The passes move roughly with the departure: only the times that may fall in a window are sailed
  const reach = planned.gates.map((c) => {
    const slack = Math.max(HOUR, 0.25 * (c.atMs - departureMs));
    return { at: c.atMs, windows: gateWindows(c.gate, c.way, c.atMs - BEFORE_MS - slack, c.atMs + AFTER_MS + slack), slack };
  });
  const likely = (t: number) => reach.every(({ at, windows, slack }) => windows.some((w) => at + t - departureMs > w.fromMs - slack && at + t - departureMs < w.toMs + slack));
  const candidates: number[] = [];
  for (let t = steps(Math.max(opts.notBeforeMs, departureMs - BEFORE_MS)); t <= departureMs + AFTER_MS; t += STEP_MS) if (likely(t)) candidates.push(t);
  candidates.sort((a, b) => Math.abs(a - departureMs) - Math.abs(b - departureMs));
  let second: JudgedOk | null = null;
  for (let i = 0; i < candidates.length; i++) {
    if (i % BATCH === 0) {
      if (opts.isCancelled?.()) return null;
      if (i) await (opts.yieldFn ?? macrotask)();
    }
    const e = sail(candidates[i]);
    if (!e.ok) continue;
    const r = judge(e, limits);
    if (!passesMet(r)) continue;
    if (!r.breaches.length) return r;
    second ??= r;
  }
  return opts.isCancelled?.() ? null : second;
}

export interface LatestQuery {
  /** Arrive before this. */
  byMs: number;
  /** The boat cannot leave earlier. */
  notBeforeMs: number;
  /** Safety margin on the duration, %. */
  marginPct: number;
  limits: DepartureLimits;
}
export interface LatestResult {
  found: JudgedOk | null;
  /** Departures sailed that arrive in time, whatever they meet. */
  inTime: number;
  /** Departures whose hour of arrival a contrary stream takes away: never counted as in time. */
  held?: number;
  /** What stands in the way of those, the most frequent first. */
  breaches: Breach[];
  /** The soonest arrival of all, margin counted; null when no departure can be sailed. */
  soonestMs: number | null;
  /** Why a departure could not be sailed. */
  reason: string | null;
}

/** The last departure that arrives in time, margin counted, inside every limit and with every pass at its hour. Null when cancelled. */
export async function latestDeparture(sail: Sail, q: LatestQuery, opts: SearchOptions = {}): Promise<LatestResult | null> {
  const first = steps(Math.max(q.notBeforeMs, q.byMs - SWEEP_DAYS * 24 * HOUR));
  const counts = new Map<Breach, number>();
  const out: LatestResult = { found: null, inTime: 0, breaches: [], soonestMs: null, reason: null };
  let done = 0;
  for (let t = Math.floor(q.byMs / STEP_MS) * STEP_MS; t >= first; t -= STEP_MS) {
    if (done++ % BATCH === 0) {
      if (opts.isCancelled?.()) return null;
      opts.onProgress?.((q.byMs - t) / Math.max(1, q.byMs - first));
      if (done > 1) await (opts.yieldFn ?? macrotask)();
    }
    const e = sail(t);
    if (!e.ok) {
      out.reason = e.reason;
      continue;
    }
    if (e.passages.some((p) => p.held)) {
      out.held = (out.held ?? 0) + 1;
      continue;
    }
    const arrival = withMargin(t, e.etaMs, q.marginPct);
    out.soonestMs = Math.min(out.soonestMs ?? Infinity, arrival);
    if (arrival > q.byMs) continue;
    out.inTime++;
    const r = judge(e, q.limits);
    const met = passesMet(r);
    if (!r.breaches.length && met) return { ...out, found: r };
    for (const b of new Set<Breach>(met ? r.breaches : [...r.breaches, 'gate'])) counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  if (opts.isCancelled?.()) return null;
  return { ...out, breaches: [...counts].sort((a, b) => b[1] - a[1]).map(([b]) => b) };
}
