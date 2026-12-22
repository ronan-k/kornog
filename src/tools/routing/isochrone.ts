/**
 * Isochrone weather routing. From the departure, every point of the current front is expanded for
 * one time step on a fan of headings (±90° of the direction to the destination, plus the polar's
 * best-VMG headings and the direct heading); the new points are pruned to the one closest to the
 * destination in each angular sector around the start; the search stops as soon as one point can
 * reach the destination within a step. Pure and synchronous: the UI runs it in a Web Worker.
 *
 * With a land mask, every sub-step, tack point and arrival must stay on passable water. Distances to
 * the destination are then measured by water, so a boat behind a headland is judged on the way round
 * and not on the straight line; the fan opens to 360°; and a boat too cramped for a whole step also
 * follows the shortest way by water, bend after bend. Near the coast the step is halved, down to a
 * quarter. The mask is the basemap's coastline only: no depths, rocks, buoys, traffic lanes, tides.
 *
 * The surface current, when given, is added to the boat's motion through the water at every
 * sub-step (positions are over the ground). Not modelled: the coast when no mask is given, waves,
 * the wind felt over moving water; a tack or gybe costs the time set in the pro settings (a minute
 * and half a minute by default).
 */
import { L, LOCALE } from '../../i18n';
import { trueWindAngle } from '../../panels/sailing';
import { bearing, destination, haversine, KM_PER_NM, type LatLon } from '../geo';
import { adjustPolar, bestVmg, DEFAULT_SAIL, directSpeed, sailSpeed, type Polar, type SailSettings } from '../polars';
import { driftDestination, groundAlongKn, type CurrentAt, type CurrentFn } from './current';
import { between, cellCentre, cellIndex, cellKm, distanceField, downhillOnce, fieldAt, nextInSight, segmentClear, STRAIGHT_KM, type LandGrid } from './land-grid';
import type { WindFn } from './wind';

const HOUR = 3_600_000;
const HALF_HOUR = HOUR / 2;
const MIN_SPEED_KN = 0.05;
const SECTOR_DEG = 2;
/** Near the coast the step is halved at most this many times. */
const MAX_HALVINGS = 2;
/** With a mask, a point behind the best one by more than this share of the whole way is dropped. */
const STRAGGLER = 0.3;
/** With a mask, points within this share of the whole way from the best one decide the length of the step. */
const LEADERS = 0.05;

/** Where the boat may go: the mask and, for each of its cells, 1 when passable. Plain data. */
export interface LandInput {
  grid: LandGrid;
  passable: Uint8Array;
}

export interface IsochroneInput {
  start: LatLon;
  end: LatLon;
  departureMs: number;
  polar: Polar;
  efficiency: number;
  wind: WindFn;
  /** Surface current; absent or null at a place = slack water. */
  current?: CurrentFn;
  /** Land to avoid; absent = the coast is not checked. Start and end must lie on passable cells. */
  land?: LandInput;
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
  /** Distance from the best point of the front to the destination (by water with a mask), km. */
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
  /** Set when the segment is made good by tacking or gybing along it, in a passage (the boards are not laid out). */
  mode?: 'tack' | 'gybe';
  /** Speed over the ground on the segment, knots (with the current). */
  sogKn?: number;
  /** Current met at the start of the segment: speed, knots, and where it flows to, degrees. */
  currentKn?: number;
  currentTo?: number;
}

export interface IsochroneError {
  kind: 'no-wind' | 'no-way' | 'no-progress' | 'horizon' | 'cancelled';
  message: string;
  /** Where the search stopped, when the message names it. */
  atMs?: number;
  /** The longest passage searched, days. */
  days?: number;
}

