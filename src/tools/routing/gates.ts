/**
 * The right hour at the passes ruled by the stream. The window of a pass opens once the stream has
 * turned according to every source and closes before it turns back according to any of them; the
 * error of the predicted tide is taken off both ends, then the error of the boat's own hour. What is
 * uncertain therefore always narrows the window, down to none at all.
 */
import { NARROWS } from '../../data/stream-atlas';
import { streamAt } from '../../data/streams';
import { TIDE_GATES, type TideGate, type TurnMark } from '../../data/tide-gates';
import { TIDE_PORTS } from '../../data/tide-ports';
import { portExtremes } from '../../data/tides';
import type { TideExtreme } from '../../data/turning-points';
import { KN_PER_MS } from '../../data/units';
import { bearing, haversine, rad, type LatLon } from '../geo';
import type { RouteNode } from './passages';

const MIN = 60_000;
const HOUR = 60 * MIN;
const SLOT_MS = 24 * HOUR;
/** Kornog's own caution where slack is wanted: how strong a fair stream may get, and how long after the turn. */
export const NEAR_SLACK_KN = 5;
const NEAR_SLACK_MS = 90 * MIN;
/** A window is told in steps of five minutes; shorter than ten, nobody can aim at it. */
const STEP_MS = 5 * MIN;
const SHORTEST_MS = 10 * MIN;
/**
 * The hour of passage is known to within this share of the time under way, and never better than five
 * minutes: half a knot of stream that the plan does not count is a tenth of a cruiser's speed.
 */
const TIMING_SHARE = 0.1;
const TIMING_MIN = 5;

export interface TideWindow {
  fromMs: number;
  toMs: number;
}

/**
 * good: the right hour; tight: right, but too close to the ends for a passage so far ahead; against:
 * the stream is foul; turn: too close to a turn to know; late: fair, but already strong where slack is wanted.
 */
export type GateState = 'good' | 'tight' | 'against' | 'turn' | 'late';

export interface GateCrossing {
  gate: TideGate;
  way: 0 | 1;
  atMs: number;
  state: GateState;
  /** The window to aim at, nearest to the hour of passage; null when none can be given for sure. */
  window: TideWindow | null;
  /** Why there is none: the stream too strong at these tides, or a passage too far ahead to be timed. */
  none?: 'strong' | 'far';
}

const portOf = (name: string) => TIDE_PORTS.find((p) => p.name === name)!;

const extremes = new Map<string, TideExtreme[]>();
/** The tides of a port around a day, one day more on each side. */
function tidesAround(port: string, tMs: number): TideExtreme[] {
  const slot = Math.floor(tMs / SLOT_MS);
  const key = `${port} ${slot}`;
  let list = extremes.get(key);
  if (!list) {
    list = portExtremes(portOf(port), ((slot - 1) * SLOT_MS) / 1000, ((slot + 2) * SLOT_MS) / 1000);
    if (extremes.size > 200) extremes.clear();
    extremes.set(key, list);
  }
  return list;
}

/** When the stream turns by one source, for the high water `highS` of the gate's port (unix seconds). */
export function turnTimes(g: TideGate, m: TurnMark, highS: number): number | null {
  const list = tidesAround(m.port ?? g.port, highS * 1000);
  if (m.port) {
    const near = list.filter((e) => e.kind === 'high').reduce<TideExtreme | null>((a, b) => (a && Math.abs(a.t - highS) <= Math.abs(b.t - highS) ? a : b), null);
    return near && near.t + m.min * 60;
  }
  if (m.of === 'high') return highS + m.min * 60;
  const lows = list.filter((e) => e.kind === 'low');
  const low = m.of === 'lowAfter' ? lows.find((e) => e.t > highS) : lows.filter((e) => e.t < highS).pop();
  return low ? low.t + m.min * 60 : null;
}

const errorMs = (g: TideGate) => (portOf(g.port).minutes + (g.extraMin ?? 0)) * MIN;
/** Error of the predicted tide counted in a gate's window, minutes. */
export const tideErrorMin = (g: TideGate): number => errorMs(g) / MIN;

