/**
 * How much chain to veer. Pure calculation, metres and unix seconds; unknown is null, never zero.
 *
 * Length = ratio x height from the bottom to the bow roller at the highest water of the stay.
 *
 * Where the figures come from (read in December 2026). They differ: the longer one is kept each time.
 * - Ratio by wind force: Plastimo (anchor and chain maker), « Le Conseil Plastimo, Comment mouiller ? »:
 *   3 times the depth up to force 2, 5 times up to force 6, 7 times up to force 9; beyond, two anchors.
 *   Kept with three changes, all towards more chain: never under 4 to 1 (minimum of the RYA for chain,
 *   as quoted by Yachting Monthly; Peter Smith, Rocna, holds 3 to 1 for light weather only); the force
 *   is that of the gusts, not of the mean wind; past 10 m of water Plastimo stops at 5, here 7 stays.
 * - Height to the bow roller and at high water: Peter Smith (petersmith.net.nz, « Catenary & scope »),
 *   and RYA training centres. Smith finds little to gain beyond 8 to 1.
 * - Chain then rope: 7 to 1 or more, 10 to 1 in a blow with room to swing (sailboat-cruising.com,
 *   « Anchor chain length »). RYA training centres teach 6 to 1 in ordinary weather.
 * - Shallow water, where a ratio gives too little: Christopher Smith, Yachting Monthly, « How much
 *   anchor chain? »: wind in knots + length of the boat, in metres, up to about 10 m; 1.5 times the
 *   wind beyond; the curve he measures is at twice the wind at 20 m and follows the square root of
 *   the depth. Taken with the gusts, and for a chain and rope line as a minimum.
 * The Glénans course is known for 3 times the depth, held too short today by several authors: not used.
 */
import { L } from '../i18n';
import { nearestPort, placeTides, tidalLevel } from '../data/tides';
import { beaufort, KN_PER_MS } from '../data/units';

type Values = (number | null)[];
const HOUR = 3600;

export type Line = 'chain' | 'mixed';
export type Sounder = 'surface' | 'keel' | 'sensor';

export interface Boat {
  lengthM: number | null;
  draughtM: number | null;
  /** Bow roller above the water. */
  bowM: number | null;
  line: Line;
  /** Chain (and rope) on board. */
  aboardM: number | null;
  /** Where the sounder counts from. */
  sounder: Sounder;
  /** Depth of the sensor below the surface, for a sounder that counts from it. */
  sensorM: number | null;
}

/** Rounded up to the metre, without a float error adding one. */
const up = (m: number) => Math.ceil(m - 1e-6);

export function bottomDepth(readingM: number, b: Pick<Boat, 'sounder' | 'draughtM' | 'sensorM'>): number | null {
  const offset = b.sounder === 'surface' ? 0 : b.sounder === 'keel' ? b.draughtM : b.sensorM;
  return offset === null ? null : readingM + offset;
}

// ---------------------------------------------------------------------------------------------
// The rule

/** Last force of the table. */
const LAST_FORCE = 9;
/** Top of each force, knots. */
const TOP_KN: Record<number, number> = { 7: 33, 8: 40, 9: 47 };
export const FORCE_7_MS = TOP_KN[7] / KN_PER_MS;

export function scopeRatio(gustMs: number, line: Line): number {
  const force = beaufort(gustMs);
  if (line === 'mixed') return force <= 6 ? 7 : 10;
  return force <= 2 ? 4 : force <= 6 ? 5 : 7;
}

/** Metres of chain per knot of wind before the anchor is lifted. */
function perKnot(heightM: number): number {
  if (heightM <= 10) return 1;
  if (heightM <= 15) return 1.5;
  return 2 * Math.sqrt(Math.max(1, heightM / 20));
}

export interface Length {
  lengthM: number;
  ratio: number;
  /** Which of the two rules asked for the longer line. */
  by: 'ratio' | 'wind';
  /** What the ratio alone would give. */
  ratioM: number;
  gustKn: number;
  perKnot: number;
  /** Gusts over force 9: no length is recognised as enough. */
  beyond: boolean;
}

export function lineLength(i: { heightM: number; gustMs: number; line: Line; boatM: number }): Length {
  const ratio = scopeRatio(i.gustMs, i.line);
  const gustKn = i.gustMs * KN_PER_MS;
  const k = perKnot(i.heightM);
  const ratioM = up(ratio * i.heightM);
  const windM = up(k * gustKn + i.boatM);
  return { lengthM: Math.max(ratioM, windM), ratio, by: windM > ratioM ? 'wind' : 'ratio', ratioM, gustKn, perKnot: k, beyond: beaufort(i.gustMs) > LAST_FORCE };
}

/** Rounded down: never flattering. */
export const realRatio = (lengthM: number, heightM: number): number => Math.floor((lengthM / heightM) * 10 + 1e-6) / 10;

/** Farthest the boat can be from the anchor: line pulled straight, then the boat. Null when the line does not reach the bottom. */
export function swingRadius(lengthM: number, heightM: number, boatM: number): number | null {
  return lengthM < heightM ? null : up(Math.sqrt(lengthM ** 2 - heightM ** 2) + boatM);
}