/** Why the search stopped, in words. The page asks for them: a worker does not know the language set there. */
export function isochroneErrorText({ kind, atMs = 0, days = 0 }: Omit<IsochroneError, 'message'>): string {
  switch (kind) {
    case 'no-way':
      return L('Aucun passage par l’eau entre le départ et l’arrivée sur le trait de côte de la carte.', 'No way by water between the start and the destination on the map’s coastline.');
    case 'cancelled':
      return L('Calcul annulé.', 'Calculation cancelled.');
    case 'no-wind':
      return L(`Pas de données de vent le ${clock.format(atMs)} : calcul arrêté, aucune vitesse n’est supposée.`, `No wind data on ${clock.format(atMs)}: calculation stopped, no speed is assumed.`);
    case 'no-progress':
      return L('Aucune route possible : le vent est trop faible ou le but est hors de portée.', 'No route possible: the wind is too light or the destination is out of reach.');
    case 'horizon':
      return L(`Le but n’est pas atteint en ${days} jours : calcul arrêté.`, `The destination is not reached within ${days} days: calculation stopped.`);
  }
}

export type IsochroneResult =
  | { ok: true; etaMs: number; path: RoutePoint[]; isochrones: LatLon[][]; /** The isochrones as lines to draw, cut where they would run over land. */ isochroneLines: LatLon[][]; distKm: number; tacks: number; gybes: number; lostS: number; /** Strongest current met on the route, knots (0 without current). */ maxCurrentKn: number }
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
  mode?: 'tack' | 'gybe';
  sogKn?: number;
  cur?: CurrentAt | null;
}

type Ranked = Node & { remaining: number };
type Clear = (a: LatLon, b: LatLon) => boolean;

/** What a move needs to know. */
interface Env {
  end: LatLon;
  wind: WindFn;
  current: CurrentFn;
  polar: Polar;
  sail: SailSettings;
  clear: Clear;
  /** Nothing but water in a straight line to the destination. */
  seesEnd: (p: LatLon) => boolean;
  /** The farthest place in sight on the shortest way by water. */
  next: (p: LatLon) => LatLon | null;
  /** The very next place on that way: the middle of the present cell, or of the following one. */
  hop: (p: LatLon) => LatLon | null;
  /** The place reached after a share (0 to 1) of a clear leg, itself reached clear of land. */
  partway: (a: LatLon, b: LatLon, share: number) => LatLon | null;
}

interface Expansion {
  best: Map<number, Ranked>;
  arrival: Node | null;
  /** Wind data missed somewhere. */
  gap: boolean;
  /** The leading points meet land within the step. */
  cramped: boolean;
}

