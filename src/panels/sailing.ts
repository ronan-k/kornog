/**
 * Sailing reading of the marine data: tide turning points and a day-by-day sea bulletin
 * (wind and gusts with Beaufort force, sea, swell). Pure functions, so they are unit-tested
 * apart from the charts.
 */
import { beaufort } from '../data/units';

export interface TideExtreme {
  kind: 'high' | 'low';
  /** Unix seconds, refined between the hourly samples. */
  t: number;
  /** Height above mean sea level, metres. */
  h: number;
}

/**
 * High and low waters from an hourly sea level series. A turning point is refined with the
 * parabola through it and its two neighbours, which places it within minutes of the hour grid.
 */
export function tideExtremes(time: number[], level: (number | null)[]): TideExtreme[] {
  const out: TideExtreme[] = [];
  for (let i = 1; i < level.length - 1; i++) {
    const a = level[i - 1];
    const b = level[i];
    const c = level[i + 1];
    if (a === null || b === null || c === null) continue;
    const high = b > a && b >= c;
    const low = b < a && b <= c;
    if (!high && !low) continue;
    const denom = a - 2 * b + c;
    const offset = denom === 0 ? 0 : Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom));
    const step = time[i + 1] - time[i];
    out.push({ kind: high ? 'high' : 'low', t: Math.round(time[i] + offset * step), h: b - 0.25 * (a - c) * offset });
  }
  return out;
}

export interface SeaDay {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  /** Mean wind range over the day, m/s. */
  windMin: number | null;
  windMax: number | null;
  gustMax: number | null;
  /** Prevailing wind direction (where it comes from), degrees, vector mean. */
  windFrom: number | null;
  /** Beaufort force of the strongest mean wind. */
  force: number | null;
  waveMax: number | null;
  swellMax: number | null;
  swellPeriod: number | null;
  swellFrom: number | null;
}

export interface SeaSeries {
  time: number[];
  wind: (number | null)[];
  windDir: (number | null)[];
  gusts: (number | null)[];
  wave: (number | null)[];
  swell: (number | null)[];
  swellPeriod: (number | null)[];
  swellDir: (number | null)[];
}

/** Force from which French coastal forecasts issue a special bulletin (BMS côte). */
export const BMS_FORCE = 7;

function localDay(t: number, offsetSeconds: number): string {
  return new Date((t + offsetSeconds) * 1000).toISOString().slice(0, 10);
}

function meanDirection(dirs: number[], weights: number[]): number | null {
  let x = 0;
  let y = 0;
  dirs.forEach((d, i) => {
    const r = (d * Math.PI) / 180;
    x += Math.sin(r) * weights[i];
    y += Math.cos(r) * weights[i];
  });
  if (x === 0 && y === 0) return null;
  return ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
}

/** One line per local day; days with no data at all are left out. */
export function seaBulletin(s: SeaSeries, offsetSeconds: number): SeaDay[] {
  const groups = new Map<string, number[]>();
  s.time.forEach((t, i) => {
    const d = localDay(t, offsetSeconds);
    (groups.get(d) ?? groups.set(d, []).get(d)!).push(i);
  });
  const nums = (arr: (number | null)[], idx: number[]) => idx.map((i) => arr[i]).filter((v): v is number => typeof v === 'number');
  const max = (v: number[]) => (v.length ? Math.max(...v) : null);
  const days: SeaDay[] = [];
  for (const [day, idx] of groups) {
    const wind = nums(s.wind, idx);
    const withDir = idx.filter((i) => typeof s.wind[i] === 'number' && typeof s.windDir[i] === 'number');
    const swellIdx = idx.filter((i) => typeof s.swell[i] === 'number');
    const biggestSwell = swellIdx.length ? swellIdx.reduce((a, b) => ((s.swell[b] as number) > (s.swell[a] as number) ? b : a)) : null;
    const row: SeaDay = {
      day,
      windMin: wind.length ? Math.min(...wind) : null,
      windMax: max(wind),
      gustMax: max(nums(s.gusts, idx)),
      windFrom: withDir.length ? meanDirection(withDir.map((i) => s.windDir[i] as number), withDir.map((i) => s.wind[i] as number)) : null,
      force: wind.length ? beaufort(Math.max(...wind)) : null,
      waveMax: max(nums(s.wave, idx)),
      swellMax: max(nums(s.swell, idx)),
      swellPeriod: biggestSwell === null ? null : (s.swellPeriod[biggestSwell] ?? null),
      swellFrom: biggestSwell === null ? null : (s.swellDir[biggestSwell] ?? null)
    };
    if (row.windMax !== null || row.waveMax !== null || row.swellMax !== null) days.push(row);
  }
  return days;
}

/** Angle between the boat's heading and where the wind comes from, 0 (head to wind) to 180 (dead downwind). */
export function trueWindAngle(heading: number, windFrom: number): number {
  const d = (((windFrom - heading) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
}

export type PointOfSail = 'debout' | 'pres' | 'travers' | 'largue' | 'arriere';

export const POINT_OF_SAIL_LABEL: Record<PointOfSail, string> = {
  debout: 'face au vent',
  pres: 'au près',
  travers: 'au travers',
  largue: 'au largue',
  arriere: 'vent arrière'
};

/** Usual French points of sail; below about 40° a sailing boat cannot hold the course and must tack. */
export function pointOfSail(twa: number): PointOfSail {
  if (twa < 40) return 'debout';
  if (twa < 70) return 'pres';
  if (twa < 110) return 'travers';
  if (twa < 150) return 'largue';
  return 'arriere';
}
