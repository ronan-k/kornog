/**
 * The next hours at which a pass can be taken, whatever the weather, and the departure that brings
 * the boat there. The windows count the error of the predicted tide only: the error of the boat's
 * own hour, which can swallow a short window whole, is told beside them instead of hiding them.
 */
import { L } from '../../i18n';
import type { TideGate } from '../../data/tide-gates';
import { dayOnly, hm } from '../route-time';
import { passageLight } from './daylight';
import { judge, type DepartureEval, type DepartureLimits, type JudgedOk } from './departures';
import { gateCrossings, gateWindows, timingErrorMin, turnsAround, type GateCrossing, type TideWindow } from './gates';
import { crossings, type RouteNode } from './passages';

const MIN = 60_000;
const HOUR = 60 * MIN;
const STEP_MS = 5 * MIN;
/** How many are given, and how far they are sought around the hour of passage. */
const COUNT = 3;
const BEFORE_MS = 13 * HOUR;
const AFTER_MS = 60 * HOUR;
const TRIES = 5;

export interface PassHour {
  window: TideWindow;
  /** The departure that passes in it, judged on the limits; null when it cannot be worked out. */
  leave: JudgedOk | null;
}
export interface PassHours {
  gate: TideGate;
  way: 0 | 1;
  hours: PassHour[];
  /** When there is no sure hour: the turns to the right side, first to last source. */
  turns: TideWindow[];
  /** How far the hour of passage itself may be off, minutes. */
  errorMin: number;
}

export interface PassHoursOptions {
  sail?: (departureMs: number) => DepartureEval;
  /** The boat cannot leave earlier. */
  notBeforeMs: number;
  yieldFn?: () => Promise<void>;
  isCancelled?: () => boolean;
}

const nearest = (list: readonly GateCrossing[], c: GateCrossing, atMs: number) =>
  list.filter((x) => x.gate.id === c.gate.id && x.way === c.way).reduce<GateCrossing | null>((a, b) => (a && Math.abs(a.atMs - atMs) <= Math.abs(b.atMs - atMs) ? a : b), null);

/** The windows a boat leaving at `notBeforeMs` at the earliest may still meet, first ones first. */
const ahead = (c: GateCrossing, startMs: number, notBeforeMs: number): TideWindow[] =>
  gateWindows(c.gate, c.way, c.atMs - BEFORE_MS, c.atMs + AFTER_MS)
    .filter((w) => w.toMs - (c.atMs - startMs) >= notBeforeMs)
    .sort((a, b) => a.fromMs - b.fromMs);

/**
 * The departure whose passage falls nearest to the middle of the window: the route sailed again until it
 * does. The first one inside is not enough: at the edge, the plan made from it calls its hour too tight.
 */
function leaveFor(c: GateCrossing, w: TideWindow, startMs: number, limits: DepartureLimits, sail: (t: number) => DepartureEval, notBeforeMs: number): JudgedOk | null | 'missed' {
  const mid = (w.fromMs + w.toMs) / 2;
  const first = Math.ceil(notBeforeMs / STEP_MS) * STEP_MS;
  let best: { off: number; leave: JudgedOk } | null = null;
  let t = Math.max(first, Math.round((startMs + mid - c.atMs) / STEP_MS) * STEP_MS);
  for (let i = 0; i < TRIES; i++) {
    const e = sail(t);
    if (!e.ok) break;
    const at = nearest(e.gates ?? [], c, mid)?.atMs;
    if (at === undefined) break;
    const off = Math.abs(at - mid);
    if (at >= w.fromMs && at <= w.toMs && (!best || off < best.off)) best = { off, leave: judge(e, limits) };
    // Leaving at once, the pass is reached after the window has closed
    if (t === first && at > w.toMs) return best?.leave ?? 'missed';
    const next = Math.max(first, Math.round((t + mid - at) / STEP_MS) * STEP_MS);
    if (next === t) break;
    t = next;
  }
  return best?.leave ?? null;
}

const errorOf = (c: GateCrossing, startMs: number) => Math.ceil(timingErrorMin(c.atMs - startMs) / 5) * 5;