const norm180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const norm360 = (d: number) => ((d % 360) + 360) % 360;
const sideOf = (twd: number, heading: number): 1 | -1 => (norm180(twd - heading) >= 0 ? 1 : -1);
const clock = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function isochroneRoute(input: IsochroneInput): IsochroneResult {
  const { start, end, departureMs, efficiency, wind, land } = input;
  const current: CurrentFn = input.current ?? (() => null);
  const sail: SailSettings = { ...DEFAULT_SAIL, ...input.settings, efficiency };
  const polar = adjustPolar(input.polar, sail.minTwa);
  const stepMs = input.stepMs ?? HOUR;
  const headingStep = Math.min(10, Math.max(2, input.headingStepDeg ?? 6));
  const maxMs = input.maxMs ?? 5 * 24 * HOUR;
  const rhumb = bearing(start, end);
  const isochrones: LatLon[][] = [];
  const isochroneLines: LatLon[][] = [];
  const fail = (kind: IsochroneError['kind'], detail: { atMs?: number; days?: number } = {}): IsochroneResult => ({ ok: false, error: { kind, message: isochroneErrorText({ kind, ...detail }), ...detail }, isochrones });

  const field = land ? distanceField(land.grid, land.passable, end) : null;
  const down = land && field ? downhillOnce(land.grid, land.passable, field) : null;
  const clear: Clear = (a, b) => !land || segmentClear(land.grid, land.passable, a, b);
  const toGo = (p: LatLon) => (land && field ? (fieldAt(land.grid, field, p) ?? Infinity) : haversine(p, end));
  const totalKm = toGo(start);
  if (!Number.isFinite(totalKm)) return fail('no-way');

  // On the very line that was checked: the least deviation would graze the banks of a narrow passage
  const partway = (a: LatLon, b: LatLon, share: number): LatLon | null => {
    const km = haversine(a, b);
    const course = bearing(a, b);
    for (const part of [share, share * 0.95, share * 0.8]) {
      const p = land && km <= STRAIGHT_KM ? between(land.grid, a, b, part) : destination(a, course, km * part);
      if (clear(a, p)) return p;
    }
    return null;
  };
  const hop = (p: LatLon): LatLon | null => {
    if (!land || !down) return null;
    const c = cellIndex(land.grid, p);
    const middle = cellCentre(land.grid, c);
    if (haversine(p, middle) > cellKm(land.grid, p.lat) / 100) return middle;
    const n = down(c);
    return n < 0 ? null : cellCentre(land.grid, n);
  };
  // A step tried again shorter asks the same of the same points
  const seen = new WeakMap<LatLon, { end: boolean; next?: LatLon | null }>();
  const sight = (p: LatLon) => {
    let s = seen.get(p);
    if (!s) seen.set(p, (s = { end: clear(p, end) }));
    return s;
  };
  const next = (p: LatLon): LatLon | null => {
    if (!land || !field || !down) return end;
    const s = sight(p);
    if (s.next === undefined) s.next = nextInSight(land.grid, land.passable, field, p, down);
    return s.next;
  };
  const env: Env = { end, wind, current, polar, sail, clear, seesEnd: (p) => sight(p).end, next, hop, partway };
  let front: Ranked[] = [{ ...start, tMs: departureMs, parent: null, heading: rhumb, twa: 0, twsKn: 0, boatKn: 0, side: 1, remaining: totalKm }];

  /** Every point the front can reach in `dtMs`, the best one per sector. */
  const expand = (dtMs: number): Expansion => {
    const dtH = dtMs / HOUR;
    // Wind is read again every half hour or so along the step, not once at its start
    const subSteps = Math.min(4, Math.max(1, Math.ceil(dtMs / HALF_HOUR)));
    const subMs = dtMs / subSteps;
    const out: Expansion = { best: new Map(), arrival: null, gap: false, cramped: false };
    const lead = Math.min(...front.map((n) => n.remaining));
    const arrive = (n: Node | null) => {
      if (n && (!out.arrival || n.tMs < out.arrival.tMs)) out.arrival = n;
    };
    const keep = (n: Node) => {
      const remaining = toGo(n);
      if (!Number.isFinite(remaining)) return;
      const sector = Math.round(norm180(bearing(start, n) - rhumb) / SECTOR_DEG);
      // In a passage every point lies on the same bearing: keep both tacks alive
      const key = land ? 2 * sector + (n.side > 0 ? 1 : 0) : sector;
      const held = out.best.get(key);
      if (!held || remaining < held.remaining) out.best.set(key, { ...n, remaining });
    };
    for (const node of front) {
      const w = wind(node, node.tMs);
      if (!w) {
        out.gap = true;
        continue;
      }
      const c0 = current(node, node.tMs);
      const inSight = env.seesEnd(node);
      const aim = inSight ? end : env.next(node);
      if (!aim) continue;
      const course = bearing(node, aim);
      const remainKm = haversine(node, end);
      // The destination may be reachable within this step, tacking or gybing if need be (exact arrival time)
      if (inSight) arrive(approach(env, node, w.twd, w.twsKn, remainKm, dtMs, c0));
      let blocked = false;
      for (const hd of headingFan(course, w.twd, polar, w.twsKn, headingStep, land ? 180 : 90)) {
        const twa = trueWindAngle(hd, w.twd);
        const firstSpeed = directSpeed(polar, twa, w.twsKn, sail);
        const first = firstSpeed.kn;
        if (first < MIN_SPEED_KN) continue;
        if (inSight && hd === course && groundAlongKn(first, hd, c0) * KM_PER_NM * dtH >= remainKm) continue;
        // Sail the step in short sub-steps, reading the wind again where the boat has got to
        let p: LatLon = node;
        let sumKn = 0;
        let ok = true;
        const side = sideOf(w.twd, hd);
        // Changing tack costs a minute: without it the search zig-zags for nothing
        const lost = node.parent && side !== node.side ? (twa < 90 ? sail.tackLossS : sail.gybeLossS) * 1000 : 0;
        for (let k = 0; k < subSteps && ok; k++) {
          const tk = node.tMs + k * subMs;
          const wk = k === 0 ? w : wind(p, tk);
          if (!wk) {
            ok = false;
            out.gap = true;
            break;
          }
          const kn = directSpeed(polar, trueWindAngle(hd, wk.twd), wk.twsKn, sail).kn;
          sumKn += kn;
          const ck = k === 0 ? c0 : current(p, tk);
          const from = p;
          p = destination(p, hd, (kn * KM_PER_NM * Math.max(0, k === 0 ? subMs - lost : subMs)) / HOUR);
          // The water carries the boat for the whole sub-step, manoeuvre included
          p = driftDestination(p, ck, subMs);
          ok = clear(from, p);
        }
        // The segment is drawn straight from the node: that line must be clear too
        if (ok && land && subSteps > 1) ok = clear(node, p);
        if (!ok) {
          // Up to 90° off the course: head to wind, the useful headings are the two close-hauled ones
          if (Math.abs(norm180(hd - course)) <= 90) blocked = true;
          continue;
        }
        keep({ ...p, tMs: node.tMs + dtMs, parent: node, heading: hd, twa, twsKn: w.twsKn, boatKn: sumKn / subSteps, side, motor: firstSpeed.motor, sogKn: haversine(node, p) / KM_PER_NM / dtH, cur: c0 });
      }
      if (!land || !blocked) continue;
      if (node.remaining <= lead + LEADERS * totalKm) out.cramped = true;
      const f = followStep(env, node, dtMs);
      if (f.gap) out.gap = true;
      if (f.arrived) arrive(f.last);
      else if (f.last) keep(f.last);
    }
    return out;
  };

  let halvings = 0;
  let elapsed = 0;
  for (let step = 1; elapsed < maxMs; step++) {
    if (input.isCancelled?.()) return fail('cancelled');
    let r = expand(stepMs / 2 ** halvings);
    while (land && halvings < MAX_HALVINGS && (r.cramped || r.best.size === 0)) {
      halvings++;
      const finer = expand(stepMs / 2 ** halvings);
      // An arrival found with the long step stands unless the finer one does better
      if (r.arrival && !finer.arrival) {
        halvings--;
        break;
      }
      r = finer;
    }
    if (r.arrival) return finish(r.arrival, { isochrones, isochroneLines }, start, sail, land ? clear : null);
    if (r.best.size === 0) {
      return r.gap
        ? fail('no-wind', { atMs: front[0].tMs })
        : fail('no-progress');
    }
    front = [...r.best.values()];
    const lead = Math.min(...front.map((n) => n.remaining));
    if (land) front = front.filter((n) => n.remaining <= lead + STRAGGLER * totalKm);
    elapsed += stepMs / 2 ** halvings;
    // Isochrones are kept at the asked interval, whatever the step inside it
    if (elapsed % stepMs === 0) {
      isochrones.push(front.map((n) => ({ lat: n.lat, lon: n.lon })));
      isochroneLines.push(...frontLines(front, start, rhumb, clear));
    }
    // Back to a longer step once clear of the coast, at a time that step falls on
    if (halvings > 0 && !r.cramped && elapsed % (stepMs / 2 ** (halvings - 1)) === 0) halvings--;
    input.onProgress?.({ step, tMs: front[0].tMs, frontSize: front.length, remainingKm: lead, totalKm });
  }
  return fail('horizon', { days: Math.round(maxMs / (24 * HOUR)) });
}