/** Earliest and latest turn to each side, all sources together, around a day. */
function turnRanges(g: TideGate, way: 0 | 1, tMs: number): TideWindow[] {
  return tidesAround(g.port, tMs)
    .filter((e) => e.kind === 'high')
    .flatMap((e) => {
      const at = g.ways[way].turns.map((m) => turnTimes(g, m, e.t));
      return at.some((t) => t === null) ? [] : [{ fromMs: Math.min(...(at as number[])) * 1000, toMs: Math.max(...(at as number[])) * 1000 }];
    });
}

/** When the stream turns this way between two times, first to last source. */
export function turnsAround(g: TideGate, way: 0 | 1, fromMs: number, toMs: number): TideWindow[] {
  const all = [fromMs, (fromMs + toMs) / 2, toMs].flatMap((t) => turnRanges(g, way, t)).filter((w) => w.toMs > fromMs && w.fromMs < toMs);
  return [...new Map(all.map((w) => [Math.round((w.fromMs + w.toMs) / 2 / HOUR), w])).values()].sort((a, b) => a.fromMs - b.fromMs);
}

const windows = new Map<string, TideWindow[]>();
/** While the stream surely sets this way, tide error off both ends; those that open within a day. */
function fairWithin(g: TideGate, way: 0 | 1, slot: number): TideWindow[] {
  const key = `${g.id} ${way} ${slot}`;
  let list = windows.get(key);
  if (!list) {
    const mid = (r: TideWindow) => (r.fromMs + r.toMs) / 2;
    // Turns up to a day around: the ranges of three days, each once
    const spread = (w: 0 | 1) => [...new Map([-1, 0, 1].flatMap((d) => turnRanges(g, w, (slot + d) * SLOT_MS)).map((r) => [Math.round(mid(r) / HOUR), r])).values()].sort((a, b) => mid(a) - mid(b));
    const back = spread(way === 0 ? 1 : 0);
    list = spread(way).flatMap((r) => {
      const next = back.find((b) => mid(b) > mid(r));
      const w = next && { fromMs: r.toMs + errorMs(g), toMs: next.fromMs - errorMs(g) };
      return w && w.toMs > w.fromMs && Math.floor(w.fromMs / SLOT_MS) === slot ? [w] : [];
    });
    if (windows.size > 200) windows.clear();
    windows.set(key, list);
  }
  return list;
}

function fair(g: TideGate, way: 0 | 1, fromMs: number, toMs: number): TideWindow[] {
  const out: TideWindow[] = [];
  for (let s = Math.floor(fromMs / SLOT_MS) - 1; s <= Math.floor(toMs / SLOT_MS); s++) out.push(...fairWithin(g, way, s));
  return out.filter((w) => w.toMs > fromMs && w.fromMs < toMs);
}

/** Where slack is wanted, the window ends as soon as the stream may be strong; null when it already is. */
function nearSlack(g: TideGate, w: TideWindow): TideWindow | null {
  const n = NARROWS.find((x) => x.name === g.name)!;
  const strong = (t: number) => [t, t + errorMs(g)].some((x) => (streamAt(n, x / 1000)?.speed ?? Infinity) * KN_PER_MS > NEAR_SLACK_KN);
  const end = Math.min(w.toMs, w.fromMs + NEAR_SLACK_MS);
  let t = w.fromMs;
  if (strong(t)) return null;
  while (t + STEP_MS <= end && !strong(t + STEP_MS)) t += STEP_MS;
  return { fromMs: w.fromMs, toMs: t };
}

/** The windows of a pass between two times, tide error counted; the error of the boat's hour is not. */
export function gateWindows(g: TideGate, way: 0 | 1, fromMs: number, toMs: number): TideWindow[] {
  return fair(g, way, fromMs, toMs).flatMap((w) => (g.nearSlack ? (nearSlack(g, w) ?? []) : w));
}

/** How far the hour of passage may be off after so long under way, minutes. */
export const timingErrorMin = (underWayMs: number): number => Math.max(TIMING_MIN, (TIMING_SHARE * Math.max(0, underWayMs)) / MIN);

