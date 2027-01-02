/**
 * Tides computed in the browser. Near a French gauge they come from its harmonic constants, in
 * heights above chart datum. Elsewhere they are read from the model's sea level, which has two
 * traps: each hourly value is the mean of the hour that follows (30 min early if read as is), and
 * its zero is not the local mean level.
 *
 * Checked against published 2026 values (Shom, via maree.info): coefficient within 4 points on the
 * whole year; times and heights over one week in 26 ports, see TidePort.minutes.
 */
import { L } from '../i18n';
import { TIDE_PORTS, type TidePort } from './tide-ports';
import { TIDE_PORTS_MORE } from './tide-ports-more';
import { tideExtremes, type TideExtreme } from './turning-points';

type Values = (number | null)[];
const HOUR = 3600;
const RAD = Math.PI / 180;

// ---------------------------------------------------------------------------------------------
// Harmonic prediction

/** Speeds of T (hour angle of the mean sun), s, h, p, p' and a constant, degrees. */
type Argument = [number, number, number, number, number, number];
const ARGUMENTS: Record<string, Argument> = {
  M2: [2, -2, 2, 0, 0, 0],
  S2: [2, 0, 0, 0, 0, 0],
  N2: [2, -3, 2, 1, 0, 0],
  K2: [2, 0, 2, 0, 0, 0],
  '2N2': [2, -4, 2, 2, 0, 0],
  NU2: [2, -3, 4, -1, 0, 0],
  MU2: [2, -4, 4, 0, 0, 0],
  L2: [2, -1, 2, -1, 0, 180],
  T2: [2, 0, -1, 0, 1, 0],
  R2: [2, 0, 1, 0, -1, 180],
  LAMBDA2: [2, -1, 0, 1, 0, 180],
  EP2: [2, -5, 4, 1, 0, 0],
  MKS2: [2, -2, 4, 0, 0, 0],
  K1: [1, 0, 1, 0, 0, -90],
  O1: [1, -2, 1, 0, 0, 90],
  P1: [1, 0, -1, 0, 0, 90],
  Q1: [1, -3, 1, 1, 0, 90],
  S1: [1, 0, 0, 0, 0, 0],
  M3: [3, -3, 3, 0, 0, 0],
  M4: [4, -4, 4, 0, 0, 0],
  MS4: [4, -2, 2, 0, 0, 0],
  MN4: [4, -5, 4, 1, 0, 0],
  S4: [4, 0, 0, 0, 0, 0],
  N4: [4, -6, 4, 2, 0, 0],
  M6: [6, -6, 6, 0, 0, 0],
  M8: [8, -8, 8, 0, 0, 0],
  SA: [0, 0, 1, 0, 0, 0],
  SSA: [0, 0, 2, 0, 0, 0],
  MM: [0, 1, 0, -1, 0, 0],
  MF: [0, 2, 0, 0, 0, 0]
};

