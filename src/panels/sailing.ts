/**
 * Sailing reading of the marine data: tide turning points and a day-by-day sea bulletin
 * (wind and gusts with Beaufort force, sea, swell). Pure functions, so they are unit-tested
 * apart from the charts.
 */
import { L } from '../i18n';
import { dayKey, type DayZone } from '../data/day';
import { beaufort, compass } from '../data/units';
import { dayWind } from './day-outlook';

export { tideExtremes, type TideExtreme } from '../data/turning-points';

export interface SeaDay {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  /** Mean wind range over the daylight, m/s, and its strongest gust. */
  windMin: number | null;
  windMax: number | null;
  gustDay: number | null;
  /** Strongest gust of the night when notably stronger than by day, else null. */
  gustNight: number | null;
  /** Where the wind of the daylight comes from, degrees: several when it shifts. */
  windDirs: number[];
  /** Beaufort force of the strongest mean wind by day. */
  forceDay: number | null;
  /** Strongest gust and force from midnight to midnight: a warning never leaves the night out. */
  gustMax: number | null;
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

/**
 * One line per local day; days with no data at all are left out.
 * `zone` is the place's IANA zone (or a fixed UTC offset in seconds when that is all there is).
 * `daylight` tells the hours that speak for the day's wind; every hour does without it.
 */
export function seaBulletin(s: SeaSeries, zone: DayZone, fallbackOffsetSeconds = 0, daylight: (t: number) => boolean = () => true): SeaDay[] {
  const groups = new Map<string, number[]>();
  s.time.forEach((t, i) => {
    const d = dayKey(t, zone, fallbackOffsetSeconds);
    (groups.get(d) ?? groups.set(d, []).get(d)!).push(i);
  });
  const nums = (arr: (number | null)[], idx: number[]) => idx.map((i) => arr[i]).filter((v): v is number => typeof v === 'number');
  const max = (v: number[]) => (v.length ? Math.max(...v) : null);
  const days: SeaDay[] = [];
  for (const [day, idx] of groups) {
    const wind = nums(s.wind, idx);
    const blow = dayWind(idx.map((i) => ({ wind: s.wind[i] ?? null, gust: s.gusts[i] ?? null, dir: s.windDir[i] ?? null, day: daylight(s.time[i]) })))!;
    const swellIdx = idx.filter((i) => typeof s.swell[i] === 'number');
    const biggestSwell = swellIdx.length ? swellIdx.reduce((a, b) => ((s.swell[b] as number) > (s.swell[a] as number) ? b : a)) : null;
    const row: SeaDay = {
      day,
      windMin: blow.wind?.[0] ?? null,
      windMax: blow.wind?.[1] ?? null,
      gustDay: blow.gust,
      gustNight: blow.nightGust,
      windDirs: blow.dirs,
      forceDay: blow.wind ? beaufort(blow.wind[1]) : null,
      gustMax: max(nums(s.gusts, idx)),
      force: wind.length ? beaufort(Math.max(...wind)) : null,
      waveMax: max(nums(s.wave, idx)),
      swellMax: max(nums(s.swell, idx)),
      swellPeriod: biggestSwell === null ? null : (s.swellPeriod[biggestSwell] ?? null),
      swellFrom: biggestSwell === null ? null : (s.swellDir[biggestSwell] ?? null)
    };
    if (row.force !== null || row.waveMax !== null || row.swellMax !== null) days.push(row);
  }
  return days;
}

/**
 * The bulletin's one-line verdict. It never says "no force 7" about days whose wind is unknown:
 * a missing wind forecast must not read as a calm one.
 */
export type BulletinVerdict =
  | { kind: 'strong'; days: string[]; unknown: string[] }
  | { kind: 'calm' }
  | { kind: 'partial'; unknown: string[] }
  | { kind: 'no-wind' };

export function bulletinVerdict(days: SeaDay[]): BulletinVerdict {
  const strong = days.filter((x) => (x.force ?? 0) >= BMS_FORCE).map((x) => x.day);
  const unknown = days.filter((x) => x.force === null).map((x) => x.day);
  if (strong.length) return { kind: 'strong', days: strong, unknown };
  if (unknown.length === days.length) return { kind: 'no-wind' };
  if (unknown.length) return { kind: 'partial', unknown };
  return { kind: 'calm' };
}

/** Mean wind from which a gust alone is worth force 7: 28 kt. */
const STRONG_GUST = 14.4;

export interface BulletinFormat {
  speed: (ms: number) => string;
  /** « mar. 22 » from YYYY-MM-DD. */
  day: (day: string) => string;
}

/**
 * The bulletin in words. The mean wind alone would reassure: the strongest gust is always told, or
 * said to be unknown.
 */
export function bulletinText(days: SeaDay[], f: BulletinFormat): string {
  const list = (ds: string[]) => L(`${ds.length === 1 ? 'le' : 'les'} ${ds.map(f.day).join(', ')}`, `on ${ds.map(f.day).join(', ')}`);
  const v = bulletinVerdict(days);
  const windiest = days.reduce<SeaDay | null>((a, b) => (b.gustMax !== null && (a === null || b.gustMax > (a.gustMax as number)) ? b : a), null);
  const gusts = windiest ? L(`rafales jusqu’à ${f.speed(windiest.gustMax as number)} (${f.day(windiest.day)})`, `gusts up to ${f.speed(windiest.gustMax as number)} (${f.day(windiest.day)})`) : L('rafales inconnues', 'gusts unknown');
  const unknown = v.kind === 'strong' || v.kind === 'partial' ? v.unknown : [];
  const unknownText = unknown.length ? L(` Vent inconnu ${list(unknown)}.`, ` Wind unknown ${list(unknown)}.`) : '';
  if (v.kind === 'no-wind') return L(`Prévision de vent indisponible : impossible de dire si la force ${BMS_FORCE} sera atteinte.`, `Wind forecast unavailable: no way to tell whether force ${BMS_FORCE} will be reached.`);
  if (v.kind === 'strong') return L(`Force ${BMS_FORCE} ou plus prévue ${list(v.days)} : seuil des bulletins météo spéciaux côtiers. R${gusts.slice(1)}.${unknownText}`, `Force ${BMS_FORCE} or more forecast ${list(v.days)}: the level at which France issues special coastal warnings (BMS). G${gusts.slice(1)}.${unknownText}`);
  if (windiest && (windiest.gustMax as number) >= STRONG_GUST) return L(`R${gusts.slice(1)}, alors que le vent moyen reste sous la force ${BMS_FORCE}.${unknownText}`, `G${gusts.slice(1)}, although the mean wind stays below force ${BMS_FORCE}.${unknownText}`);
  return L(`Pas de force ${BMS_FORCE} prévue en vent moyen${v.kind === 'partial' ? ' les jours où le vent est connu' : ''} ; ${gusts}.${unknownText}`, `No force ${BMS_FORCE} forecast in the mean wind${v.kind === 'partial' ? ' on the days when the wind is known' : ''}; ${gusts}.${unknownText}`);
}

/** « d’O », « de NO » */
export function fromCompass(degrees: number): string {
  const c = compass(degrees);
  return L(/^[OE]/.test(c) ? `d’${c}` : `de ${c}`, `from ${c}`);
}

/** Angle between the boat's heading and where the wind comes from, 0 (head to wind) to 180 (dead downwind). */
export function trueWindAngle(heading: number, windFrom: number): number {
  const d = (((windFrom - heading) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
}

export type PointOfSail = 'debout' | 'pres' | 'travers' | 'largue' | 'arriere';

export const POINT_OF_SAIL_LABEL: Record<PointOfSail, string> = {
  debout: L('face au vent', 'head to wind'),
  pres: L('au près', 'upwind'),
  travers: L('au travers', 'beam reach'),
  largue: L('au largue', 'broad reach'),
  arriere: L('vent arrière', 'running')
};

/** Usual French points of sail; below about 40° a sailing boat cannot hold the course and must tack. */
export function pointOfSail(twa: number): PointOfSail {
  if (twa < 40) return 'debout';
  if (twa < 70) return 'pres';
  if (twa < 110) return 'travers';
  if (twa < 150) return 'largue';
  return 'arriere';
}
