/**
 * Polar diagrams: boat speed as a function of true wind speed (TWS) and true wind angle (TWA).
 *
 * Pure functions (no DOM): bilinear interpolation on a table, the no-go zone, best VMG when
 * beating or running (tacking and gybing), polar file parsing with French errors, the generic
 * built-in profiles and the user's persisted choices. Speeds and wind are in knots, angles in
 * degrees; the TWA is the angle between the heading and where the wind comes from.
 */
import { L } from '../i18n';
import { rad } from './geo';
import { livedOn, livedPolar, readLived, withoutLived, type Lived } from './lived-apply';

export interface Polar {
  id: string;
  label: string;
  /** True wind angles, degrees, strictly ascending within 0-180. */
  twa: number[];
  /** True wind speeds, knots, strictly ascending. */
  tws: number[];
  /** Boat speed, knots: speeds[twaIndex][twsIndex]. */
  speeds: number[][];
  /** For a boat chosen by its model: length, metres, and the number of certified boats behind the median. */
  loa?: number;
  boats?: number;
}

/** Ids of the boats chosen by model begin so. */
export const MODEL_PREFIX = 'orc:';
/** Where a polar comes from: what may be said of it depends on that. */
export type PolarOrigin = 'generic' | 'model' | 'imported';

/** TWA folded to 0-180: a wind from port reads like a wind from starboard. */
function foldAngle(twa: number): number {
  const a = ((twa % 360) + 360) % 360;
  return a > 180 ? 360 - a : a;
}

/** Position of `x` in an ascending axis: lower index and the fraction toward the next one. */
function locate(axis: number[], x: number): { i: number; f: number } {
  if (x <= axis[0]) return { i: 0, f: 0 };
  const last = axis.length - 1;
  if (x >= axis[last]) return { i: last - 1, f: 1 };
  let i = 0;
  while (axis[i + 1] < x) i++;
  return { i, f: (x - axis[i]) / (axis[i + 1] - axis[i]) };
}

/** Speed of one table row at `tws`: linear in TWS, fading to zero toward no wind, held above the last column. */
function rowSpeed(polar: Polar, row: number[], tws: number): number {
  if (tws <= 0) return 0;
  if (tws < polar.tws[0]) return row[0] * (tws / polar.tws[0]);
  const { i, f } = locate(polar.tws, tws);
  return row[i] + (row[i + 1] - row[i]) * f;
}

const RUNNING_FROM = 120;
const DEEP_STEP = 5;

/**
 * Share of the last speed of the table kept deeper downwind than its last angle. Many files stop at
 * 150°: running deeper brings the boat no faster to leeward than that angle does. A table that stops
 * on a reach says nothing of running, and its last speed is held.
 */
function beyondLast(lastTwa: number, twa: number): number {
  return lastTwa < RUNNING_FROM || twa <= lastTwa ? 1 : Math.cos(rad(lastTwa)) / Math.cos(rad(twa));
}

/**
 * Boat speed in knots at a TWA and TWS. Zero in the no-go zone (TWA under the table's smallest
 * angle); beyond the largest TWA the last row holds, above the largest TWS the last column holds.
 */
export function polarSpeed(polar: Polar, twa: number, twsKn: number): number {
  const a = foldAngle(twa);
  if (a < polar.twa[0]) return 0;
  const last = polar.twa.length - 1;
  if (a >= polar.twa[last]) return rowSpeed(polar, polar.speeds[last], twsKn) * beyondLast(polar.twa[last], a);
  const { i, f } = locate(polar.twa, a);
  const lo = rowSpeed(polar, polar.speeds[i], twsKn);
  const hi = rowSpeed(polar, polar.speeds[i + 1], twsKn);
  return lo + (hi - lo) * f;
}

export interface VmgPoint {
  /** Angle to the wind to sail, degrees. */
  twa: number;
  /** Boat speed at that angle, knots. */
  speed: number;
  /** Speed made good along the wind axis, knots. */
  vmg: number;
}

export interface BestVmg {
  upwind: VmgPoint;
  downwind: VmgPoint;
}

const SCAN_STEP = 0.25;

/** Angles that give the best speed made good toward the wind (beating) and away from it (running). */
export function bestVmg(polar: Polar, twsKn: number): BestVmg {
  // Asked several times in a row at one place and time by the route search; polars are never changed in place
  if (last?.polar !== polar || last.twsKn !== twsKn) last = { polar, twsKn, best: scanVmg(polar, twsKn) };
  return last.best;
}
let last: { polar: Polar; twsKn: number; best: BestVmg } | null = null;

