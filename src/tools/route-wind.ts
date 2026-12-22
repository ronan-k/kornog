/**
 * Winds of the route tools, computed in knots and shown in the user's unit. Boat speeds, currents
 * and the polar settings stay in knots, as polars are written.
 */
import { beaufort, convert, DEFAULT_UNITS, formatNumber, formatValue, KN_PER_MS, toBase, unitLabel, type UnitPrefs } from '../data/units';
import { clampMaxWind, MAX_MAX_WIND_KN } from './routing/departures';

export const windNumber = (kn: number, units: UnitPrefs) => formatNumber(kn / KN_PER_MS, 'speed', units);
export const windUnit = (units: UnitPrefs) => unitLabel('speed', units);
export const windText = (kn: number, units: UnitPrefs) => formatValue(kn / KN_PER_MS, 'speed', units);
/** In a sentence: « 25 nœuds » rather than « 25 nd ». */
export const windWords = (kn: number, units: UnitPrefs) => (units.speed === 'kt' ? `${windNumber(kn, units)} nœuds` : windText(kn, units));

const BFT: UnitPrefs = { ...DEFAULT_UNITS, speed: 'bft' };
/** Top of a Beaufort force, knots. */
const forceTop = (force: number) => (force >= 12 ? MAX_MAX_WIND_KN : toBase(force + 1, 'speed', BFT) * KN_PER_MS - 0.01);

/** The accepted wind (kept in knots) as the number shown in its field. */
export const limitShown = (kn: number, units: UnitPrefs) => Math.round(convert(kn / KN_PER_MS, 'speed', units));
/** The limit really applied: a force accepted is accepted up to its top. */
export const limitInForce = (kn: number, units: UnitPrefs) => (units.speed === 'bft' ? forceTop(beaufort(kn / KN_PER_MS)) : kn);
/** Knots to keep for a number typed in the user's unit. */
export function limitFromInput(value: number, units: UnitPrefs): number {
  if (units.speed === 'kt') return clampMaxWind(value);
  return clampMaxWind(units.speed === 'bft' ? Math.floor(forceTop(Math.round(value))) : toBase(value, 'speed', units) * KN_PER_MS);
}
