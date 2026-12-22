/**
 * Isochrone weather routing. From the departure, every point of the current front is expanded for
 * one time step on a fan of headings (±90° of the direction to the destination, plus the polar's
 * best-VMG headings and the direct heading); the new points are pruned to the one closest to the
 * destination in each angular sector around the start; the search stops as soon as one point can
 * reach the destination within a step. Pure and synchronous: the UI runs it in a Web Worker.
 *
 * The surface current, when given, is added to the boat's motion through the water at every
 * sub-step (positions are over the ground). Not modelled: coasts (no land test), waves, the wind
 * felt over moving water; a tack or gybe costs the time set in the pro settings (a minute and half
 * a minute by default).
 */
import { trueWindAngle } from '../../panels/sailing';
import { bearing, destination, haversine, KM_PER_NM, type LatLon } from '../geo';
import { adjustPolar, bestVmg, DEFAULT_SAIL, directSpeed, sailSpeed, type Polar, type SailSettings } from '../polars';
import { driftDestination, groundAlongKn, type CurrentAt, type CurrentFn } from './current';
import type { WindFn } from './wind';

const HOUR = 3_600_000;
const MIN_SPEED_KN = 0.05;
const SECTOR_DEG = 2;

export interface IsochroneInput {
  start: LatLon;
  end: LatLon;
  departureMs: number;
  polar: Polar;
  efficiency: number;
  wind: WindFn;
  /** Surface current; absent or null at a place = slack water. */
  current?: CurrentFn;
  /** Pro settings (rendements, ris, moteur, virements); `efficiency` stays the global factor. */
  settings?: Partial<SailSettings>;
  /** Isochrone interval, ms (default 1 h). */
  stepMs?: number;
  /** Heading resolution, degrees (default 6; 5 to 10 is sensible). */
  headingStepDeg?: number;
  /** Give up this long after departure (default 5 days). */
  maxMs?: number;
  onProgress?: (p: IsochroneProgress) => void;
  isCancelled?: () => boolean;
}

export interface IsochroneProgress {
  step: number;
  /** Time reached, ms since epoch. */
  tMs: number;
  frontSize: number;
  /** Distance from the best point of the front to the destination, km. */
  remainingKm: number;
  totalKm: number;
}

export interface RoutePoint extends LatLon {
  tMs: number;
  /** Heading, true wind angle, true wind speed and boat speed on the segment that ends here (absent at the start). */
  heading?: number;
  twa?: number;
  twsKn?: number;
  boatKn?: number;
  /** Tack the segment is sailed on (the wind comes from that side). */
  side?: 'babord' | 'tribord';
  /** Set when the boat tacks or gybes on arriving here. */
  maneuver?: 'tack' | 'gybe';
  /** True when the engine drives the segment. */
  motor?: boolean;
  /** Speed over the ground on the segment, knots (with the current). */
  sogKn?: number;
  /** Current met at the start of the segment: speed, knots, and where it flows to, degrees. */
  currentKn?: number;
  currentTo?: number;
}

export interface IsochroneError {
  kind: 'no-wind' | 'no-progress' | 'horizon' | 'cancelled';
  message: string;
}

export type IsochroneResult =
  | { ok: true; etaMs: number; path: RoutePoint[]; isochrones: LatLon[][]; distKm: number; tacks: number; gybes: number; lostS: number; /** Strongest current met on the route, knots (0 without current). */ maxCurrentKn: number }
  | { ok: false; error: IsochroneError; isochrones: LatLon[][] };

interface Node extends LatLon {
  tMs: number;
  parent: Node | null;
  heading: number;
  twa: number;
  twsKn: number;
  boatKn: number;
  /** Which side the wind comes from on the segment that ends here: +1 starboard tack, -1 port tack. */
  side: 1 | -1;
  motor?: boolean;
  sogKn?: number;
  cur?: CurrentAt | null;
}