function scanVmg(polar: Polar, twsKn: number): BestVmg {
  const first = polar.twa[0];
  const end = polar.twa.length - 1;
  // The table at this wind speed, read once for the whole scan
  const column = polar.speeds.map((row) => rowSpeed(polar, row, twsKn));
  const at = (a: number) => {
    if (a >= polar.twa[end]) return column[end] * beyondLast(polar.twa[end], a);
    const { i, f } = locate(polar.twa, a);
    return column[i] + (column[i + 1] - column[i]) * f;
  };
  let up: VmgPoint = { twa: first, speed: 0, vmg: 0 };
  let down: VmgPoint = { twa: 180, speed: 0, vmg: 0 };
  for (let a = first; a <= 90 + 1e-9; a += SCAN_STEP) {
    const speed = at(a);
    const vmg = speed * Math.cos(rad(a));
    if (vmg > up.vmg + 1e-12) up = { twa: a, speed, vmg };
  }
  for (let a = 180; a >= 90 - 1e-9; a -= SCAN_STEP) {
    const speed = at(a);
    const vmg = speed * -Math.cos(rad(a));
    if (vmg > down.vmg + 1e-12) down = { twa: a, speed, vmg };
  }
  return { upwind: up, downwind: down };
}

export interface LegSpeed {
  /** Speed through the water on the headings actually sailed (efficiency applied), knots. */
  boatKn: number;
  /** Speed made good along the leg's course, knots. */
  alongKn: number;
  /** 'direct' on the leg's own heading; 'tack' or 'gybe' when zig-zagging pays more. */
  mode: 'direct' | 'tack' | 'gybe';
  /** True when the engine drives the leg (see SailSettings.motorBelowKn). */
  motor?: boolean;
}

export const MIN_EFFICIENCY = 0.6;
export const MAX_EFFICIENCY = 1.1;
export const DEFAULT_EFFICIENCY = 0.85;

export function clampEfficiency(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_EFFICIENCY;
  return Math.min(MAX_EFFICIENCY, Math.max(MIN_EFFICIENCY, v));
}

/**
 * Speed along a leg whose course makes `twa` with the wind. Sailed direct, or, where the course is
 * tighter than the best beating angle (or deeper than the best running angle), zig-zagging between
 * the two best-VMG headings: the way made good along the course is then
 * speed × cos(best angle) / cos(course angle), which is the best VMG itself head to wind.
 * Whichever of the two is faster is used.
 */
export function legSpeed(polar: Polar, twa: number, twsKn: number, efficiency: number): LegSpeed {
  return legSpeedRaw(polar, twa, twsKn, clampEfficiency(efficiency));
}

/** legSpeed with the efficiency taken as given (already a product of several factors). */
export function legSpeedRaw(polar: Polar, twa: number, twsKn: number, eff: number): LegSpeed {
  const a = foldAngle(twa);
  const direct = polarSpeed(polar, a, twsKn) * eff;
  const { upwind, downwind } = bestVmg(polar, twsKn);
  if (a < upwind.twa && upwind.vmg > 0) {
    const along = (upwind.speed * eff * Math.cos(rad(upwind.twa))) / Math.cos(rad(a));
    if (along > direct) return { boatKn: upwind.speed * eff, alongKn: along, mode: 'tack' };
  }
  if (a > downwind.twa && downwind.vmg > 0) {
    const along = (downwind.speed * eff * Math.cos(rad(180 - downwind.twa))) / Math.cos(rad(180 - a));
    if (along > direct) return { boatKn: downwind.speed * eff, alongKn: along, mode: 'gybe' };
  }
  return { boatKn: direct, alongKn: direct, mode: 'direct' };
}

/* ------------------------------------------------------------------ profiles */

const GENERIC_TWS = [4, 6, 8, 10, 12, 14, 16, 20, 25];

/** Invented generic numbers, in the shape of a cruising monohull of about 36 ft. */
const CRUISER_36: [number, number[]][] = [
  [40, [2.6, 3.8, 4.8, 5.4, 5.7, 5.8, 5.8, 5.6, 5.2]],
  [45, [3.0, 4.3, 5.3, 5.9, 6.2, 6.3, 6.3, 6.1, 5.7]],
  [52, [3.4, 4.8, 5.8, 6.3, 6.6, 6.7, 6.7, 6.6, 6.2]],
  [60, [3.7, 5.1, 6.1, 6.6, 6.9, 7.0, 7.0, 7.0, 6.8]],
  [75, [3.9, 5.4, 6.4, 6.9, 7.2, 7.3, 7.4, 7.5, 7.4]],
  [90, [4.0, 5.5, 6.5, 7.0, 7.3, 7.5, 7.6, 7.9, 8.0]],
  [110, [3.9, 5.4, 6.5, 7.1, 7.5, 7.8, 8.0, 8.4, 8.6]],
  [120, [3.6, 5.1, 6.2, 6.9, 7.4, 7.8, 8.1, 8.7, 9.0]],
  [135, [3.1, 4.4, 5.5, 6.3, 6.9, 7.4, 7.8, 8.5, 9.1]],
  [150, [2.6, 3.7, 4.7, 5.5, 6.2, 6.7, 7.2, 8.0, 8.7]],
  [165, [2.3, 3.3, 4.2, 5.0, 5.7, 6.2, 6.7, 7.5, 8.2]],
  [180, [2.1, 3.0, 3.9, 4.6, 5.3, 5.8, 6.3, 7.1, 7.8]]
];