/** A front as lines: the best point of each sector, in order round the start, cut where land lies between two. */
function frontLines(front: Ranked[], start: LatLon, rhumb: number, clear: Clear): LatLon[][] {
  const best = new Map<number, Ranked>();
  for (const n of front) {
    const sector = Math.round(norm180(bearing(start, n) - rhumb) / SECTOR_DEG);
    const held = best.get(sector);
    if (!held || n.remaining < held.remaining) best.set(sector, n);
  }
  const lines: LatLon[][] = [[]];
  let last: LatLon | null = null;
  for (const [, n] of [...best].sort(([a], [b]) => a - b)) {
    const p = { lat: n.lat, lon: n.lon };
    if (last && !clear(last, p)) lines.push([]);
    lines[lines.length - 1].push(p);
    last = p;
  }
  return lines.filter((l) => l.length > 1);
}

/** Headings to try from a node: the fan around the course, the polar's best angles, the course itself. */
function headingFan(course: number, windFrom: number, polar: Polar, twsKn: number, stepDeg: number, half: number): number[] {
  const out: number[] = [];
  const n = Math.floor(half / stepDeg);
  for (let k = -n; k <= n; k++) out.push(norm360(course + k * stepDeg));
  const { upwind, downwind } = bestVmg(polar, twsKn);
  for (const a of [upwind.twa, downwind.twa]) {
    for (const sign of [-1, 1]) {
      const hd = norm360(windFrom + sign * a);
      if (Math.abs(norm180(hd - course)) <= half) out.push(hd);
    }
  }
  // The exact course must be a member (and compare equal): it is `course` itself, k = 0
  out[n] = course;
  return out;
}