// ---------------------------------------------------------------------------------------------
// Tide of the stay

export interface TideSpan {
  /** What the sea can gain and lose from now to the end of the stay, errors included. */
  riseM: number;
  fallM: number;
  /** Part of `riseM` that covers the errors. */
  marginM: number;
  highAt: number;
  lowAt: number;
  /** First moment the sea may have lost this much, errors included; null when it does not. */
  touchAt: (fallM: number) => number | null;
}

const STEP = 300;

/** `minutes`: error on the times. `heightErrorM`: error on the heights. */
export function tideOver(level: (t: number) => number, from: number, to: number, minutes: number, heightErrorM: number): TideSpan {
  const extremes = (a: number, b: number) => {
    let hi = { t: a, h: level(a) };
    let lo = hi;
    for (let t = a; ; t = Math.min(t + STEP, b)) {
      const p = { t, h: level(t) };
      if (p.h > hi.h) hi = p;
      if (p.h < lo.h) lo = p;
      if (t >= b) return { hi, lo };
    }
  };
  const e = minutes * 60;
  const now = extremes(from - e, from + e);
  const stay = extremes(from, to);
  const wide = extremes(from - e, to + e);
  const riseM = wide.hi.h - now.lo.h + heightErrorM;
  const touchAt = (fallM: number) => {
    for (let t = from; ; t = Math.min(t + STEP, to)) {
      if (now.hi.h - Math.min(level(t - e), level(t), level(t + e)) + heightErrorM > fallM) return t;
      if (t >= to) return null;
    }
  };
  return { riseM, fallM: now.hi.h - wide.lo.h + heightErrorM, marginM: riseM - (stay.hi.h - level(from)), highAt: stay.hi.t, lowAt: stay.lo.t, touchAt };
}

export type StayTide =
  | ({ kind: 'port'; port: string; km: number; minutes: number; heightErrorM: number } & TideSpan)
  /** The model sees less than half a metre over its whole period, stay included. */
  | { kind: 'small'; rangeM: number }
  | { kind: 'ask'; why: string | null };

/** Closer than this the port's own errors apply (as in the tide list of the place panel). */
const NEIGHBOUR_KM = 3;

/** `sea`: the model's sea level, needed away from the ports only. */
export function stayTide(lat: number, lon: number, sea: { time: number[]; level: Values } | null, from: number, to: number): StayTide {
  // Chain and water under the keel count on the verified ports only
  const found = placeTides(lat, lon, sea?.time ?? [], sea?.level ?? null, from, to, nearestPort);
  if (found.kind === 'none') return { kind: 'ask', why: found.why };
  if (found.kind === 'port') {
    const { port, km } = nearestPort(lat, lon)!;
    const near = km < NEIGHBOUR_KM;
    const minutes = near ? port.minutes : Math.ceil((port.minutes + km) / 5) * 5;
    const heightErrorM = near ? 0.3 : Math.ceil((30 + 2 * km) / 10) / 10;
    return { kind: 'port', port: port.name, km, minutes, heightErrorM, ...tideOver((t) => tidalLevel(port, t), from, to, minutes, heightErrorM) };
  }
  const { time, level } = sea!;
  const inStay = level.filter((_, i) => time[i] > from - HOUR && time[i] <= to);
  const covered = time[0] <= from && time[time.length - 1] > to - HOUR && inStay.every((v) => v !== null);
  if (!found.small || !covered) return { kind: 'ask', why: null };
  const known = level.filter((v): v is number => v !== null);
  return { kind: 'small', rangeM: Math.max(...known) - Math.min(...known) };
}

// ---------------------------------------------------------------------------------------------
// Wind of the stay

export interface StayWind {
  gustMs: number | null;
  at: number | null;
  /** Every hour of the stay has its gusts. */
  complete: boolean;
}

