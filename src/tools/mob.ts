/**
 * Man overboard: the place marked, and the way back to it. Pure functions; the screen is in
 * mob-ui.ts. The place marked never moves by itself: it may be being read out on the radio.
 */
import { KN_PER_MS } from '../data/units';
import { L, LOCALE } from '../i18n';
import { parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';
import { bearing, haversine, KM_PER_NM } from './geo';
import { angleDiff } from './nav-math';
import type { Fix, Motion } from './position';

export const MOB_KEY = 'kornog.mob.v1';
/** A position older than this is not that of the press. */
export const FRESH_MS = 15_000;
/** Past this age, where the person was from the last position helps nobody. */
export const LOST_MS = 120_000;
/** Once the boat may have moved this far since its last position, direction and distance are unknown. */
const DRIFT_M = 40;
/** A wider error than this is told as a warning: the position may come from the phone network. */
export const COARSE_M = 50;
/** The speed counted when it is not known: 8 knots, m/s. */
const CRUISE_MS = 8 / KN_PER_MS;

/**
 * How long a position stands for where the boat is, ms: ten seconds at 8 knots. Never under 5 s, the
 * GPS of a phone skips a beat; never over 15 s, a stopped boat may have started its engine since.
 */
export const freshFor = (ms: number | null): number => Math.min(15, Math.max(5, DRIFT_M / (ms ?? CRUISE_MS))) * 1000;

export interface MarkedFix {
  lat: number;
  lon: number;
  /** Time of the fix, ms. */
  t: number;
  /** Metres. */
  accuracy: number;
}

export interface MobState {
  /** When the press began, ms. */
  atMs: number;
  /** The place marked; null while no position at all is known. */
  fix: MarkedFix | null;
  /** The place was not read at the moment of the press. */
  stale: boolean;
  /** The first position received after an old one was marked, when it is closer in time to the press. */
  after: MarkedFix | null;
}

const place = (f: Fix | MarkedFix): MarkedFix => ({ lat: f.lat, lon: f.lon, t: f.t, accuracy: f.accuracy });

export function markMob(pressMs: number, held: Fix | null): MobState {
  return { atMs: pressMs, fix: held ? place(held) : null, stale: !held || pressMs - held.t > FRESH_MS, after: null };
}

/** A position received while someone is overboard. */
export function withFix(m: MobState, f: Fix): MobState {
  if (!m.fix) return { ...m, fix: place(f) };
  if (!m.stale || m.after || f.t <= m.atMs || m.fix.t >= m.atMs) return m;
  return f.t - m.atMs < m.atMs - m.fix.t ? { ...m, after: place(f) } : m;
}

/** Mark the first position received after the press instead of the old one. */
export const takeAfter = (m: MobState): MobState => (m.after ? { ...m, fix: m.after, after: null } : m);

export interface MobReadout {
  /** Bearing to the place marked, degrees true. */
  bearing: number | null;
  distM: number | null;
  /** Same, from the course over ground: positive to starboard. Null when the course is not known. */
  relative: number | null;
  /** The place is closer than the error of the GPS: a bearing would be a guess. */
  near: boolean;
  /** The error of a coarse position could turn the arrow by more than 30 degrees: no direction, no distance. */
  coarse: boolean;
  fixAgeMs: number | null;
  /** The last position is no longer the present one: nothing above is known. */
  silent: boolean;
  /** The way back as it was at that last position. */
  last: { bearing: number; distM: number } | null;
}

export function mobReadout(m: MobState, live: { fix: Fix | null; motion: Motion | null }, nowMs: number): MobReadout {
  const age = live.fix ? Math.max(0, nowMs - live.fix.t) : null;
  const knots = live.motion?.sogKt ?? null;
  const silent = age === null || age > freshFor(knots === null ? null : knots / KN_PER_MS);
  const out: MobReadout = { bearing: null, distM: null, relative: null, near: false, coarse: false, fixAgeMs: age, silent, last: null };
  if (!m.fix || !live.fix || age === null || age > LOST_MS) return out;
  const distM = haversine(live.fix, m.fix) * 1000;
  const errorM = Math.max(live.fix.accuracy, m.fix.accuracy);
  if (errorM > COARSE_M && distM < 2 * errorM) return { ...out, coarse: !silent };
  const near = distM <= errorM;
  const to = near ? null : bearing(live.fix, m.fix);
  if (silent) return to === null ? out : { ...out, last: { bearing: to, distM } };
  const cog = live.motion?.moving ? live.motion.cogDeg : null;
  return { ...out, distM, near, bearing: to, relative: to !== null && cog !== null ? angleDiff(cog, to) : null };
}

/* ------------------------------------------------------------------ figures */

/** Whole degrees and minutes to two decimals (18 m), in hundredths of a minute so that 59,999′ carries over. */
export function degMin(v: number): { deg: number; min: number } {
  const hundredths = Math.round(Math.abs(v) * 6000);
  return { deg: Math.floor(hundredths / 6000), min: (hundredths % 6000) / 100 };
}

/** Minutes with two decimals: « 21,60 ». */
export const minutesText = (min: number, decimal: string): string => min.toFixed(2).padStart(5, '0').replace('.', decimal);

/** « 48° 21,60′ N » and « 004° 36,00′ O ». */
export function formatDm(lat: number, lon: number): { lat: string; lon: string } {
  const one = (v: number, digits: number, side: string) => {
    const { deg, min } = degMin(v);
    return `${String(deg).padStart(digits, '0')}° ${minutesText(min, L(',', '.'))}′ ${side}`;
  };
  return { lat: one(lat, 2, lat < 0 ? 'S' : 'N'), lon: one(lon, 3, lon < 0 ? L('O', 'W') : 'E') };
}

/** « 03:12 », « 1:03:12 ». */
export function sinceText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(s / 3600);
  return `${hours ? `${hours}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

/** « 40 s », « 4 min », « 2 h 05 ». */
export function ageText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}\u00a0s`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min}\u00a0min` : `${Math.floor(min / 60)}\u00a0h\u00a0${String(min % 60).padStart(2, '0')}`;
}

const miles = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Metres within half a mile, miles farther away. */
export function distanceText(m: number): string {
  const nm = m / 1000 / KM_PER_NM;
  if (nm >= 0.5) return `${miles.format(nm)} NM`;
  return `${m < 100 ? Math.round(m) : Math.round(m / 10) * 10} m`;
}

/* ------------------------------------------------------------------ kept on the device */

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function readFix(v: unknown): MarkedFix | null {
  const f = v as MarkedFix | null;
  return f && num(f.lat) && num(f.lon) && num(f.t) && num(f.accuracy) ? place(f) : null;
}

export function loadMob(storage: KeyValueStorage | undefined = safeStorage()): MobState | null {
  try {
    const v = parseStoredObject(storage?.getItem(MOB_KEY));
    return num(v.atMs) ? { atMs: v.atMs, fix: readFix(v.fix), stale: v.stale === true, after: readFix(v.after) } : null;
  } catch {
    return null;
  }
}

/** False when it could not be written: a reload would then lose the place. */
export function saveMob(m: MobState | null, storage: KeyValueStorage | undefined = safeStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(MOB_KEY, m ? JSON.stringify(m) : '');
    return true;
  } catch {
    return false;
  }
}
