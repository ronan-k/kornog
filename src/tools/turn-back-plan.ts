/**
 * What « Rentrer avant » needs around the calculation: the forecast along the way back, the way home
 * by water, and the words of the answer.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { KN_PER_MS, type UnitPrefs } from '../data/units';
import { ageText } from './fix-words';
import { clockText } from './nav-events';
import { haversine, KM_PER_NM, type LatLon } from './geo';
import { fetchRouteHourly } from './route';
import { windText } from './route-wind';
import { CurrentGrid, fetchCurrentGrid, type CurrentFn } from './routing/current';
import { findTileSource } from './routing/land-tiles';
import { WaterRouter } from './routing/water-router';
import { alongRouteGust, alongRouteWind, planGrid, seriesFromBlock, type HourlySeries, type WindFn } from './routing/wind';
import { after, length, type TurnBackResult } from './turn-back';

const MIN = 60_000;
const HOUR = 60 * MIN;

export interface TurnBackGoal {
  home: LatLon & { name: string };
  kind: 'sunset' | 'time';
  deadlineMs: number;
  marginMin: number;
  /** Clock of home. */
  tz: string;
}

/* ------------------------------------------------------------------ words */

const SOON_MS = 15 * MIN;

export interface Words {
  line: string;
  detail: string;
  tone: 'plain' | 'watch' | 'unknown';
  /** How pressing: each step up is announced once. 1: too much wind, 2: soon, 3: now, 4: past. */
  stage?: number;
}

/** What the wind of the way back is told with. */
export interface WindFrame {
  units: UnitPrefs;
  /** `chosen`: the sailor set them; else the default ones, and said to be. */
  limits: { windKn: number; gustKn: number; chosen: boolean };
}

export function turnBackWords(g: TurnBackGoal, r: TurnBackResult, now: number, frame?: WindFrame): Words {
  const w = hourWords(g, r, now);
  if (!frame || 'message' in r || !r.blow) return w;
  const { windKn, gustKn, gustGap } = r.blow;
  const { units, limits } = frame;
  const gusts = gustKn === null ? L('rafales inconnues', 'gusts unknown') : L(`rafales ${windText(gustKn, units)}${gustGap ? ' ou plus' : ''}`, `gusts ${windText(gustKn, units)}${gustGap ? ' or more' : ''}`);
  const figures = `${windText(windKn, units)}, ${gusts}`;
  // Half a knot: what is shown equal to the limit is not above it
  if (windKn <= limits.windKn + 0.5 && (gustKn ?? 0) <= limits.gustKn + 0.5) return { ...w, detail: `${w.detail} ${L(`Vent au retour : ${figures}.`, `Wind on the way back: ${figures}.`)}` };
  const strong = L(`Vent fort au retour : ${figures}, au-dessus ${limits.chosen ? 'de vos limites' : 'des limites par défaut'}.`, `Strong wind on the way back: ${figures}, above ${limits.chosen ? 'your limits' : 'the default limits'}.`);
  // « Head back now » comes before anything
  return { ...w, tone: 'watch', stage: Math.max(1, w.stage ?? 0), detail: (w.stage ?? 0) >= 3 ? `${w.detail} ${strong}` : `${strong} ${w.detail}` };
}

function hourWords(g: TurnBackGoal, r: TurnBackResult, now: number): Words {
  const at = (ms: number) => clockText(ms, now, g.tz);
  const deadline = g.kind === 'sunset' ? L(`le coucher du soleil (${at(g.deadlineMs)})`, `sunset (${at(g.deadlineMs)})`) : at(g.deadlineMs);
  if (r.ok) {
    const limit = at(r.limitMs);
    if (now >= r.limitMs) return { line: L(`L’heure du demi-tour est passée (${limit})`, `The time to turn back is past (${limit})`), detail: L('Rentrez maintenant : le calcul reprend à la prochaine position.', 'Head back now: the calculation resumes with the next position.'), tone: 'watch', stage: 4 };
    if (now >= r.leaveMs) return { line: L('Demi-tour maintenant : la marge est entamée', 'Turn back now: you are using the margin'), detail: L(`Dernière limite, sans marge : ${limit}, pour rentrer avant ${deadline}.`, `Last limit, without margin: ${limit}, to be back before ${deadline}.`), tone: 'watch', stage: 3 };
    return {
      line: L(`Demi-tour au plus tard à ${at(r.leaveMs)}, dans ${ageText(r.leaveMs - now)}`, `Turn back by ${at(r.leaveMs)}, in ${ageText(r.leaveMs - now)}`),
      detail: L(`Retour à ${at(r.etaMs)}, ${g.marginMin} min de marge avant ${deadline}. Sans marge : ${limit}.`, `Back at ${at(r.etaMs)}, ${g.marginMin} min of margin before ${deadline}. Without margin: ${limit}.`),
      ...(r.leaveMs - now <= SOON_MS ? { tone: 'watch', stage: 2 } : { tone: 'plain' })
    };
  }
  if (r.kind === 'margin') {
    const left = Math.max(0, Math.round((g.deadlineMs - r.etaMs) / MIN));
    return { line: L(`Demi-tour maintenant : retour prévu à ${at(r.etaMs)}`, `Turn back now: back around ${at(r.etaMs)}`), detail: L(`${left} min de marge au lieu de ${g.marginMin} avant ${deadline}.`, `${left} min of margin instead of ${g.marginMin} before ${deadline}.`), tone: 'watch', stage: 3 };
  }
  if ('message' in r) return { line: L('Demi-tour non calculé', 'Turn-back time not computed'), detail: r.message, tone: 'unknown' };
  return { line: L(`Trop tard pour ${deadline}`, `Too late for ${deadline}`), detail: L(`En rentrant maintenant : retour prévu à ${at(r.etaMs)}.`, `Heading back now: back around ${at(r.etaMs)}.`), tone: 'watch', stage: 4 };
}

