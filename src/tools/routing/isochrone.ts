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
 * Wind and current are read at the middle of each sub-step, so that a wind that falls or a stream that
 * turns is counted as it does; the last miles are sailed in shorter sub-steps still, and when they do
 * not fit in the step after all the search goes on.
 *
 * The surface current, when given, is added to the boat's motion through the water at every
 * sub-step (positions are over the ground). Not modelled: the coast when no mask is given, waves,
 * the wind felt over moving water; a tack or gybe costs the time set in the pro settings (a minute
 * and half a minute by default).
 */
import { L } from '../../i18n';
import { trueWindAngle } from '../../panels/sailing';
import { bearing, deg, destination, haversine, KM_PER_NM, rad, type LatLon } from '../geo';
import { adjustPolar, bestVmg, DEFAULT_SAIL, directSpeed, MAX_EFFICIENCY, sailSpeed, type LegSpeed, type Polar, type SailSettings } from '../polars';
import { dayHm } from '../route-time';
import { driftDestination, groundAlongKn, type CurrentAt, type CurrentFn } from './current';
import { between, cellCentre, cellIndex, cellKm, distanceField, downhillOnce, fieldAt, nextInSight, segmentClear, STRAIGHT_KM, type LandGrid } from './land-grid';
import type { WindAt, WindFn } from './wind';

const HOUR = 3_600_000;
const HALF_HOUR = HOUR / 2;
const MIN_SPEED_KN = 0.05;
/** A wind that changes by more than this share of itself from one sub-step to the next is read twice as often. */
const WIND_JUMP = 0.16;
/** The last miles are sailed in sub-steps no longer than this. */
const APPROACH_MS = 10 * 60_000;
/** Speed assumed to place the middle of a first sub-step, before any is known. */
const USUAL_KN = 5;
/** No stream on open water is expected to gain more than this within one step, knots. */
const STREAM_GAIN_KN = 4;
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
      return L(`Pas de données de vent le ${dayHm.format(atMs)} : calcul arrêté, aucune vitesse n’est supposée.`, `No wind data on ${dayHm.format(atMs)}: calculation stopped, no speed is assumed.`);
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
  /** Faster than the boat ever sails, knots. */
  topKn: number;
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

/** Two segments that meet on different tacks: a tack close to the wind, a gybe away from it. */
const turnBetween = (a: { side: number; twa: number }, b: { side: number; twa: number }): 'tack' | 'gybe' | null => (a.side === b.side ? null : (a.twa + b.twa) / 2 < 90 ? 'tack' : 'gybe');

/** Time lost to change tack at a node before a segment on this side at this angle; none at the start. */
function turnMs(sail: SailSettings, node: Node, side: 1 | -1, twa: number): number {
  const turn = node.parent && turnBetween(node, { side, twa });
  return turn ? (turn === 'tack' ? sail.tackLossS : sail.gybeLossS) * 1000 : 0;
}

/** How far apart two winds are, speed and direction together, knots. */
const windGapKn = (a: WindAt, b: WindAt): number => Math.sqrt(Math.max(0, a.twsKn ** 2 + b.twsKn ** 2 - 2 * a.twsKn * b.twsKn * Math.cos(rad(a.twd - b.twd))));