/** Both ends brought in, on whole steps of five minutes; null when too little is left. */
function narrowed(w: TideWindow, byMs: number): TideWindow | null {
  const fromMs = Math.ceil((w.fromMs + byMs) / STEP_MS) * STEP_MS;
  const toMs = Math.floor((w.toMs - byMs) / STEP_MS) * STEP_MS;
  return toMs - fromMs >= SHORTEST_MS ? { fromMs, toMs } : null;
}

/** Where the segment a-b cuts the line of a gate, as a share of a-b; null when it does not. */
function cut(a: LatLon, b: LatLon, [c, d]: [LatLon, LatLon]): number | null {
  const k = Math.cos(rad(c.lat));
  const x = (p: LatLon) => (p.lon - c.lon) * k;
  const y = (p: LatLon) => p.lat - c.lat;
  const [rx, ry, sx, sy] = [x(b) - x(a), y(b) - y(a), x(d), y(d)];
  const det = rx * sy - ry * sx;
  if (Math.abs(det) < 1e-15) return null;
  const t = (-x(a) * sy + y(a) * sx) / det;
  const u = (-x(a) * ry + y(a) * rx) / det;
  // The end of a leg belongs to the next one: a waypoint on the line counts once
  return t >= 0 && t < 1 && u >= 0 && u <= 1 ? t : null;
}

const wayOf = (g: TideGate, heading: number): 0 | 1 => (Math.cos(rad(heading - g.ways[0].heading)) >= 0 ? 0 : 1);

/** The passes with a rule on a track, without its times. */
export function gatesOn(points: readonly LatLon[]): TideGate[] {
  return TIDE_GATES.filter((g) => points.some((p, i) => i > 0 && cut(points[i - 1], p, g.line) !== null));
}

function judgeGate(gate: TideGate, way: 0 | 1, atMs: number, startMs: number, notBeforeMs: number): GateCrossing {
  const under = atMs - startMs;
  const byMs = timingErrorMin(under) * MIN;
  const within = (w: TideWindow | null) => w !== null && atMs >= w.fromMs && atMs <= w.toMs;
  const around = gateWindows(gate, way, atMs - 14 * HOUR, atMs + 27 * HOUR);
  const aim = around.map((w) => narrowed(w, byMs)).filter((w): w is TideWindow => w !== null);
  const base = { gate, way, atMs };
  const hit = aim.find(within);
  if (hit) return { ...base, state: 'good', window: hit };
  const away = (w: TideWindow) => (atMs < w.fromMs ? w.fromMs - atMs : atMs - w.toMs);
  const window = aim.filter((w) => w.toMs - under >= notBeforeMs).reduce<TideWindow | null>((a, b) => (a && away(a) <= away(b) ? a : b), null);
  const state = around.some(within) ? 'tight' : fair(gate, way, atMs, atMs + 1).some(within) ? 'late' : fair(gate, way === 0 ? 1 : 0, atMs, atMs + 1).some(within) ? 'against' : 'turn';
  return window ? { ...base, state, window } : { ...base, state, window, none: around.some((w) => narrowed(w, 0)) ? 'far' : 'strong' };
}

/** The passes with a rule that a passage goes through, in order; `notBeforeMs`: the boat cannot leave earlier. */
export function gateCrossings(nodes: readonly RouteNode[], opts: { notBeforeMs?: number } = {}): GateCrossing[] {
  const out: GateCrossing[] = [];
  if (nodes.length < 2) return out;
  const on = gatesOn(nodes);
  if (!on.length) return out;
  for (let i = 1; i < nodes.length; i++) {
    const [a, b] = [nodes[i - 1], nodes[i]];
    if (haversine(a, b) < 1e-6) continue;
    for (const g of on) {
      const t = cut(a, b, g.line);
      if (t !== null) out.push(judgeGate(g, wayOf(g, bearing(a, b)), a.tMs + t * (b.tMs - a.tMs), nodes[0].tMs, opts.notBeforeMs ?? -Infinity));
    }
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

/** The hour itself is outside the rule; a tight one only is hard to keep. */
export const gateMissed = (c: GateCrossing): boolean => c.state !== 'good' && c.state !== 'tight';