export async function passHours(gates: readonly GateCrossing[], startMs: number, limits: DepartureLimits, o: PassHoursOptions): Promise<PassHours[]> {
  const out: PassHours[] = [];
  for (const c of gates) {
    const hours: PassHour[] = [];
    for (const window of ahead(c, startMs, o.notBeforeMs)) {
      if (hours.length === COUNT) break;
      await (o.yieldFn ?? (() => new Promise<void>((r) => setTimeout(r, 0))))();
      if (o.isCancelled?.()) return [];
      const leave = o.sail ? leaveFor(c, window, startMs, limits, o.sail, o.notBeforeMs) : null;
      if (leave !== 'missed') hours.push({ window, leave });
    }
    const turns = hours.length ? [] : turnsAround(c.gate, c.way, Math.max(o.notBeforeMs, c.atMs - BEFORE_MS), c.atMs + 26 * HOUR);
    out.push({ gate: c.gate, way: c.way, hours, turns, errorMin: errorOf(c, startMs) });
  }
  return out;
}

/** « jeu. 24, de 23:18 à 23:28 » */
export const windowWords = (w: TideWindow): string => L(`${dayOnly.format(w.fromMs)}, de ${hm.format(w.fromMs)} à ${hm.format(w.toMs)}`, `${dayOnly.format(w.fromMs)}, ${hm.format(w.fromMs)} to ${hm.format(w.toMs)}`);

export const NO_SURE_HOUR = L('Aucune heure sûre à ces marées : courant trop fort.', 'No sure time at these tides: stream too strong.');

/** When no hour is sure, when the stream turns to the right side; empty when even that is not known. */
export function turnsText(turns: readonly TideWindow[]): string {
  if (!turns.length) return '';
  const list = turns.map((t) => {
    const [a, b] = [hm.format(t.fromMs), hm.format(t.toMs)];
    return a === b ? L(`${dayOnly.format(t.fromMs)} vers ${a}`, `${dayOnly.format(t.fromMs)} around ${a}`) : L(`${dayOnly.format(t.fromMs)} entre ${a} et ${b}`, `${dayOnly.format(t.fromMs)} between ${a} and ${b}`);
  });
  return L(`Le courant tourne dans votre sens : ${list.join(' ; ')}, selon les sources.`, `The stream turns your way: ${list.join('; ')}, depending on the source.`);
}

export const errorText = (min: number): string => L(`Votre heure de passage n’est connue qu’à ${min} min près : refaites le calcul en approchant.`, `Your own time of passage is only known to within ${min} min: calculate again as you get closer.`);

/** The next hours in one sentence, for a sheet or a line on its own. */
export function passHoursText(c: GateCrossing, startMs: number, notBeforeMs = startMs): string {
  const list = ahead(c, startMs, notBeforeMs).slice(0, COUNT);
  if (!list.length) return [NO_SURE_HOUR, turnsText(turnsAround(c.gate, c.way, c.atMs - BEFORE_MS, c.atMs + BEFORE_MS))].filter(Boolean).join(' ');
  return `${L('Bonnes heures de marée : ', 'Right times of tide: ')}${list.map(windowWords).join(L(' ; ', '; '))}. ${errorText(errorOf(c, startMs))}`;
}

/** At a constant speed, the same passage shifted: no weather is judged. */
export function steadySail(nodes: readonly RouteNode[]): (departureMs: number) => DepartureEval {
  const start = nodes[0].tMs;
  return (departureMs) => {
    const moved = nodes.map((n) => ({ ...n, tMs: n.tMs + departureMs - start }));
    const etaMs = moved[moved.length - 1].tMs;
    return { ok: true, departureMs, etaMs, durationH: (etaMs - departureMs) / HOUR, maxWindKn: 0, maxGustKn: 0, gustGaps: 0, maxWaveM: 0, waveGaps: 0, light: passageLight(moved), passages: crossings(moved, () => null), gates: gateCrossings(moved), beatingShare: 0, motorH: 0 };
  };
}