/** Invented generic numbers, in the shape of a light, fast 25 ft sport boat that planes downwind. */
const SPORT_25: [number, number[]][] = [
  [36, [3.0, 4.5, 5.6, 6.2, 6.5, 6.6, 6.6, 6.4, 6.0]],
  [42, [3.4, 5.0, 6.1, 6.7, 7.0, 7.1, 7.1, 6.9, 6.5]],
  [52, [3.8, 5.5, 6.7, 7.3, 7.7, 7.8, 7.9, 7.8, 7.4]],
  [60, [4.1, 5.9, 7.1, 7.8, 8.2, 8.4, 8.5, 8.5, 8.2]],
  [75, [4.3, 6.2, 7.6, 8.4, 9.0, 9.4, 9.7, 10.0, 10.0]],
  [90, [4.4, 6.3, 7.8, 8.8, 9.6, 10.3, 10.9, 11.8, 12.2]],
  [110, [4.3, 6.2, 7.8, 9.0, 10.2, 11.3, 12.2, 14.0, 15.0]],
  [120, [4.0, 5.9, 7.5, 8.9, 10.2, 11.5, 12.6, 14.8, 16.2]],
  [135, [3.5, 5.2, 6.7, 8.1, 9.5, 10.8, 12.0, 14.4, 16.0]],
  [150, [3.0, 4.5, 5.8, 7.1, 8.4, 9.6, 10.8, 13.0, 14.8]],
  [165, [2.6, 3.9, 5.1, 6.3, 7.5, 8.6, 9.7, 11.8, 13.5]],
  [180, [2.4, 3.6, 4.7, 5.8, 6.9, 8.0, 9.1, 11.0, 12.7]]
];

function profile(id: string, label: string, rows: [number, number[]][], scale = 1): Polar {
  return {
    id,
    label,
    twa: rows.map(([a]) => a),
    tws: GENERIC_TWS.slice(),
    speeds: rows.map(([, v]) => v.map((x) => Math.round(x * scale * 100) / 100))
  };
}

/** Generic profiles. They are approximations, not measured polars of any boat. */
export const BUILTIN_POLARS: Polar[] = [
  profile('croiseur-30', L('Croiseur 30 pieds', '30-foot cruiser'), CRUISER_36, 0.92),
  profile('croiseur-36', L('Croiseur 36 pieds', '36-foot cruiser'), CRUISER_36),
  profile('sport-25', L('Voilier de sport 25 pieds', '25-foot sports boat'), SPORT_25),
  // Shorter on the waterline and less close to the wind: the cruiser's shape scaled down, without its 40° row
  profile('petit-6m', L('Petit voilier de 6 m environ (générique)', 'Small sailing boat, about 6 m (generic)'), CRUISER_36.slice(1), 0.7)
];

/* ------------------------------------------------------------------ file parsing */

export type ParseResult = { ok: true; polar: Polar } | { ok: false; error: string };

const MAX_BOAT_KNOTS = 60;
const NUMBER = /^[+-]?(\d+([.,]\d+)?|[.,]\d+)$/;