export function stayWind(wind: { time: number[]; speed: Values; gust: Values } | null, from: number, to: number): StayWind {
  const first = Math.floor(from / HOUR) * HOUR;
  const last = Math.ceil(to / HOUR) * HOUR;
  const at = new Map(wind?.time.map((t, i) => [t, i]));
  const out: StayWind = { gustMs: null, at: null, complete: true };
  for (let t = first; t <= last; t += HOUR) {
    const i = at.get(t);
    const gust = i === undefined ? null : (wind!.gust[i] ?? null);
    if (gust === null) {
      out.complete = false;
      continue;
    }
    // A gust under the mean wind is a flaw of the data
    const v = Math.max(gust, wind!.speed[i!] ?? 0);
    if (out.gustMs === null || v > out.gustMs) {
      out.gustMs = v;
      out.at = t;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Length of the stay

export type Stay = '4h' | 'morning' | '24h' | '48h';
const MORNING_HOUR = 9;
/** Closer than this, « tomorrow morning » is the next one. */
const MIN_NIGHT_S = 6 * HOUR;

export function stayEnd(stay: Stay, now: number, zone: string): number {
  if (stay !== 'morning') return now + Number.parseInt(stay, 10) * HOUR;
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const target = `${String(MORNING_HOUR).padStart(2, '0')}:00`;
  // Zones are a multiple of 15 min from UTC
  for (let t = Math.ceil((now + MIN_NIGHT_S) / 900) * 900; ; t += 900) if (clock.format(t * 1000) === target) return t;
}

// ---------------------------------------------------------------------------------------------
// What is typed

export type FieldName = 'depth' | 'rise' | 'fall' | 'bow' | 'length' | 'draught' | 'aboard' | 'sensor' | 'out';
const LIMITS: Record<FieldName, [number, number]> = { depth: [0.1, 100], rise: [0, 16], fall: [0, 16], bow: [0.2, 6], length: [3, 60], draught: [0.1, 8], aboard: [5, 300], sensor: [0.1, 8], out: [3, 300] };

const nf = (v: number) => String(v).replace('.', L(',', '.'));

export function checkInput(name: FieldName, text: string): { value: number | null } | { error: string } {
  const clean = text.replace(/\s/g, '').replace(/m$/i, '').replace(',', '.');
  if (!clean) return { value: null };
  const [min, max] = LIMITS[name];
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(clean)) return { error: L('Écrivez des mètres en chiffres, par exemple 4,2.', 'Write metres in figures, for example 4.2.') };
  const value = Number(clean);
  if (value < min || value > max) return { error: L(`${nf(value)} m ? Entre ${nf(min)} et ${nf(max)} m.`, `${nf(value)} m? Between ${nf(min)} and ${nf(max)} m.`) };
  return { value };
}

// ---------------------------------------------------------------------------------------------
// The answer

export interface PlanInput {
  readingM: number | null;
  boat: Boat;
  riseM: number | null;
  fallM: number | null;
  /** Strongest gust known over the stay. */
  gustMs: number | null;
  windComplete: boolean;
}

/** Below this under the keel, the errors of the tide and a small swell are enough to touch. */
export const THIN_M = 0.5;
/** With less water than this no sailing boat floats, whatever its draught. */
const NO_BOAT_M = 0.3;

/** Smallest reading of the sounder now for a boat that must float with a margin at the lowest water. */
export function leastReading(b: Pick<Boat, 'sounder' | 'draughtM' | 'sensorM'>, fallM: number): number | null {
  const offset = bottomDepth(0, b);
  return b.draughtM === null || offset === null ? null : b.draughtM + fallM + THIN_M - offset;
}

export interface AnchorPlan {
  depthM: number;
  riseM: number;
  bowM: number;
  /** From the bottom to the bow at the highest water. */
  heightM: number;
  gustMs: number;
  /** unknown-wind and partial-wind are counted for force 7 at least. */
  basis: 'forecast' | 'partial-wind' | 'unknown-wind';
  advised: Length;
  stronger: (Length & { force: number }) | null;
  /** Line that is missing on board. */
  shortM: number;
  /** What can really be veered, and the ratio it makes. */
  outM: number;
  outRatio: number;
  radiusM: number | null;
  low: { depthM: number; keelM: number | null; level: 'clear' | 'thin' | 'aground' | 'unknown' } | null;
}

export function planAnchor(i: PlanInput): AnchorPlan | null {
  const { boat } = i;
  const depthM = i.readingM === null ? null : bottomDepth(i.readingM, boat);
  if (depthM === null || i.riseM === null || boat.bowM === null || boat.lengthM === null) return null;
  const heightM = depthM + i.riseM + boat.bowM;
  const basis = i.gustMs === null ? 'unknown-wind' : i.windComplete ? 'forecast' : 'partial-wind';
  const gustMs = basis === 'forecast' ? i.gustMs! : Math.max(i.gustMs ?? 0, FORCE_7_MS);
  const length = (ms: number) => lineLength({ heightM, gustMs: ms, line: boat.line, boatM: boat.lengthM! });
  const advised = length(gustMs);
  const force = Math.max(7, beaufort(gustMs) + 1);
  const stronger = basis === 'unknown-wind' || force > LAST_FORCE ? null : { force, ...length(TOP_KN[force] / KN_PER_MS) };
  const outM = Math.min(advised.lengthM, boat.aboardM ?? Infinity);
  let low: AnchorPlan['low'] = null;
  if (i.fallM !== null) {
    const least = depthM - i.fallM;
    const keelM = boat.draughtM === null ? null : least - boat.draughtM;
    low = { depthM: least, keelM, level: keelM === null ? (least < NO_BOAT_M ? 'aground' : 'unknown') : keelM < 1e-6 ? 'aground' : keelM < THIN_M - 1e-6 ? 'thin' : 'clear' };
  }
  return {
    depthM,
    riseM: i.riseM,
    bowM: boat.bowM,
    heightM,
    gustMs,
    basis,
    advised,
    stronger,
    shortM: advised.lengthM - outM,
    outM,
    outRatio: realRatio(outM, heightM),
    radiusM: planRadius(outM, low?.depthM ?? depthM, boat),
    low
  };
}

/** Circle at the least water, where the line lies flattest. */
export function planRadius(outM: number, leastDepthM: number, boat: Boat): number | null {
  return swingRadius(outM, Math.max(0, leastDepthM) + (boat.bowM ?? 0), boat.lengthM ?? 0);
}