const norm180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const norm360 = (d: number) => ((d % 360) + 360) % 360;
const clock = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function isochroneRoute(input: IsochroneInput): IsochroneResult {
  const { start, end, departureMs, efficiency, wind } = input;
  const current: CurrentFn = input.current ?? (() => null);
  const sail: SailSettings = { ...DEFAULT_SAIL, ...input.settings, efficiency };
  const polar = adjustPolar(input.polar, sail.minTwa);
  const dtMs = input.stepMs ?? HOUR;
  const dtH = dtMs / HOUR;
  // Wind is read again every half hour or so along the step, not once at its start
  const subSteps = Math.min(4, Math.max(1, Math.ceil(dtMs / (30 * 60_000))));
  const subMs = dtMs / subSteps;
  const headingStep = Math.min(10, Math.max(2, input.headingStepDeg ?? 6));
  const maxSteps = Math.ceil((input.maxMs ?? 5 * 24 * HOUR) / dtMs);
  const totalKm = haversine(start, end);
  const rhumb = bearing(start, end);
  const isochrones: LatLon[][] = [];
  const root: Node = { ...start, tMs: departureMs, parent: null, heading: rhumb, twa: 0, twsKn: 0, boatKn: 0, side: 1 };
  let front: Node[] = [root];

  const fail = (kind: IsochroneError['kind'], message: string): IsochroneResult => ({ ok: false, error: { kind, message }, isochrones });

  for (let step = 1; step <= maxSteps; step++) {
    if (input.isCancelled?.()) return fail('cancelled', 'Calcul annulé.');
    const best = new Map<number, Node & { remaining: number }>();
    let arrival: Node | null = null;
    let gap = false;
    for (const node of front) {
      const w = wind(node, node.tMs);
      if (!w) {
        gap = true;
        continue;
      }
      const c0 = current(node, node.tMs);
      const toEnd = bearing(node, end);
      const remainKm = haversine(node, end);
      const headings = headingFan(toEnd, w.twd, polar, w.twsKn, headingStep);
      for (const hd of headings) {
        if (hd === toEnd) {
          // The destination may be reachable within this step, tacking or gybing if need be (exact arrival time)
          const reach = approach(node, end, w.twd, w.twsKn, polar, sail, remainKm, dtMs, c0);
          if (reach && (!arrival || reach.last.tMs < arrival.tMs)) arrival = reach.last;
        }
        const twa = trueWindAngle(hd, w.twd);
        const firstSpeed = directSpeed(polar, twa, w.twsKn, sail);
        const first = firstSpeed.kn;
        if (first < MIN_SPEED_KN) continue;
        if (hd === toEnd && groundAlongKn(first, hd, c0) * KM_PER_NM * dtH >= remainKm) continue;
        // Sail the step in short sub-steps, reading the wind again where the boat has got to
        let p: LatLon = node;
        let sumKn = 0;
        let ok = true;
        const side: 1 | -1 = norm180(w.twd - hd) >= 0 ? 1 : -1;
        // Changing tack costs a minute: without it the search zig-zags for nothing
        const lost = node.parent && side !== node.side ? (twa < 90 ? sail.tackLossS : sail.gybeLossS) * 1000 : 0;
        for (let k = 0; k < subSteps; k++) {
          const wk = k === 0 ? w : wind(p, node.tMs + k * subMs);
          if (!wk) {
            ok = false;
            break;
          }
          const kn = directSpeed(polar, trueWindAngle(hd, wk.twd), wk.twsKn, sail).kn;
          sumKn += kn;
          const tk = node.tMs + k * subMs;
          const ck = k === 0 ? c0 : current(p, tk);
          p = destination(p, hd, (kn * KM_PER_NM * (k === 0 ? subMs - lost : subMs)) / HOUR);
          // The water carries the boat for the whole sub-step, manoeuvre included
          p = driftDestination(p, ck, subMs);
        }
        if (!ok) {
          gap = true;
          continue;
        }
        const boatKn = sumKn / subSteps;
        const sector = Math.round(norm180(bearing(start, p) - rhumb) / SECTOR_DEG);
        const remaining = haversine(p, end);
        const held = best.get(sector);
        if (!held || remaining < held.remaining) best.set(sector, { ...p, tMs: node.tMs + dtMs, parent: node, heading: hd, twa, twsKn: w.twsKn, boatKn, side, motor: firstSpeed.motor, sogKn: haversine(node, p) / KM_PER_NM / dtH, cur: c0, remaining });
      }
    }
    if (arrival) return finish(arrival, isochrones, start, sail);
    if (best.size === 0) {
      const when = clock.format(front[0].tMs);
      return gap
        ? fail('no-wind', `Pas de données de vent le ${when} : calcul arrêté, aucune vitesse n’est supposée.`)
        : fail('no-progress', 'Aucune route possible : le vent est trop faible ou le but est hors de portée.');
    }
    front = [...best.values()];
    isochrones.push(front.map((n) => ({ lat: n.lat, lon: n.lon })));
    input.onProgress?.({ step, tMs: front[0].tMs, frontSize: front.length, remainingKm: Math.min(...front.map((n) => (n as Node & { remaining: number }).remaining)), totalKm });
  }
  return fail('horizon', `Le but n’est pas atteint en ${Math.round((input.maxMs ?? 5 * 24 * HOUR) / (24 * HOUR))} jours : calcul arrêté.`);
}