/** Nodal factor and phase (degrees) over the 18.6-year cycle; N and p in radians. */
function nodal(name: string, N: number, p: number): [number, number] {
  const f = 1 - 0.037 * Math.cos(N);
  const u = -2.1 * Math.sin(N);
  const k2 = (): [number, number] => [1.024 + 0.286 * Math.cos(N) + 0.008 * Math.cos(2 * N), -17.7 * Math.sin(N) + 0.7 * Math.sin(2 * N)];
  switch (name) {
    case 'M2':
    case 'N2':
    case '2N2':
    case 'NU2':
    case 'MU2':
    case 'LAMBDA2':
    case 'EP2':
    case 'MS4':
      return [f, u];
    case 'M3':
      return [f ** 1.5, 1.5 * u];
    case 'M4':
    case 'MN4':
    case 'N4':
      return [f ** 2, 2 * u];
    case 'M6':
      return [f ** 3, 3 * u];
    case 'M8':
      return [f ** 4, 4 * u];
    case 'K2':
      return k2();
    case 'MKS2':
      return [f * k2()[0], u + k2()[1]];
    case 'L2': {
      const x = 1 - 0.2505 * Math.cos(2 * p) - 0.1102 * Math.cos(2 * p - N) - 0.0156 * Math.cos(2 * p - 2 * N) - 0.037 * Math.cos(N);
      const y = -0.2505 * Math.sin(2 * p) - 0.1102 * Math.sin(2 * p - N) - 0.0156 * Math.sin(2 * p - 2 * N) - 0.037 * Math.sin(N);
      return [Math.hypot(x, y), Math.atan2(y, x) / RAD];
    }
    case 'K1':
      return [1.006 + 0.115 * Math.cos(N) - 0.009 * Math.cos(2 * N), -8.9 * Math.sin(N) + 0.7 * Math.sin(2 * N)];
    case 'O1':
    case 'Q1':
      return [1.009 + 0.187 * Math.cos(N) - 0.015 * Math.cos(2 * N), 10.8 * Math.sin(N) - 1.3 * Math.sin(2 * N)];
    case 'MM':
      return [1 - 0.13 * Math.cos(N), 0];
    case 'MF':
      return [1.043 + 0.414 * Math.cos(N), -23.7 * Math.sin(N) + 2.7 * Math.sin(2 * N)];
    default:
      return [1, 0];
  }
}

interface Term {
  name: string;
  amplitude: number;
  phase: number;
  argument: Argument;
}
const parsed = new Map<string, Term[]>();
function terms(port: TidePort): Term[] {
  let list = parsed.get(port.name);
  if (!list) {
    list = port.harmonics.split(',').map((part) => {
      const [name, mm, phase] = part.split(' ');
      return { name, amplitude: Number(mm) / 1000, phase: Number(phase), argument: ARGUMENTS[name] };
    });
    parsed.set(port.name, list);
  }
  return list;
}

function sumTerms(list: Term[], t: number): number {
  const c = (t - 946_728_000) / 86_400 / 36_525;
  const s = 218.3164477 + 481_267.88123421 * c;
  const h = 280.46646 + 36_000.76983 * c;
  const p = 83.3532465 + 4069.0137287 * c;
  const N = 125.04452 - 1934.136261 * c;
  const p1 = 282.93735 + 1.71946 * c;
  const T = ((t % 86_400) / HOUR) * 15 + 180;
  let sum = 0;
  for (const { name, amplitude, phase, argument: a } of list) {
    const [f, u] = nodal(name, N * RAD, p * RAD);
    sum += f * amplitude * Math.cos((a[0] * T + a[1] * s + a[2] * h + a[3] * p + a[4] * p1 + a[5] + u - phase) * RAD);
  }
  return sum;
}

/** Predicted tide above mean sea level, metres. */
export const tidalLevel = (port: TidePort, t: number): number => sumTerms(terms(port), t);

const STEP = 600;

/** Turning points of a smooth function in [from, to). */
function turningPoints(level: (t: number) => number, from: number, to: number): TideExtreme[] {
  const out: TideExtreme[] = [];
  let a = level(from - STEP);
  let b = level(from);
  for (let t = from; t < to + STEP; t += STEP) {
    const c = level(t + STEP);
    if ((b > a && b >= c) || (b < a && b <= c)) {
      const offset = (0.5 * (a - c)) / (a - 2 * b + c);
      const at = Math.round(t + offset * STEP);
      if (at >= from && at < to) out.push({ kind: b > a ? 'high' : 'low', t: at, h: b - 0.25 * (a - c) * offset });
    }
    a = b;
    b = c;
  }
  return out;
}

/** High and low waters of a port, heights above chart datum. */
export function portExtremes(port: TidePort, from: number, to: number): TideExtreme[] {
  return turningPoints((t) => tidalLevel(port, t), from, to).map((e) => ({ ...e, h: e.h + port.meanLevel }));
}

// ---------------------------------------------------------------------------------------------
// Coefficient

