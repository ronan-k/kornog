/**
 * Man overboard: the place marked, and the way back to it. Pure functions; the screen is in
 * mob-ui.ts. The place marked never moves by itself: it may be being read out on the radio.
 */
import { L, LOCALE } from '../i18n';
import { parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';
import { bearing, haversine, KM_PER_NM } from './geo';
import { angleDiff } from './nav-math';
import type { Fix, Motion } from './position';

export const MOB_KEY = 'kornog.mob.v1';
/** A position older than this is not where the boat is now. */
export const FRESH_MS = 15_000;
/** Past this age the boat has gone too far for its last position to give a way back. */
export const LOST_MS = 120_000;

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
  fixAgeMs: number | null;
  /** The last position is no longer the present one. */
  silent: boolean;
}

export function mobReadout(m: MobState, live: { fix: Fix | null; motion: Motion | null }, nowMs: number): MobReadout {
  const age = live.fix ? Math.max(0, nowMs - live.fix.t) : null;
  const silent = age === null || age > FRESH_MS;
  const out: MobReadout = { bearing: null, distM: null, relative: null, near: false, fixAgeMs: age, silent };
  if (!m.fix || !live.fix || age === null || age > LOST_MS) return out;
  out.distM = haversine(live.fix, m.fix) * 1000;
  out.near = out.distM <= Math.max(live.fix.accuracy, m.fix.accuracy);
  if (out.near) return out;
  out.bearing = bearing(live.fix, m.fix);
  const cog = live.motion?.moving ? live.motion.cogDeg : null;
  if (!silent && cog !== null) out.relative = angleDiff(cog, out.bearing);
  return out;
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