/** Headings to try from a node: the fan around the direct heading, the polar's best angles, the direct heading. */
function headingFan(toEnd: number, windFrom: number, polar: Polar, twsKn: number, stepDeg: number): number[] {
  const out: number[] = [];
  for (let k = -Math.floor(90 / stepDeg); k <= Math.floor(90 / stepDeg); k++) out.push(norm360(toEnd + k * stepDeg));
  const { upwind, downwind } = bestVmg(polar, twsKn);
  for (const a of [upwind.twa, downwind.twa]) {
    for (const sign of [-1, 1]) {
      const hd = norm360(windFrom + sign * a);
      if (Math.abs(norm180(hd - toEnd)) <= 90) out.push(hd);
    }
  }
  // The exact direct heading must be a member (and compare equal): it is `toEnd` itself, k = 0
  out[Math.floor(90 / stepDeg)] = toEnd;
  return out;
}

const sinDeg = (d: number) => Math.sin((d * Math.PI) / 180);

/**
 * Arrival at `end` within one step. Head to wind or dead downwind the leg is sailed as two
 * boards on the best-VMG headings (see legSpeed); that intermediate point is returned so the drawn
 * route shows the tack.
 */
function approach(node: Node, end: LatLon, twd: number, twsKn: number, polar: Polar, sail: SailSettings, remainKm: number, dtMs: number, cur: CurrentAt | null): { last: Node } | null {
  const toEnd = bearing(node, end);
  const twa = trueWindAngle(toEnd, twd);
  const ls = sailSpeed(polar, twa, twsKn, sail);
  if (ls.alongKn < MIN_SPEED_KN) return null;
  // Over the ground: the current helps or hinders along the line, its cross set is steered out
  const sog = groundAlongKn(ls.alongKn, toEnd, cur);
  if (sog < MIN_SPEED_KN) return null;
  let durMs = (remainKm / (sog * KM_PER_NM)) * HOUR;
  // With a current, sail through the water towards where the end will have drifted from: the
  // water-frame aim point, found by a few fixed-point passes (heading, speed and duration agree)
  let aimHd = toEnd;
  let water = ls;
  if (cur && cur.kn > 0) {
    const back: CurrentAt = { kn: cur.kn, to: norm360(cur.to + 180) };
    for (let k = 0; k < 4 && durMs <= 2 * dtMs; k++) {
      const aim = driftDestination(end, back, durMs);
      aimHd = bearing(node, aim);
      water = sailSpeed(polar, trueWindAngle(aimHd, twd), twsKn, sail);
      if (water.alongKn < MIN_SPEED_KN) return null;
      durMs = (haversine(node, aim) / (water.alongKn * KM_PER_NM)) * HOUR;
    }
  }
  if (durMs > dtMs) return null;
  const sogKn = remainKm / KM_PER_NM / (durMs / HOUR);
  const side = (hd: number): 1 | -1 => (norm180(twd - hd) >= 0 ? 1 : -1);
  if (water.mode === 'direct') return { last: { ...end, tMs: node.tMs + durMs, parent: node, heading: aimHd, twa: trueWindAngle(aimHd, twd), twsKn, boatKn: water.boatKn, side: side(aimHd), motor: water.motor, sogKn, cur } };
  const { upwind, downwind } = bestVmg(polar, twsKn);
  const angle = water.mode === 'tack' ? upwind.twa : downwind.twa;
  const heads = [norm360(twd + angle), norm360(twd - angle)];
  const gap = (hd: number) => Math.abs(norm180(hd - aimHd));
  const [near, far] = gap(heads[0]) <= gap(heads[1]) ? heads : [heads[1], heads[0]];
  const a1 = gap(near);
  const a2 = gap(far);
  const share = sinDeg(a2) / (sinDeg(a1) + sinDeg(a2) || 1);
  const viaKm = water.boatKn * KM_PER_NM * (durMs / HOUR) * share;
  const via: Node = { ...driftDestination(destination(node, near, viaKm), cur, durMs * share), tMs: node.tMs + durMs * share, parent: node, heading: near, twa: angle, twsKn, boatKn: water.boatKn, side: side(near), sogKn, cur };
  return { last: { ...end, tMs: node.tMs + durMs, parent: via, heading: far, twa: angle, twsKn, boatKn: water.boatKn, side: side(far), sogKn, cur } };
}