/**
 * One step along the shortest way by water, turning where it turns. Close to the wind or dead
 * downwind the speed is the one made good by tacking or gybing along it, as on a fixed route; the
 * short boards themselves are not laid out, and the segment says so (`mode`).
 */
function followStep(env: Env, from: Node, dtMs: number): { last: Node | null; arrived: boolean; gap: boolean } {
  const { sail, polar } = env;
  const until = from.tMs + dtMs;
  const stuck = { last: null, arrived: false, gap: false };
  let node = from;
  let closeUp = false;
  while (until - node.tMs >= 1) {
    const inSight = !closeUp && env.seesEnd(node);
    const aim = inSight ? env.end : closeUp ? env.hop(node) : env.next(node);
    if (!aim) return stuck;
    const w = env.wind(node, node.tMs);
    if (!w) return { ...stuck, gap: true };
    const cur = env.current(node, node.tMs);
    const km = haversine(node, aim);
    const heading = bearing(node, aim);
    const twa = trueWindAngle(heading, w.twd);
    const ls = sailSpeed(polar, twa, w.twsKn, sail);
    const sog = groundAlongKn(ls.alongKn, heading, cur);
    if (sog < MIN_SPEED_KN) return stuck;
    const side = sideOf(w.twd, heading);
    const lostMs = node.parent && side !== node.side && ls.mode === 'direct' ? (twa < 90 ? sail.tackLossS : sail.gybeLossS) * 1000 : 0;
    // The wind is read again at least every half hour
    const roomMs = Math.min(until - node.tMs, HALF_HOUR);
    const needMs = lostMs + (km / (sog * KM_PER_NM)) * HOUR;
    const whole = needMs <= roomMs;
    const usedMs = Math.max(1, whole ? needMs : roomMs);
    const to = whole ? aim : env.partway(node, aim, (sog * KM_PER_NM * Math.max(0, usedMs - lostMs)) / HOUR / km);
    if (!to) {
      // The line grazes a bank: take the passage cell by cell, or wait when even that is too long for the time left
      if (closeUp) break;
      closeUp = true;
      continue;
    }
    closeUp = false;
    node = { lat: to.lat, lon: to.lon, tMs: node.tMs + usedMs, parent: node, heading, twa, twsKn: w.twsKn, boatKn: ls.boatKn, side, motor: ls.motor, ...(ls.mode !== 'direct' ? { mode: ls.mode } : {}), sogKn: sog, cur };
    if (whole && inSight) return { last: node, arrived: true, gap: false };
  }
  // The whole front shares its time exactly
  return { last: { ...node, tMs: until }, arrived: false, gap: false };
}

const sinDeg = (d: number) => Math.sin((d * Math.PI) / 180);

/**
 * Arrival at `end` within one step. Head to wind or dead downwind the leg is sailed as two
 * boards on the best-VMG headings (see legSpeed); that intermediate point is returned so the drawn
 * route shows the tack. When a board would touch land, the other order is tried, then more and
 * shorter boards (each extra manoeuvre costing its time); null when none is clear.
 */
