/**
 * The one arrival hour shown under way. The plan knows the turns, the wind and the angles to come: its
 * hour is kept, shifted by the delay or the advance measured where the boat is. The speed of the
 * moment, on the heading of the moment, says nothing of the legs after. Without a plan that holds, the
 * progress really made towards the arrival is used, and it is said; with too little of it, no hour.
 */
import { L, LOCALE } from '../i18n';
import type { LatLon } from './geo';
import { ageText } from './mob';
import { clockText } from './nav-events';
import { crossTrack, etaMs, legDistanceNm, ON_ROUTE_NM, remainingRouteNm, distanceNm } from './nav-math';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Closer than this to the plan is on time. */
const ON_TIME_MS = 5 * MIN;
/** Farther than this from the plan, in time, its wind is not that of now. */
const FAR_MS = 3 * HOUR;
/** The progress is that of the last half hour, once there are ten minutes of it. */
const WINDOW_MS = 30 * MIN;
const ENOUGH_MS = 10 * MIN;
const EVERY_MS = 15_000;

/** The distance left along the route, over the last half hour. */
export class Progress {
  private samples: { t: number; left: number }[] = [];

  add(t: number, leftNm: number): void {
    const last = this.samples[this.samples.length - 1];
    if (last && t - last.t < EVERY_MS) return;
    this.samples.push({ t, left: leftNm });
    // One sample older than the window stays: it is where the window begins
    while (this.samples.length > 2 && t - this.samples[1].t >= WINDOW_MS) this.samples.shift();
  }

  /** The distance left no longer means the same: another waypoint chosen by hand. */
  reset(): void {
    this.samples = [];
  }

  /** Knots made good towards the arrival; null while too little is known. */
  made(): { kn: number; overMs: number } | null {
    const [a] = this.samples;
    const b = this.samples[this.samples.length - 1];
    if (!a || b.t - a.t < ENOUGH_MS) return null;
    return { kn: ((a.left - b.left) * HOUR) / (b.t - a.t), overMs: b.t - a.t };
  }
}

/** Why the plan is not used. */
type NoPlan = { why: 'none' } | { why: 'far' } | { why: 'late'; limitMs: number };

export type Arrival =
  | { basis: 'plan'; endMs: number; pointMs: number; planMs: number; delayMs: number }
  | ({ basis: 'progress'; endMs: number; pointMs: number; kn: number; overMs: number } & NoPlan)
  | ({ basis: null; endMs: null; pointMs: null; stuck: boolean } & NoPlan);

export interface ArrivalInput {
  points: LatLon[];
  /** When the plan has the boat at each point. */
  etasMs: number[] | null;
  /** Index of the point sailed to, and of the waypoint of the user behind the turns. */
  next: number;
  waypoint: number;
  boat: LatLon;
  now: number;
  progress: Progress;
}

function fromPlan(i: ArrivalInput): Extract<Arrival, { basis: 'plan' }> | NoPlan {
  const { points, etasMs, next, boat, now } = i;
  if (!etasMs || etasMs.length !== points.length) return { why: 'none' };
  const ct = crossTrack(boat, points[next - 1], points[next]);
  if (legDistanceNm(boat, points[next - 1], points[next]) > Math.max(ON_ROUTE_NM, ct.legNm / 10)) return { why: 'far' };
  const share = ct.legNm > 0 ? Math.min(1, Math.max(0, ct.alongNm / ct.legNm)) : 1;
  const delayMs = now - (etasMs[next - 1] + share * (etasMs[next] - etasMs[next - 1]));
  const planMs = etasMs[etasMs.length - 1];
  const limitMs = Math.max(FAR_MS, (planMs - etasMs[0]) / 4);
  if (Math.abs(delayMs) > limitMs) return { why: 'late', limitMs };
  return { basis: 'plan', endMs: planMs + delayMs, pointMs: etasMs[i.waypoint] + delayMs, planMs, delayMs };
}

export function arrival(i: ArrivalInput): Arrival {
  const plan = fromPlan(i);
  if ('basis' in plan) return plan;
  const made = i.progress.made();
  const toNext = distanceNm(i.boat, i.points[i.next]);
  const endMs = made && etaMs(i.now, remainingRouteNm(i.points, i.next, toNext), made.kn);
  const pointMs = made && etaMs(i.now, remainingRouteNm(i.points.slice(0, i.waypoint + 1), i.next, toNext), made.kn);
  if (!made || endMs === null || pointMs === null) return { basis: null, endMs: null, pointMs: null, stuck: made !== null, ...plan };
  return { basis: 'progress', endMs, pointMs, ...made, ...plan };
}

const kn1 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Where the hour comes from, in a sentence. */
export function arrivalWords(a: Arrival, now: number, tz: string): string {
  if (a.basis === 'plan') {
    const plan = clockText(a.planMs, now, tz);
    const gap = ageText(Math.abs(a.delayMs));
    if (Math.abs(a.delayMs) < ON_TIME_MS) return L(`D’après le plan (${plan}), à l’heure.`, `From the plan (${plan}), on time.`);
    return a.delayMs > 0 ? L(`D’après le plan (${plan}), avec ${gap} de retard.`, `From the plan (${plan}), ${gap} late.`) : L(`D’après le plan (${plan}), avec ${gap} d’avance.`, `From the plan (${plan}), ${gap} early.`);
  }
  const hours = a.why === 'late' ? Math.round(a.limitMs / HOUR) : 0;
  const why = a.why === 'none' ? L('Sans plan', 'No plan') : a.why === 'far' ? L('Loin de la route du plan', 'Far from the route of the plan') : L(`Plus de ${hours} h d’écart avec le plan`, `More than ${hours} h away from the plan`);
  if (a.basis === 'progress') return L(`${why} : d’après votre progression, ${kn1.format(a.kn)} nd vers l’arrivée depuis ${ageText(a.overMs)}.`, `${why}: from your progress, ${kn1.format(a.kn)} kn towards the arrival over ${ageText(a.overMs)}.`);
  return a.stuck ? L(`${why} : vous n’approchez pas de l’arrivée.`, `${why}: you are not getting closer to the arrival.`) : L(`${why} : heure connue après 10 min de route.`, `${why}: time known after 10 min under way.`);
}

/** The same beside another sentence: « d’après le plan (21:15), à l’heure ». */
export const arrivalSource = (a: Arrival, now: number, tz: string): string => lower(arrivalWords(a, now, tz)).replace(/\.$/, '');