function splitCells(line: string): string[] {
  const delimiter = line.includes('\t') ? /\t/ : line.includes(';') ? /;/ : line.includes(',') ? /,/ : /\s+/;
  const cells = line.trim().split(delimiter).map((c) => c.trim());
  while (cells.length > 1 && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

type Line = { n: number; raw: string };
export type Pair = { twa: number; kn: number };

/**
 * The polar files of racing software: one row a wind speed, then pairs of angle and boat speed, each
 * row with its own angles. Null when the lines are not of that kind. The order inside a pair is read
 * from the numbers: the angles are the ones that end beyond any boat speed. Angles listed at no speed
 * (the usual 0° row) are left out, so that the boat is not made to sail closer to the wind than its
 * first real angle.
 */
function parsePairs(lines: Line[], label: string): ParseResult | null {
  const rows = lines.map(({ n, raw }) => ({ n, v: splitCells(raw).map((c) => (NUMBER.test(c) ? Number(c.replace(',', '.')) : NaN)) })).filter((r) => Number.isFinite(r.v[0]));
  if (rows.length < 2 || !rows.every(({ v }) => v.length >= 5 && v.length % 2 === 1 && v.every(Number.isFinite))) return null;
  const last = (at: 1 | 2) => rows.every(({ v }) => v[v.length - 3 + at] > MAX_BOAT_KNOTS);
  const speedFirst = last(2);
  if (speedFirst === last(1)) return null;

  const fail = (error: string): ParseResult => ({ ok: false, error });
  const tws = rows.map((r) => r.v[0]);
  if (tws[0] < 0 || tws.some((v, i) => i > 0 && v <= tws[i - 1])) return fail(L('Les vitesses de vent (première colonne) doivent être strictement croissantes.', 'The wind speeds (first column) must be strictly increasing.'));
  const curves: Pair[][] = [];
  for (const { n, v } of rows) {
    const curve: Pair[] = [];
    for (let i = 1; i < v.length; i += 2) {
      const [twa, kn] = speedFirst ? [v[i + 1], v[i]] : [v[i], v[i + 1]];
      if (twa < 0 || twa > 180) return fail(L(`Ligne ${n} : angle ${twa}° hors de l’intervalle entre 0 et 180°.`, `Line ${n}: angle ${twa}° is outside the range 0 to 180°.`));
      if (kn < 0) return fail(L(`Ligne ${n} : vitesse négative (${kn}).`, `Line ${n}: negative speed (${kn}).`));
      if (kn > MAX_BOAT_KNOTS) return fail(L(`Ligne ${n} : vitesse invraisemblable (${kn} nœuds).`, `Line ${n}: unlikely speed (${kn} knots).`));
      if (curve.length && twa <= curve[curve.length - 1].twa) return fail(L(`Ligne ${n} : les angles doivent être strictement croissants.`, `Line ${n}: the angles must be strictly increasing.`));
      if (kn > 0 || curve.length) curve.push({ twa, kn });
    }
    if (!curve.length) return fail(L(`Ligne ${n} : aucune vitesse positive.`, `Line ${n}: no speed above zero.`));
    curves.push(curve);
  }
  return { ok: true, polar: { id: 'custom', label, tws, ...gridOf(curves) } };
}

/** One table for winds that each have their own angles (in ascending order). */
export function gridOf(curves: Pair[][]): Pick<Polar, 'twa' | 'speeds'> {
  const angles = new Set(curves.flatMap((c) => c.map((p) => p.twa)));
  // Past the last angle of a wind its speed follows a curve, which a straight line would overrun
  const ends = curves.map((c) => c[c.length - 1].twa);
  const from = Math.min(...ends);
  if (from >= RUNNING_FROM) for (let a = from + DEEP_STEP; a < Math.max(...ends); a += DEEP_STEP) angles.add(a);
  const twa = [...angles].sort((a, b) => a - b);
  return { twa, speeds: twa.map((a) => curves.map((c) => speedAt(c, a))) };
}

/** Along one wind's curve: nothing before its first angle; past the last one, as deep as a table goes. */
function speedAt(curve: Pair[], twa: number): number {
  const i = curve.findIndex((p) => p.twa >= twa);
  if (i < 0) return curve[curve.length - 1].kn * beyondLast(curve[curve.length - 1].twa, twa);
  const b = curve[i];
  if (b.twa === twa) return b.kn;
  if (i === 0) return 0;
  const a = curve[i - 1];
  return a.kn + ((b.kn - a.kn) * (twa - a.twa)) / (b.twa - a.twa);
}

/**
 * How many angles at the head of a table have no speed in any wind (the usual 0° row). Kept, they
 * would lend speeds between themselves and the first real angle, closer to the wind than the boat goes.
 */
function stillAngles(speeds: number[][]): number {
  const first = speeds.findIndex((r) => r.some((v) => v > 0));
  return Math.max(0, first);
}

/**
 * Reads a polar file: pairs of angle and speed (above), or a grid. In a grid, first row = wind speeds (the first cell, « TWA\TWS » or « twa/tws », is
 * ignored), first column = angles, with or without a degree sign. Cells are separated by tabs,
 * semicolons, commas or spaces; decimal commas are accepted unless commas are the separator. A title
 * above the « TWA » row and lines of best VMG are passed over, and so are angles at the head without any speed.
 */
export function parsePolar(text: string, label: string): ParseResult {
  const fail = (error: string): ParseResult => ({ ok: false, error });
  const all: Line[] = text
    .replace(/^﻿/, '')
    .split(/\r\n|\r|\n/)
    .map((raw, i) => ({ n: i + 1, raw }))
    .filter((l) => l.raw.trim() !== '');
  if (all.length === 0) return fail(L('Le fichier est vide.', 'The file is empty.'));
  const pairs = parsePairs(all, label);
  if (pairs) return pairs;
  const top = all.findIndex((l) => /^\s*twa\b/i.test(l.raw));
  const lines = all.slice(Math.max(0, top)).filter((l) => !/^\s*[a-z ]*vmg\b/i.test(l.raw));
  const commaSeparated = !/[\t;]/.test(lines[0].raw) && lines[0].raw.includes(',');
  const num = (c: string) => (NUMBER.test(c) && !(commaSeparated && c.includes(',')) ? Number(c.replace(',', '.')) : NaN);

  const header = splitCells(lines[0].raw);
  const tws: number[] = [];
  for (const c of header.slice(1)) {
    const v = num(c);
    if (!Number.isFinite(v) || v < 0) return fail(L(`Ligne ${lines[0].n} : « ${c} » n’est pas une vitesse de vent valide.`, `Line ${lines[0].n}: “${c}” is not a valid wind speed.`));
    tws.push(v);
  }
  if (tws.length < 2) return fail(L('Le tableau doit contenir au moins deux vitesses de vent (première ligne).', 'The table must have at least two wind speeds (first row).'));
  if (tws.some((v, i) => i > 0 && v <= tws[i - 1])) return fail(L('Les vitesses de vent (première ligne) doivent être strictement croissantes.', 'The wind speeds (first row) must be strictly increasing.'));

  const twa: number[] = [];
  const speeds: number[][] = [];
  for (const { n, raw } of lines.slice(1)) {
    const cells = splitCells(raw);
    if (cells.length !== tws.length + 1) return fail(L(`Ligne ${n} : ${cells.length} colonnes au lieu de ${tws.length + 1}.`, `Line ${n}: ${cells.length} columns instead of ${tws.length + 1}.`));
    const angle = num(cells[0].replace(/\s*°$/, ''));
    if (!Number.isFinite(angle)) return fail(L(`Ligne ${n} : « ${cells[0]} » n’est pas un angle de vent valide.`, `Line ${n}: “${cells[0]}” is not a valid wind angle.`));
    if (angle < 0 || angle > 180) return fail(L(`Ligne ${n} : angle ${angle}° hors de l’intervalle entre 0 et 180°.`, `Line ${n}: angle ${angle}° is outside the range 0 to 180°.`));
    const row: number[] = [];
    for (const c of cells.slice(1)) {
      const v = num(c);
      if (!Number.isFinite(v)) return fail(L(`Ligne ${n} : « ${c} » n’est pas un nombre.`, `Line ${n}: “${c}” is not a number.`));
      if (v < 0) return fail(L(`Ligne ${n} : vitesse négative (${c}).`, `Line ${n}: negative speed (${c}).`));
      if (v > MAX_BOAT_KNOTS) return fail(L(`Ligne ${n} : vitesse invraisemblable (${v} nœuds).`, `Line ${n}: unlikely speed (${v} knots).`));
      row.push(v);
    }
    twa.push(angle);
    speeds.push(row);
  }
  const tooFew = () => fail(L('Le tableau doit contenir au moins deux angles de vent (première colonne).', 'The table must have at least two wind angles (first column).'));
  if (twa.length < 2) return tooFew();
  if (twa.some((v, i) => i > 0 && v <= twa[i - 1])) return fail(L('Les angles (première colonne) doivent être strictement croissants.', 'The angles (first column) must be strictly increasing.'));
  if (!speeds.some((r) => r.some((v) => v > 0))) return fail(L('Le tableau ne contient aucune vitesse positive.', 'The table has no speed above zero.'));
  const still = stillAngles(speeds);
  if (twa.length - still < 2) return tooFew();
  return { ok: true, polar: { id: 'custom', label, twa: twa.slice(still), tws, speeds: speeds.slice(still) } };
}

/* ------------------------------------------------------------------ persisted choices */

export type CalcMode = 'fixed' | 'polar' | 'isochrone';

export interface PolarPrefs extends ProSettings {
  calc: CalcMode;
  /** A built-in id, the id of one of `boats`, or 'custom' for the imported file. */
  profile: string;
  /** Global safety factor applied to the polar, 0.6 to 1.1. */
  efficiency: number;
  /** Isochrone interval, minutes (30 to 180). */
  stepMin: number;
  custom: Polar | null;
  /** The sailor chose this boat; without it the profile is only the default one (see `boatChosen`). */
  chosen?: boolean;
  /** Boats chosen by model, latest first: kept whole, so that they need no network. */
  boats: Polar[];
  /** The user's cell edits: the full speeds grid of a profile id (built-in or 'custom'). */
  edits: Record<string, number[][]>;
  /** The speeds measured on recorded sails, while they are in use. */
  lived?: Lived;
}

/** The settings for professionals, persisted with the polar choices. */
export interface ProSettings {
  /** Extra factor near the wind (full at 60° or less), 0.6 to 1.1. */
  effUpwind: number;
  /** Extra factor downwind (full at 120° or more), 0.6 to 1.1. */
  effDownwind: number;
  /** Above this true wind speed (knots) the speed is multiplied by reefFactor; null = off. */
  reefTws: number | null;
  reefFactor: number;
  /** Smallest true wind angle the boat holds, degrees; null = the polar's own. */
  minTwa: number | null;
  /** Time lost per tack and per gybe, seconds. */
  tackLossS: number;
  gybeLossS: number;
  /** Under this speed made good (knots) the engine takes over; null = never. */
  motorBelowKn: number | null;
  motorKn: number;
  /** Speed made good under which the boat is considered becalmed, knots. */
  minAlongKn: number;
  /** Margin added to the duration for the ETA, percent. */
  marginPct: number;
}

/** What the speed calculation needs, and nothing else. */
export interface SailSettings extends Omit<ProSettings, 'marginPct'> {
  efficiency: number;
  /** The polar given with these settings already holds the speeds measured on recorded sails. */
  measured?: boolean;
}

export const DEFAULT_PRO: ProSettings = { effUpwind: 1, effDownwind: 1, reefTws: null, reefFactor: 0.8, minTwa: null, tackLossS: 60, gybeLossS: 30, motorBelowKn: null, motorKn: 5, minAlongKn: 0.2, marginPct: 0 };
export const DEFAULT_SAIL: SailSettings = { efficiency: DEFAULT_EFFICIENCY, effUpwind: 1, effDownwind: 1, reefTws: null, reefFactor: 0.8, minTwa: null, tackLossS: 60, gybeLossS: 30, motorBelowKn: null, motorKn: 5, minAlongKn: 0.2 };

export const POLAR_STORAGE_KEY = 'kornog.polar.v1';
export const STEP_CHOICES_MIN = [30, 60, 120, 180];

export const defaultPrefs = (): PolarPrefs => ({ calc: 'polar', profile: BUILTIN_POLARS[1].id, efficiency: DEFAULT_EFFICIENCY, stepMin: 60, custom: null, boats: [], edits: {}, ...DEFAULT_PRO });

interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isPolar(x: unknown): x is Polar {
  const p = x as Polar | null;
  return (
    !!p &&
    Array.isArray(p.twa) &&
    Array.isArray(p.tws) &&
    Array.isArray(p.speeds) &&
    p.twa.length >= 2 &&
    p.tws.length >= 2 &&
    p.speeds.length === p.twa.length &&
    p.speeds.every((r) => Array.isArray(r) && r.length === p.tws.length && r.every((v) => typeof v === 'number' && Number.isFinite(v))) &&
    [...p.twa, ...p.tws].every((v) => typeof v === 'number' && Number.isFinite(v))
  );
}

function defaultStorage(): KeyValueStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function loadPolarPrefs(storage: KeyValueStorage | undefined = defaultStorage()): PolarPrefs {
  const base = defaultPrefs();
  try {
    const raw = storage?.getItem(POLAR_STORAGE_KEY);
    if (!raw) return base;
    const s = JSON.parse(raw) as Partial<PolarPrefs>;
    const kept = isPolar(s.custom) ? s.custom : null;
    // A boat imported when its row of zeros was still taken for an angle
    const still = kept && kept.twa.length - stillAngles(kept.speeds) >= 2 ? stillAngles(kept.speeds) : 0;
    const custom = kept ? { ...kept, id: 'custom', label: String(kept.label ?? L('Polaire importée', 'Imported polar')), twa: kept.twa.slice(still), speeds: kept.speeds.slice(still) } : null;
    const boats = (Array.isArray(s.boats) ? s.boats : []).filter((b) => isPolar(b) && typeof b.id === 'string' && b.id.startsWith(MODEL_PREFIX) && typeof b.label === 'string').slice(0, MAX_BOATS);
    const known = (id: string) => (id === 'custom' ? custom : (BUILTIN_POLARS.find((p) => p.id === id) ?? boats.find((p) => p.id === id)));
    const knownProfile = typeof s.profile === 'string' && !!known(s.profile);
    const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
    const opt = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);
    const edits: Record<string, number[][]> = {};
    const rawEdits = (s.edits ?? {}) as Record<string, unknown>;
    for (const [id, stored] of Object.entries(rawEdits)) {
      const ref = known(id);
      const grid = id === 'custom' && kept && sameShape(kept, stored) ? stored.slice(still) : stored;
      if (ref && sameShape(ref, grid)) edits[id] = grid.map((r) => r.slice());
    }
    const stood = (s.lived?.before ?? {}) as Partial<Lived['before']>;
    const crew = { efficiency: clampEfficiency(Number(stood.efficiency)), effUpwind: num(stood.effUpwind, MIN_EFFICIENCY, MAX_EFFICIENCY, 1), effDownwind: num(stood.effDownwind, MIN_EFFICIENCY, MAX_EFFICIENCY, 1), reefTws: opt(stood.reefTws, 10, 60), reefFactor: num(stood.reefFactor, 0.3, 1, base.reefFactor) };
    const cells = s.lived ? readLived(s.lived) : null;
    const lived = cells ? { ...cells, before: crew } : null;
    const prefs: PolarPrefs = {
      calc: s.calc === 'fixed' || s.calc === 'polar' || s.calc === 'isochrone' ? s.calc : base.calc,
      profile: knownProfile ? (s.profile as string) : base.profile,
      efficiency: clampEfficiency(typeof s.efficiency === 'number' ? s.efficiency : base.efficiency),
      stepMin: STEP_CHOICES_MIN.includes(Number(s.stepMin)) ? Number(s.stepMin) : base.stepMin,
      custom,
      boats,
      edits,
      effUpwind: num(s.effUpwind, MIN_EFFICIENCY, MAX_EFFICIENCY, base.effUpwind),
      effDownwind: num(s.effDownwind, MIN_EFFICIENCY, MAX_EFFICIENCY, base.effDownwind),
      reefTws: s.reefTws === null ? null : opt(s.reefTws, 10, 60),
      reefFactor: num(s.reefFactor, 0.3, 1, base.reefFactor),
      minTwa: s.minTwa === null ? null : opt(s.minTwa, 20, 90),
      tackLossS: num(s.tackLossS, 0, 600, base.tackLossS),
      gybeLossS: num(s.gybeLossS, 0, 600, base.gybeLossS),
      motorBelowKn: s.motorBelowKn === null ? null : opt(s.motorBelowKn, 0.5, 15),
      motorKn: num(s.motorKn, 1, 30, base.motorKn),
      minAlongKn: num(s.minAlongKn, 0.05, 2, base.minAlongKn),
      marginPct: num(s.marginPct, 0, 50, base.marginPct),
      ...(s.chosen === true && knownProfile ? { chosen: true } : {}),
      ...(lived ? { lived } : {})
    };
    // Unreadable, or measured on another boat: never left at the whole polar it was standing on
    if (s.lived && !(lived && livedOn(prefs))) return { ...withoutLived(prefs), ...crew };
    return prefs;
  } catch {
    return base;
  }
}

export function savePolarPrefs(prefs: PolarPrefs, storage: KeyValueStorage | undefined = defaultStorage()): void {
  try {
    storage?.setItem(POLAR_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // storage full or blocked: the choice simply is not kept
  }
}

/** The chosen profile as shipped or imported, without the user's cell edits. */
export function profilePolar(prefs: PolarPrefs): Polar {
  if (prefs.profile === 'custom' && prefs.custom) return prefs.custom;
  return BUILTIN_POLARS.find((p) => p.id === prefs.profile) ?? prefs.boats?.find((p) => p.id === prefs.profile) ?? BUILTIN_POLARS[1];
}

export function polarOrigin(prefs: PolarPrefs): PolarOrigin {
  const { id } = profilePolar(prefs);
  return id === 'custom' ? 'imported' : id.startsWith(MODEL_PREFIX) ? 'model' : 'generic';
}

/** The boats one may go back to without looking for them: chosen by model, then imported, then generic. */
export function knownBoats(prefs: PolarPrefs): Polar[] {
  return [...(prefs.boats ?? []), ...(prefs.custom ? [prefs.custom] : []), ...BUILTIN_POLARS];
}

const MAX_BOATS = 5;

/** Whether the sailor chose the boat the times are for: a default nobody chose must not be named to others. */
export const boatChosen = (p: PolarPrefs): boolean => !!p.chosen || p.profile !== BUILTIN_POLARS[1].id || !!p.edits[p.profile] || !!p.lived;

/** Prefs with this boat as « my boat ». One chosen by model goes on top of the last ones. */
export function chooseBoat(from: PolarPrefs, polar: Polar): PolarPrefs {
  // What was measured on one boat says nothing of another
  const prefs = polar.id === from.profile ? from : withoutLived(from);
  if (!polar.id.startsWith(MODEL_PREFIX)) return { ...prefs, profile: polar.id, chosen: true };
  const boats = [polar, ...(prefs.boats ?? []).filter((b) => b.id !== polar.id)].slice(0, MAX_BOATS);
  const edits = Object.fromEntries(Object.entries(prefs.edits).filter(([id]) => !id.startsWith(MODEL_PREFIX) || boats.some((b) => b.id === id)));
  return { ...prefs, profile: polar.id, chosen: true, boats, edits };
}

function sameShape(polar: Polar, grid: unknown): grid is number[][] {
  return Array.isArray(grid) && grid.length === polar.twa.length && grid.every((r) => Array.isArray(r) && r.length === polar.tws.length && r.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_BOAT_KNOTS));
}

/** The polar every calculation uses: the table below, at the speeds measured on recorded sails when they are in use. */
export function resolvePolar(prefs: PolarPrefs): Polar {
  const table = tablePolar(prefs);
  return prefs.lived && livedOn(prefs) ? livedPolar(table, prefs.lived, (twa, tws, crew) => totalEfficiency(twa, tws, { ...sailSettings(prefs), ...crew })) : table;
}

/** The profile with the user's cell edits, if any: what the table shows and what the sails are measured against. */
export function tablePolar(prefs: PolarPrefs): Polar {
  const base = profilePolar(prefs);
  const grid = prefs.edits?.[prefs.profile];
  if (!sameShape(base, grid)) return base;
  return { ...base, label: L(`${base.label} (modifiée)`, `${base.label} (edited)`), speeds: grid.map((r) => r.slice()) };
}

export function isEdited(prefs: PolarPrefs): boolean {
  return sameShape(profilePolar(prefs), prefs.edits?.[prefs.profile]);
}

/** Prefs with one polar cell changed (stored per profile); the same object when the value is refused. */
export function setPolarCell(prefs: PolarPrefs, current: Polar, row: number, col: number, kn: number): PolarPrefs {
  if (!Number.isFinite(kn) || kn < 0 || kn > MAX_BOAT_KNOTS || !current.speeds[row] || current.speeds[row][col] === undefined) return prefs;
  const grid = current.speeds.map((r) => r.slice());
  grid[row][col] = Math.round(kn * 100) / 100;
  return { ...prefs, edits: { ...prefs.edits, [prefs.profile]: grid } };
}

/** Back to the profile as shipped or imported. */
export function resetPolarEdits(prefs: PolarPrefs): PolarPrefs {
  const { [prefs.profile]: _dropped, ...rest } = prefs.edits ?? {};
  return { ...prefs, edits: rest };
}

export function sailSettings(prefs: PolarPrefs): SailSettings {
  const { effUpwind, effDownwind, reefTws, reefFactor, minTwa, tackLossS, gybeLossS, motorBelowKn, motorKn, minAlongKn, efficiency } = prefs;
  return { efficiency, effUpwind, effDownwind, reefTws, reefFactor, minTwa, tackLossS, gybeLossS, motorBelowKn, motorKn, minAlongKn, ...(livedOn(prefs) ? { measured: true } : {}) };
}

/* ------------------------------------------------------------------ pro settings applied */

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
const unit = (x: number) => Math.min(1, Math.max(0, x));

/** Upwind / downwind efficiency at a wind angle: neutral abeam, full at 60° and below or 120° and above. */
export function sideFactor(twa: number, s: SailSettings): number {
  const a = foldAngle(twa);
  return a < 90 ? lerp(1, s.effUpwind, unit((90 - a) / 30)) : lerp(1, s.effDownwind, unit((a - 90) / 30));
}

/** Total efficiency at a wind angle and speed: global x upwind/downwind x reef rule. */
export function totalEfficiency(twa: number, twsKn: number, s: SailSettings): number {
  const reef = s.reefTws !== null && twsKn > s.reefTws ? s.reefFactor : 1;
  return clampEfficiency(s.efficiency) * sideFactor(twa, s) * reef;
}

/**
 * The polar with a wider no-go zone: angles under `minTwa` are dropped and a row at `minTwa`
 * (interpolated from the table) becomes the new edge. A limit already wider than the table's own
 * leaves it unchanged: speeds are never invented below the smallest angle.
 */
export function adjustPolar(polar: Polar, minTwa: number | null): Polar {
  if (minTwa === null || minTwa <= polar.twa[0]) return polar;
  const edge = polar.tws.map((_, j) => {
    const { i, f } = locate(polar.twa, minTwa);
    return polar.speeds[i][j] + (polar.speeds[i + 1][j] - polar.speeds[i][j]) * f;
  });
  const keep = polar.twa.map((a, i) => ({ a, i })).filter(({ a }) => a > minTwa);
  if (keep.length === 0) return { ...polar, twa: [minTwa], speeds: [edge] };
  return { ...polar, twa: [minTwa, ...keep.map((k) => k.a)], speeds: [edge, ...keep.map((k) => polar.speeds[k.i])] };
}

/** Speed on one heading (no zig-zag) with the pro settings; the engine replaces it when too slow. */
export function directSpeed(polar: Polar, twa: number, twsKn: number, s: SailSettings): { kn: number; motor: boolean } {
  const kn = polarSpeed(polar, twa, twsKn) * totalEfficiency(twa, twsKn, s);
  if (s.motorBelowKn !== null && kn < s.motorBelowKn && s.motorKn > 0) return { kn: s.motorKn, motor: true };
  return { kn, motor: false };
}

/** Speed along a leg (tacking or gybing where it pays) with the pro settings and the engine rule. */
export function sailSpeed(polar: Polar, twa: number, twsKn: number, s: SailSettings): LegSpeed {
  const ls = legSpeedRaw(polar, twa, twsKn, totalEfficiency(twa, twsKn, s));
  if (s.motorBelowKn !== null && ls.alongKn < s.motorBelowKn && s.motorKn > 0) return { boatKn: s.motorKn, alongKn: s.motorKn, mode: 'direct', motor: true };
  return ls;
}

/** ETA with the safety margin added to the duration. */
export function withMargin(departureMs: number, etaMs: number, marginPct: number): number {
  return departureMs + (etaMs - departureMs) * (1 + Math.max(0, marginPct) / 100);
}