function approach(env: Env, node: Node, twd: number, twsKn: number, remainKm: number, dtMs: number, cur: CurrentAt | null): Node | null {
  const { end, polar, sail } = env;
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
  if (water.mode === 'direct') return { ...end, tMs: node.tMs + durMs, parent: node, heading: aimHd, twa: trueWindAngle(aimHd, twd), twsKn, boatKn: water.boatKn, side: sideOf(twd, aimHd), motor: water.motor, sogKn, cur };
  const { upwind, downwind } = bestVmg(polar, twsKn);
  const angle = water.mode === 'tack' ? upwind.twa : downwind.twa;
  const heads = [norm360(twd + angle), norm360(twd - angle)];
  const gap = (hd: number) => Math.abs(norm180(hd - aimHd));
  const [near, far] = gap(heads[0]) <= gap(heads[1]) ? heads : [heads[1], heads[0]];
  const a1 = gap(near);
  const a2 = gap(far);
  const share = sinDeg(a2) / (sinDeg(a1) + sinDeg(a2) || 1);
  const lossMs = (water.mode === 'tack' ? sail.tackLossS : sail.gybeLossS) * 1000;
  const boards = (pairs: number, first: number, second: number, part: number): Node | null => {
    const extraMs = ((pairs - 1) * lossMs) / pairs;
    let last = node;
    for (let k = 0; k < 2 * pairs; k++) {
      const heading = k % 2 === 0 ? first : second;
      const ms = (durMs * (k % 2 === 0 ? part : 1 - part)) / pairs;
      const to = k === 2 * pairs - 1 ? end : driftDestination(destination(last, heading, (water.boatKn * KM_PER_NM * ms) / HOUR), cur, ms);
      if (!env.clear(last, to)) return null;
      last = { lat: to.lat, lon: to.lon, tMs: last.tMs + ms + extraMs, parent: last, heading, twa: angle, twsKn, boatKn: water.boatKn, side: sideOf(twd, heading), sogKn, cur };
    }
    return last;
  };
  for (const pairs of [1, 2, 4, 8]) {
    if (durMs + 2 * (pairs - 1) * lossMs > dtMs) return null;
    const last = boards(pairs, near, far, share) ?? boards(pairs, far, near, 1 - share);
    if (last) return last;
  }
  return null;
}

/** Drops the points where nothing changes: same tack, same way of sailing, same heading, and a clear line without them. */
function compact(chain: Node[], clear: Clear): Node[] {
  const out: Node[] = [];
  for (const n of chain) {
    const prev = out[out.length - 1];
    const before = out[out.length - 2];
    const same = before && prev.side === n.side && prev.mode === n.mode && !!prev.motor === !!n.motor && Math.abs(norm180(prev.heading - n.heading)) < 2;
    if (!same || !clear(before, n)) {
      out.push(n);
      continue;
    }
    const a = prev.tMs - before.tMs;
    const b = n.tMs - prev.tMs;
    const mean = (x: number, y: number) => (x * a + y * b) / (a + b || 1);
    out[out.length - 1] = { ...n, twa: mean(prev.twa, n.twa), twsKn: mean(prev.twsKn, n.twsKn), boatKn: mean(prev.boatKn, n.boatKn), sogKn: mean(prev.sogKn ?? 0, n.sogKn ?? 0) };
  }
  return out;
}

/** The chain of moves as a route; with a mask (`clear` given), its many short moves are merged where nothing changes. */
function finish(last: Node, fronts: { isochrones: LatLon[][]; isochroneLines: LatLon[][] }, start: LatLon, sail: SailSettings, clear: Clear | null): IsochroneResult {
  let chain: Node[] = [];
  for (let n: Node | null = last; n; n = n.parent) chain.push(n);
  chain.reverse();
  if (clear) chain = compact(chain, clear);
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
          ...(n.mode ? { mode: n.mode } : {}),
          ...(n.sogKn !== undefined ? { sogKn: n.sogKn } : {}),
          ...(n.cur ? { currentKn: n.cur.kn, currentTo: n.cur.to } : {})
        }
  );
  const maxCurrentKn = chain.reduce((m, n) => Math.max(m, n.cur?.kn ?? 0), 0);
  return { ok: true, etaMs: last.tMs, path, ...fronts, distKm, tacks, gybes, lostS: tacks * sail.tackLossS + gybes * sail.gybeLossS, maxCurrentKn };
}