/** Half of 6.10 m, the mean equinoctial spring range at Brest: the unit of the coefficient. */
const BREST_UNIT_M = 3.05;
const BREST = TIDE_PORTS.find((p) => p.name === 'Brest')!;
/** The coefficient counts the semi-diurnal tide only. */
const BREST_SEMI = terms(BREST).filter((x) => x.argument[0] === 2);

/** Coefficients of the high waters of Brest in [from, to). */
export function brestCoefficients(from: number, to: number): { t: number; value: number }[] {
  return turningPoints((t) => sumTerms(BREST_SEMI, t), from, to)
    .filter((e) => e.kind === 'high')
    .map((e) => ({ t: e.t, value: Math.round((e.h / BREST_UNIT_M) * 100) }));
}

const M2_DEG_PER_HOUR = 28.984;
const M2_PERIOD_H = 360 / M2_DEG_PER_HOUR;
const m2Phase = (port: TidePort) => terms(port).find((x) => x.name === 'M2')!.phase;

/** How long after Brest the same tide reaches a port, seconds: about -1 h at Saint-Jean-de-Luz, +8 h at Dunkerque. */
function lagAfterBrest(port: TidePort): number {
  const h = (m2Phase(port) - m2Phase(BREST)) / M2_DEG_PER_HOUR;
  return (h < -2 ? h + M2_PERIOD_H : h) * HOUR;
}

/** Beyond this from the last French gauge, a coefficient means nothing. */
const COEFFICIENT_KM = 60;

/** Coefficient of a high water at a place; null away from the French Channel and Atlantic coast. */
export function coefficientAt(lat: number, lon: number, highWater: number): number | null {
  const { port, km } = closest(lat, lon);
  if (km > COEFFICIENT_KM) return null;
  const atBrest = highWater - lagAfterBrest(port);
  const near = brestCoefficients(atBrest - 7 * HOUR, atBrest + 7 * HOUR);
  if (!near.length) return null;
  return near.reduce((a, b) => (Math.abs(b.t - atBrest) < Math.abs(a.t - atBrest) ? b : a)).value;
}

// ---------------------------------------------------------------------------------------------
// Which tide for a place

function distanceKm(lat: number, lon: number, port: TidePort): number {
  const y = (lat - port.lat) * 111.2;
  const x = (lon - port.lon) * 111.2 * Math.cos(((lat + port.lat) / 2) * RAD);
  return Math.hypot(x, y);
}

function closest(lat: number, lon: number): { port: TidePort; km: number } {
  return TIDE_PORTS.map((port) => ({ port, km: distanceKm(lat, lon, port) })).reduce((a, b) => (b.km < a.km ? b : a));
}

const PORT_KM = 15;

export function nearestPort(lat: number, lon: number): { port: TidePort; km: number } | null {
  const near = closest(lat, lon);
  return near.km <= PORT_KM ? near : null;
}

/**
 * The port whose tide is shown for a place. A verified one in reach always wins; the others only fill
 * the places that had the model alone. Passages over a sill keep to the verified ones (nearestPort).
 */
export function shownPort(lat: number, lon: number): { port: TidePort; km: number } | null {
  const verified = nearestPort(lat, lon);
  if (verified) return verified;
  const near = TIDE_PORTS_MORE.map((port) => ({ port, km: distanceKm(lat, lon, port) })).reduce((a, b) => (b.km < a.km ? b : a));
  return near.km <= PORT_KM ? near : null;
}

/** Rough range of a large tide at a port, metres: twice the sum of its four main waves. */
const springRange = (port: TidePort) => 2 * terms(port).reduce((sum, x) => (['M2', 'S2', 'K1', 'O1'].includes(x.name) ? sum + x.amplitude : sum), 0);

