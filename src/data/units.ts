/** Unit kinds and conversions. Values always travel in SI-ish base units and are converted only for display. */
import { L, LOCALE } from '../i18n';

export type UnitKind =
  | 'temperature' // °C
  | 'speed' // m/s
  | 'pressure' // hPa
  | 'precipitation' // mm (or mm/h)
  | 'length' // m (heights, cloud base, freezing level, visibility)
  | 'waveHeight' // m
  | 'percent'
  | 'energy' // J/kg
  | 'concentration' // µg/m³
  | 'index' // dimensionless
  | 'period' // s
  | 'direction' // degrees
  | 'snow' // m of snow depth
  | 'snowfall' // cm of fresh snow
  | 'radiation' // W/m²
  | 'pollen'; // grains/m³

export interface UnitPrefs {
  temperature: 'C' | 'F';
  speed: 'kmh' | 'ms' | 'kt' | 'bft' | 'mph';
  pressure: 'hPa' | 'inHg' | 'mmHg';
  precipitation: 'mm' | 'in';
  length: 'm' | 'ft';
}

/** Knots per metre per second (1 kn = 1852 m/h). */
export const KN_PER_MS = 3600 / 1852;

export const DEFAULT_UNITS: UnitPrefs = { temperature: 'C', speed: 'kt', pressure: 'hPa', precipitation: 'mm', length: 'm' };

const BEAUFORT_LIMITS = [0.5, 1.6, 3.4, 5.5, 8, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];

export function beaufort(ms: number): number {
  const i = BEAUFORT_LIMITS.findIndex((limit) => ms < limit);
  return i === -1 ? 12 : i;
}

export function convert(value: number, kind: UnitKind, prefs: UnitPrefs): number {
  switch (kind) {
    case 'temperature':
      return prefs.temperature === 'F' ? (value * 9) / 5 + 32 : value;
    case 'speed':
      switch (prefs.speed) {
        case 'kmh':
          return value * 3.6;
        case 'kt':
          return value * KN_PER_MS;
        case 'mph':
          return value * 2.236936;
        case 'bft':
          return beaufort(value);
        default:
          return value;
      }
    case 'pressure':
      if (prefs.pressure === 'inHg') return value * 0.0295299830714;
      if (prefs.pressure === 'mmHg') return value * 0.750061683;
      return value;
    case 'precipitation':
      return prefs.precipitation === 'in' ? value / 25.4 : value;
    case 'length':
    case 'waveHeight':
    case 'snow':
      return prefs.length === 'ft' ? value * 3.28084 : value;
    case 'snowfall':
      return prefs.precipitation === 'in' ? value / 2.54 : value;
    default:
      return value;
  }
}

/** Inverse of convert for continuous units (used to place legend stops typed in user units). */
export function toBase(value: number, kind: UnitKind, prefs: UnitPrefs): number {
  switch (kind) {
    case 'temperature':
      return prefs.temperature === 'F' ? ((value - 32) * 5) / 9 : value;
    case 'speed':
      switch (prefs.speed) {
        case 'kmh':
          return value / 3.6;
        case 'kt':
          return value / KN_PER_MS;
        case 'mph':
          return value / 2.236936;
        case 'bft':
          return BEAUFORT_LIMITS[Math.max(0, Math.min(11, Math.round(value) - 1))] ?? 0;
        default:
          return value;
      }
    case 'pressure':
      if (prefs.pressure === 'inHg') return value / 0.0295299830714;
      if (prefs.pressure === 'mmHg') return value / 0.750061683;
      return value;
    case 'precipitation':
      return prefs.precipitation === 'in' ? value * 25.4 : value;
    case 'length':
    case 'waveHeight':
    case 'snow':
      return prefs.length === 'ft' ? value / 3.28084 : value;
    case 'snowfall':
      return prefs.precipitation === 'in' ? value * 2.54 : value;
    default:
      return value;
  }
}