function finish(last: Node, isochrones: LatLon[][], start: LatLon, sail: SailSettings): IsochroneResult {
  const chain: Node[] = [];
  for (let n: Node | null = last; n; n = n.parent) chain.push(n);
  chain.reverse();
  let distKm = 0;
  let tacks = 0;
  let gybes = 0;
  const maneuver: ('tack' | 'gybe' | undefined)[] = chain.map(() => undefined);
  for (let i = 1; i < chain.length; i++) {
    distKm += haversine(chain[i - 1], chain[i]);
    if (i >= 2 && chain[i].side !== chain[i - 1].side) {
      if ((chain[i].twa + chain[i - 1].twa) / 2 < 90) {
        tacks++;
        maneuver[i] = 'tack';
      } else {
        gybes++;
        maneuver[i] = 'gybe';
      }
    }
  }
  const path: RoutePoint[] = chain.map((n, i) =>
    i === 0
      ? { lat: start.lat, lon: start.lon, tMs: n.tMs }
      : {
          lat: n.lat,
          lon: n.lon,
          tMs: n.tMs,
          heading: n.heading,
          twa: n.twa,
          twsKn: n.twsKn,
          boatKn: n.boatKn,
          side: n.side === 1 ? 'tribord' : 'babord',
          maneuver: maneuver[i],
          motor: n.motor === true,
          ...(n.sogKn !== undefined ? { sogKn: n.sogKn } : {}),
          ...(n.cur ? { currentKn: n.cur.kn, currentTo: n.cur.to } : {})
        }
  );
  const maxCurrentKn = chain.reduce((m, n) => Math.max(m, n.cur?.kn ?? 0), 0);
  return { ok: true, etaMs: last.tMs, path, isochrones, distKm, tacks, gybes, lostS: tacks * sail.tackLossS + gybes * sail.gybeLossS, maxCurrentKn };
}