/** Waters whose tide lags far behind the open coast: neither the gauge nor the model holds there. */
const ENCLOSED: { south: number; west: number; north: number; east: number; why: string }[] = [
  { south: 47.556, west: -2.985, north: 47.68, east: -2.68, why: L('Dans le golfe du Morbihan et la rivière d’Auray, la pleine mer arrive bien plus tard que sur la côte et la marée y est plus faible.', 'In the Gulf of Morbihan and the Auray river, high water comes much later than on the coast and the tide is weaker.') },
  { south: 48.42, west: -2.06, north: 48.617, east: -1.9, why: L('Dans la Rance, le niveau dépend des manœuvres du barrage.', 'In the Rance, the level depends on how the tidal barrage is operated.') }
];

export function enclosedWater(lat: number, lon: number): string | null {
  return ENCLOSED.find((b) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east)?.why ?? null;
}

/** Waters the swell hardly enters, though their tide is that of the coast. Boxes drawn short of the open shore. */
const SHELTERED: { south: number; west: number; north: number; east: number }[] = [
  // Roads of Brest, from the narrows eastwards
  { south: 48.27, west: -4.535, north: 48.43, east: -4.2 },
  // Arcachon basin, east of the Cap Ferret
  { south: 44.64, west: -1.235, north: 44.79, east: -1.0 },
  // Lagoons of Thau and Berre
  { south: 43.385, west: 3.53, north: 43.46, east: 3.67 },
  { south: 43.39, west: 4.98, north: 43.56, east: 5.25 }
];

/**
 * The cells of the wave model are kilometres wide: on these waters it answers with the sea outside,
 * 2 m in the roads of Brest. Null where it can be read as it is.
 */
export function wavesOutside(lat: number, lon: number): string | null {
  const inside = enclosedWater(lat, lon) || SHELTERED.some((b) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east);
  return inside ? L('Vagues au large : la houle n’entre guère ici, et Kornog n’a pas de prévision du clapot. Vos limites comptent la mer du large.', 'Waves outside: the swell hardly comes in here, and Kornog has no forecast of the chop. Your limits count the sea outside.') : null;
}

export type PlaceTides =
  /** From a gauge's constants: metres above chart datum (lowest astronomical tide if `port.computed`). */
  | { kind: 'port'; port: TidePort; km: number; extremes: TideExtreme[]; level: Values; small: boolean }
  /** From the model: metres above the mean of the series. */
  | { kind: 'model'; extremes: TideExtreme[]; level: Values; small: boolean }
  | { kind: 'none'; why: string | null };

const isNumber = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** Under this range over the period, wind and pressure move the sea as much as the tide does. */
const SMALL_RANGE_M = 0.5;

/**
 * `series` is the model's sea level on `time`; the level returned is on the same hours. `ports` is
 * `nearestPort` wherever a height is turned into chain or water under the keel.
 */
export function placeTides(lat: number, lon: number, time: number[], series: Values | null, from: number, to: number, ports = shownPort): PlaceTides {
  const why = enclosedWater(lat, lon);
  if (why) return { kind: 'none', why };
  const near = ports(lat, lon);
  if (near) {
    const { port, km } = near;
    return { kind: 'port', port, km, extremes: portExtremes(port, from, to), level: time.map((t) => tidalLevel(port, t) + port.meanLevel), small: springRange(port) < SMALL_RANGE_M };
  }
  const known = (series ?? []).filter(isNumber);
  if (!series || !known.length) return { kind: 'none', why: null };
  const mean = known.reduce((a, b) => a + b, 0) / known.length;
  const centred = series.map((v) => (isNumber(v) ? v - mean : null));
  const extremes = tideExtremes(time.map((t) => t + HOUR / 2), centred).filter((e) => e.t >= from && e.t < to);
  // On the hour: halfway between the means of the hour before and of the hour after
  const level = centred.map((v, i) => {
    const before = i > 0 ? centred[i - 1] : null;
    return v === null || before === null ? null : (v + before) / 2;
  });
  return { kind: 'model', extremes, level, small: Math.max(...known) - Math.min(...known) < SMALL_RANGE_M };
}