export function unitLabel(kind: UnitKind, prefs: UnitPrefs, rate = false): string {
  switch (kind) {
    case 'temperature':
      return prefs.temperature === 'F' ? '°F' : '°C';
    case 'speed':
      return { kmh: 'km/h', ms: 'm/s', kt: L('nd', 'kn'), bft: 'Bft', mph: 'mph' }[prefs.speed];
    case 'pressure':
      return prefs.pressure;
    case 'precipitation':
      return (prefs.precipitation === 'in' ? 'in' : 'mm') + (rate ? '/h' : '');
    case 'length':
    case 'waveHeight':
      return prefs.length === 'ft' ? 'ft' : 'm';
    case 'snow':
      return prefs.length === 'ft' ? 'ft' : 'm';
    case 'percent':
      return '%';
    case 'energy':
      return 'J/kg';
    case 'concentration':
      return 'µg/m³';
    case 'period':
      return 's';
    case 'snowfall':
      return (prefs.precipitation === 'in' ? 'in' : 'cm') + (rate ? '/h' : '');
    case 'radiation':
      return 'W/m²';
    case 'pollen':
      return 'grains/m³';
    case 'direction':
      return '°';
    default:
      return '';
  }
}

function decimalsFor(kind: UnitKind, prefs: UnitPrefs, value: number): number {
  const abs = Math.abs(value);
  switch (kind) {
    case 'temperature':
      return 0;
    case 'speed':
      return prefs.speed === 'ms' && abs < 10 ? 1 : 0;
    case 'pressure':
      return prefs.pressure === 'inHg' ? 2 : 0;
    case 'precipitation':
      return prefs.precipitation === 'in' ? 2 : abs < 10 ? 1 : 0;
    case 'waveHeight':
      return 1;
    case 'snow':
      return 2;
    case 'snowfall':
      return abs < 10 ? 1 : 0;
    case 'period':
      return 0;
    case 'concentration':
      return abs < 10 ? 1 : 0;
    default:
      return 0;
  }
}

/** English writes 1013 hPa, not 1,013: groups only from five digits. */
export const GROUPING: Intl.NumberFormatOptions = L({}, { useGrouping: 'min2' } as Intl.NumberFormatOptions);

const nf = new Map<number, Intl.NumberFormat>();
function numberFormat(decimals: number): Intl.NumberFormat {
  let f = nf.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, ...GROUPING });
    nf.set(decimals, f);
  }
  return f;
}

/** Number only, converted and rounded for the user's units, in the language's formatting. */
export function formatNumber(value: number, kind: UnitKind, prefs: UnitPrefs): string {
  const v = convert(value, kind, prefs);
  const s = numberFormat(decimalsFor(kind, prefs, v)).format(v);
  // Avoid "-0" and "-0,0": a tide 2 cm below the datum rounds to zero, not to a negative zero
  return /^[-−]0([,.]0*)?$/.test(s) ? s.replace(/^[-−]/, '') : s;
}

/** Converted value with its unit, e.g. "44 km/h". */
export function formatValue(value: number | null | undefined, kind: UnitKind, prefs: UnitPrefs, rate = false): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const unit = unitLabel(kind, prefs, rate);
  const n = formatNumber(value, kind, prefs);
  if (kind === 'temperature' || kind === 'direction' || kind === 'percent') return `${n}${unit}`;
  return unit ? `${n} ${unit}` : n;
}

const COMPASS = L(
  ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'],
  ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
);

/** 16-point compass label for a direction in degrees ("from" direction for wind). */
export function compass(degrees: number): string {
  const i = Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS[i];
}

const COMPASS_WORDS = L(
  ['nord', 'nord-nord-est', 'nord-est', 'est-nord-est', 'est', 'est-sud-est', 'sud-est', 'sud-sud-est', 'sud', 'sud-sud-ouest', 'sud-ouest', 'ouest-sud-ouest', 'ouest', 'ouest-nord-ouest', 'nord-ouest', 'nord-nord-ouest'],
  ['north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast', 'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest']
);
/** Where the wind comes from, in a sentence: « d’ouest », « du nord-est ». */
export function windFromText(degrees: number): string {
  const word = COMPASS_WORDS[Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16];
  return L(/^[eo]/.test(word) ? `d’${word}` : `du ${word}`, `from the ${word}`);
}

/** Wind speed (m/s) and meteorological direction (degrees the wind blows from) from u/v components. */
export function windFromUV(u: number, v: number): { speed: number; direction: number } {
  const speed = Math.hypot(u, v);
  const direction = (((Math.atan2(-u, -v) * 180) / Math.PI) % 360 + 360) % 360;
  return { speed, direction };
}