/** Where the boat will be half a sub-step after `p`, going on as it did since `from`: only to read the wind there. */
const halfAhead = (from: LatLon, p: LatLon): LatLon => (Math.abs(p.lon - from.lon) > 180 ? p : { lat: p.lat + (p.lat - from.lat) / 2, lon: p.lon + (p.lon - from.lon) / 2 });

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
  const topKn = Math.max(sail.motorKn, Math.max(...polar.speeds.map((row) => Math.max(...row))) * MAX_EFFICIENCY ** 2);
  const env: Env = { end, wind, current, polar, sail, topKn, clear, seesEnd: (p) => sight(p).end, next, hop, partway };
  let front: Ranked[] = [{ ...start, tMs: departureMs, parent: null, heading: rhumb, twa: 0, twsKn: 0, boatKn: 0, side: 1, remaining: totalKm }];

  /** Every point the front can reach in `dtMs`, the best one per sector. */
  const expand = (dtMs: number): Expansion => {
    const dtH = dtMs / HOUR;
    // Wind is read again every half hour or so along the step, not once at its start
    const usualSteps = Math.min(4, Math.max(1, Math.ceil(dtMs / HALF_HOUR)));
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
      const inSight = env.seesEnd(node);
      const remainKm = haversine(node, end);
      // The destination may be reachable within this step, tacking or gybing if need be (exact arrival time)
      if (inSight) arrive(approach(env, node, remainKm, dtMs));
      const [w0, w1] = [wind(node, node.tMs), wind(node, node.tMs + dtMs)];
      const subSteps = w0 && w1 && windGapKn(w0, w1) > WIND_JUMP * Math.max(w0.twsKn, w1.twsKn) * usualSteps ? 2 * usualSteps : usualSteps;
      const subMs = dtMs / subSteps;
      const w = wind(node, node.tMs + subMs / 2);
      if (!w) {
        out.gap = true;
        continue;
      }
      const c0 = current(node, node.tMs + subMs / 2);
      const aim = inSight ? end : env.next(node);
      if (!aim) continue;
      const course = bearing(node, aim);
      let blocked = false;
      for (const hd of headingFan(course, w.twd, polar, w.twsKn, headingStep, land ? 180 : 90)) {
        const twa = trueWindAngle(hd, w.twd);
        const firstSpeed = directSpeed(polar, twa, w.twsKn, sail);
        const first = firstSpeed.kn;
        if (first < MIN_SPEED_KN) continue;
        // Sail the step in short sub-steps, reading the wind again where the boat has got to
        let p: LatLon = node;
        let from: LatLon = node;
        let sumKn = 0;
        let ok = true;
        const side = sideOf(w.twd, hd);
        // Changing tack costs a minute: without it the search zig-zags for nothing
        let lost = turnMs(sail, node, side, twa);
        for (let k = 0; k < subSteps && ok; k++) {
          const tk = node.tMs + (k + 0.5) * subMs;
          const at = k === 0 ? node : halfAhead(from, p);
          const wk = k === 0 ? w : wind(at, tk);
          if (!wk) {
            ok = false;
            out.gap = true;
            break;
          }
          const kn = k === 0 ? first : directSpeed(polar, trueWindAngle(hd, wk.twd), wk.twsKn, sail).kn;
          sumKn += kn;
          const ck = k === 0 ? c0 : current(at, tk);
          from = p;
          p = destination(p, hd, (kn * KM_PER_NM * Math.max(0, subMs - lost)) / HOUR);
          lost = Math.max(0, lost - subMs);
          // The water carries the boat for the whole sub-step, manoeuvre included
          p = driftDestination(p, ck, subMs);
          ok = clear(from, p);
        }
        // Past the destination, on the very line to it: the approach has that arrival
        if (inSight && hd === course && haversine(node, p) >= remainKm) continue;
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

/** Time to sail a distance at a speed, ms. */
const sailMs = (km: number, kn: number) => (km / (kn * KM_PER_NM)) * HOUR;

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
    const km = haversine(node, aim);
    // The wind is read again at least every half hour, at the middle of the time it serves
    const roomMs = Math.min(until - node.tMs, HALF_HOUR);
    const midMs = node.tMs + Math.min(roomMs, sailMs(km, node.sogKn || USUAL_KN)) / 2;
    const w = env.wind(node, midMs);
    if (!w) return { ...stuck, gap: true };
    const cur = env.current(node, midMs);
    const heading = bearing(node, aim);
    const twa = trueWindAngle(heading, w.twd);
    const ls = sailSpeed(polar, twa, w.twsKn, sail);
    const sog = groundAlongKn(ls.alongKn, heading, cur);
    if (sog < MIN_SPEED_KN) return stuck;
    const side = sideOf(w.twd, heading);
    const lostMs = turnMs(sail, node, side, twa);
    const needMs = lostMs + sailMs(km, sog);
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

/** A boat held on a line over the ground: it heads up into the cross set. Null when the stream does not let it. */
function holdLine({ polar, sail }: Env, course: number, w: WindAt, cur: CurrentAt | null): { heading: number; ls: LegSpeed; sogKn: number } | null {
  let heading = course;
  let ls = sailSpeed(polar, trueWindAngle(course, w.twd), w.twsKn, sail);
  if (cur && cur.kn > 0) {
    const crossKn = cur.kn * sinDeg(cur.to - course);
    // Heading and speed depend on each other: a few passes agree
    for (let k = 0; k < 4; k++) {
      if (Math.abs(crossKn) >= ls.alongKn) return null;
      heading = norm360(course - deg(Math.asin(crossKn / ls.alongKn)));
      ls = sailSpeed(polar, trueWindAngle(heading, w.twd), w.twsKn, sail);
    }
  }
  const sogKn = groundAlongKn(ls.alongKn, course, cur);
  return sogKn < MIN_SPEED_KN ? null : { heading, ls, sogKn };
}

/** A mean of directions and strengths, each for the time it lasted. */
class VectorMean {
  private x = 0;
  private y = 0;
  private ms = 0;
  add(size: number, dir: number, ms: number) {
    this.x += size * Math.sin(rad(dir)) * ms;
    this.y += size * Math.cos(rad(dir)) * ms;
    this.ms += ms;
  }
  get size() {
    return Math.hypot(this.x, this.y) / (this.ms || 1);
  }
  get dir() {
    return norm360(deg(Math.atan2(this.x, this.y)));
  }
}

interface Line {
  node: Node;
  /** Time under way, the manoeuvre at the start left out. */
  ms: number;
  /** Whether part of it is made good by tacking or gybing. */
  zigzag: boolean;
  /** What was met on it, on average. */
  wind: WindAt;
  current: CurrentAt | null;
}

/** A straight line sailed in short sub-steps, with the wind and the current of each; null when it is not over by `untilMs`. */
function sailLine(env: Env, from: Node, to: LatLon, untilMs: number): Line | null {
  const km = haversine(from, to);
  const course = bearing(from, to);
  const [wind, current, heading] = [new VectorMean(), new VectorMean(), new VectorMean()];
  const sum = { twa: 0, tws: 0, boat: 0, tack: 0, gybe: 0, direct: 0, motor: 0 };
  let [ms, lostMs, doneKm] = [0, 0, 0];
  let side: 1 | -1 = 1;
  let met: CurrentAt | null = null;
  let sogKn = from.sogKn || USUAL_KN;
  while (doneKm < km) {
    const t = from.tMs + lostMs + ms;
    const half = Math.min(APPROACH_MS, sailMs(km - doneKm, sogKn)) / 2;
    const at = destination(from, course, Math.min(km, doneKm + (sogKn * KM_PER_NM * half) / HOUR));
    const w = env.wind(at, t + half);
    if (!w) return null;
    const cur = env.current(at, t + half);
    const held = holdLine(env, course, w, cur);
    if (!held) return null;
    const twa = trueWindAngle(held.heading, w.twd);
    if (ms === 0) {
      side = sideOf(w.twd, held.heading);
      lostMs = turnMs(env.sail, from, side, twa);
      met = cur;
    }
    sogKn = held.sogKn;
    const leftMs = sailMs(km - doneKm, sogKn);
    const used = Math.min(APPROACH_MS, leftMs);
    if (from.tMs + lostMs + ms + used > untilMs) return null;
    doneKm = used === leftMs ? km : doneKm + (sogKn * KM_PER_NM * used) / HOUR;
    ms += used;
    wind.add(w.twsKn, w.twd, used);
    current.add(cur?.kn ?? 0, cur?.to ?? 0, used);
    heading.add(1, held.heading, used);
    sum.twa += twa * used;
    sum.tws += w.twsKn * used;
    sum.boat += held.ls.boatKn * used;
    sum[held.ls.mode] += used;
    if (held.ls.motor) sum.motor += used;
  }
  if (ms === 0) return null;
  const mode = sum.tack > ms / 2 ? 'tack' : sum.gybe > ms / 2 ? 'gybe' : null;
  return {
    node: { lat: to.lat, lon: to.lon, tMs: from.tMs + lostMs + ms, parent: from, heading: heading.dir, twa: sum.twa / ms, twsKn: sum.tws / ms, boatKn: sum.boat / ms, side, motor: sum.motor > ms / 2, ...(mode ? { mode } : {}), sogKn: km / KM_PER_NM / (ms / HOUR), cur: met },
    ms,
    zigzag: sum.tack + sum.gybe > 0,
    wind: { twsKn: wind.size, twd: wind.dir },
    current: current.size > 0 ? { kn: current.size, to: current.dir } : null
  };
}

/**
 * Arrival at `end` within one step, timed with the wind and the current of every moment of it. Head to
 * wind or dead downwind the leg is sailed as two boards on the best-VMG headings (see legSpeed); that
 * intermediate point is returned so the drawn route shows the tack. When a board would touch land in
 * either order, more and shorter boards are tried. Every manoeuvre costs its time. Null when nothing
 * is clear, or when the arrival falls after the step.
 */
function approach(env: Env, node: Node, remainKm: number, dtMs: number): Node | null {
  const { end, polar } = env;
  const untilMs = node.tMs + dtMs;
  if (sailMs(remainKm, env.topKn) > dtMs) {
    // Too far for the boat alone; with a stream behind it, perhaps
    const cur = env.current(node, node.tMs);
    if (!cur || sailMs(remainKm, env.topKn + cur.kn + STREAM_GAIN_KN) > dtMs) return null;
  }
  const line = sailLine(env, node, end, untilMs);
  if (!line) return null;
  if (!line.zigzag) return line.node;
  // Laid out for the mean wind and stream of the approach, then sailed in the real ones
  const { wind, current, ms } = line;
  const mean = holdLine(env, bearing(node, end), wind, current);
  if (!mean || mean.ls.mode === 'direct') return line.node;
  const { upwind, downwind } = bestVmg(polar, wind.twsKn);
  const angle = mean.ls.mode === 'tack' ? upwind.twa : downwind.twa;
  const heads = [norm360(wind.twd + angle), norm360(wind.twd - angle)];
  const gap = (hd: number) => Math.abs(norm180(hd - mean.heading));
  const [near, far] = gap(heads[0]) <= gap(heads[1]) ? heads : [heads[1], heads[0]];
  const share = sinDeg(gap(far)) / (sinDeg(gap(near)) + sinDeg(gap(far)) || 1);
  const boards = (pairs: number, first: number, second: number, part: number): Node | null => {
    let last = node;
    for (let k = 0; k < 2 * pairs; k++) {
      const heading = k % 2 === 0 ? first : second;
      const boardMs = (ms * (k % 2 === 0 ? part : 1 - part)) / pairs;
      if (boardMs <= 0) continue;
      const to = k === 2 * pairs - 1 ? end : driftDestination(destination(last, heading, (mean.ls.boatKn * KM_PER_NM * boardMs) / HOUR), current, boardMs);
      if (!env.clear(last, to)) return null;
      const board = sailLine(env, last, to, untilMs)?.node;
      if (!board) return null;
      // On its planned heading but for the roundness of the Earth: said as planned
      if (Math.abs(board.twa - angle) < 1 && Math.abs(norm180(board.heading - heading)) < 1) {
        Object.assign(board, { heading, twa: angle });
        delete board.mode;
      }
      last = board;
    }
    return last;
  };
  for (const pairs of [1, 2, 4, 8]) {
    const [a, b] = [boards(pairs, near, far, share), boards(pairs, far, near, 1 - share)];
    if (a || b) return !b || (a && a.tMs <= b.tMs) ? a : b;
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
    const turn = i >= 2 && turnBetween(chain[i - 1], chain[i]);
    if (!turn) continue;
    maneuver[i] = turn;
    if (turn === 'tack') tacks++;
    else gybes++;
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