/* ------------------------------------------------------------------ way home by water */

export interface WayHome {
  points: LatLon[];
  /** False when the coast could not be read: the straight line may cross land. */
  checked: boolean;
}

const COAST_TIMEOUT_MS = 20_000;

/** The way home around the coast, by the router of the route tool; the straight line when it has no answer. */
export function createWayHome(ctx: AppContext): (points: LatLon[]) => Promise<WayHome> {
  let router: WaterRouter | null = null;
  return async (points) => {
    router ??= new WaterRouter();
    const mine = router;
    const timer = setTimeout(() => {
      mine.destroy();
      router = null;
    }, COAST_TIMEOUT_MS);
    try {
      const a = await mine.solve(points, await findTileSource(ctx.map));
      if (a.ok) return { points: a.path.map((p) => ({ lat: p.lat, lon: p.lon })), checked: !a.unknown };
    } catch {
      // no coastline: said beside the answer
    } finally {
      clearTimeout(timer);
    }
    return { points, checked: false };
  };
}

/* ------------------------------------------------------------------ forecast along the line */

const SAMPLE_KM = 15;
const MAX_SAMPLES = 8;
/** A forecast taken this close is that of the place, for models of 1 to 10 km. */
const NEAR_KM = 12;
const HELD_MS = 45 * MIN;

export interface LineForecast {
  wind: WindFn;
  /** By the distance along the line, knots. */
  gust: (distKm: number, tMs: number) => number | null;
  current: CurrentFn | null;
  fetchedAt: number;
  stale: boolean;
}

interface Held {
  places: LatLon[];
  series: (HourlySeries | undefined)[];
  current: CurrentFn | null;
  at: number;
  toMs: number;
  fetchedAt: number;
  stale: boolean;
}

const wrap = (p: LatLon): LatLon => ({ lat: p.lat, lon: ((((p.lon + 180) % 360) + 360) % 360) - 180 });

/**
 * Wind and current along a line. The boat moves all the time: what was fetched serves while it is near
 * enough, and past its age too when the network is gone, as long as it covers the line and the hours.
 */
export function createLineForecast(ctx: AppContext): (line: LatLon[], toMs: number, now: number) => Promise<LineForecast> {
  let held: Held | null = null;
  return async (line, toMs, now) => {
    const km = length(line);
    const n = km < 1 ? 1 : Math.min(MAX_SAMPLES, Math.max(2, Math.ceil(km / SAMPLE_KM) + 1));
    const samples = Array.from({ length: n }, (_, i) => {
      const distKm = n === 1 ? 0 : (km * i) / (n - 1);
      return { distKm, place: wrap(after(line, distKm)[0]) };
    });
    const nearest = (h: Held, p: LatLon) => h.places.reduce((best, q, i) => (haversine(p, q) < haversine(p, h.places[best]) ? i : best), 0);
    const reach = Math.max(NEAR_KM, km / Math.max(1, n - 1) / 2);
    const covers = (h: Held) => h.toMs >= toMs && samples.every((s) => haversine(s.place, h.places[nearest(h, s.place)]) <= reach);
    const fetchLine = async (): Promise<Held> => {
      const places = samples.map((s) => s.place);
      const r = await fetchRouteHourly(ctx.client, places, now, toMs, now);
      const lons = places.map((p) => p.lon);
      const lats = places.map((p) => p.lat);
      // The grid of currents does not go round the 180th meridian: no current there, and it is said
      const across = Math.max(...lons) - Math.min(...lons) > 180;
      const grid = across ? null : await fetchCurrentGrid(ctx.client, planGrid({ lat: Math.min(...lats), lon: Math.min(...lons) }, { lat: Math.max(...lats), lon: Math.max(...lons) }, 9), now, toMs, now);
      const field = grid && new CurrentGrid(grid);
      return { places, series: r.blocks.map((b) => seriesFromBlock(b, KN_PER_MS)), current: field ? (p, t) => field.at(p, t) : null, at: now, toMs, fetchedAt: r.fetchedAt, stale: r.stale };
    };
    const known = held && covers(held) ? held : null;
    let h = known;
    let offline = false;
    if (!h || now - h.at > HELD_MS) {
      try {
        h = held = await fetchLine();
      } catch (e) {
        if (!known) throw e;
        h = known;
        offline = true;
      }
    }
    const { series, current, fetchedAt } = h;
    const along = samples.map((s) => series[nearest(h, s.place)]);
    return { wind: alongRouteWind(samples, along), gust: alongRouteGust(samples, along), current, fetchedAt, stale: h.stale || offline };
  };
}

/** How far the boat can be by the deadline, km: no forecast is needed beyond. */
export const reachKm = (speedKn: number, ms: number): number => (Math.max(0, speedKn) * KM_PER_NM * Math.max(0, ms)) / HOUR;
