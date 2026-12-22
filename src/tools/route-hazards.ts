/**
 * What a route passes too close to: charted dangers, and cardinal marks left on the wrong side. The
 * source is OpenStreetMap (src/layers/marks), which is incomplete: nothing found never means a safe
 * route, and every wording here says so. Not judged: depths, the side of lateral marks (it depends on
 * the channel and its direction), the true extent of a danger mapped as an area (its centre is read).
 */
import type { Cardinal, Mark, MarkKind } from '../layers/marks/marks';
import { markStore, type MarkBox, type MarkStore } from '../layers/marks/store';
import { bearing, destination, haversine, KM_PER_NM, rad, type LatLon } from './geo';
import { cellKm, gridXY, pointOf, type LandGrid } from './routing/land-grid';

/** Nearest a route may pass to a danger: 0.15 NM, metres. */
export const DANGER_M = 0.15 * KM_PER_NM * 1000;
/** How far behind a cardinal its danger is taken to lie: 0.3 NM, metres. Further, real passages between two shoals would be reported. */
export const CARDINAL_REACH_M = 0.3 * KM_PER_NM * 1000;
/** Nearest a route may pass to a cardinal on any side, metres. */
const MARK_CLOSE_M = 60;
/** A leg is taken as straight on this length, km. */
const CHUNK_KM = 5;
/** Step of the search for the wrong side of a cardinal, metres. */
const STEP_M = 20;
const M_PER_DEG = 111_195;

/**
 * danger: a rock, wreck, obstruction or isolated danger too close. wrong-side: over the ground a
 * cardinal warns about. mark-close: nearly on the mark itself, whatever the side.
 */
export type HazardWhy = 'danger' | 'wrong-side' | 'mark-close';

export interface RouteHazard {
  why: HazardWhy;
  mark: Mark;
  /** Distance from the mark to the route where it is closest (for `wrong-side`: on that side), metres. */
  distanceM: number;
  /** The leg, by the index of the point it leaves from. */
  leg: number;
  /** The place on the route. */
  at: LatLon;
  /** Distance along the route to that place, km. */
  alongKm: number;
}

export interface HazardReport {
  hazards: RouteHazard[];
  /** Some files could not be read: those waters are not checked. */
  unread: boolean;
  /** Part of the route is outside the waters the files cover. */
  outside: boolean;
}

const DANGERS: ReadonlySet<MarkKind> = new Set<MarkKind>(['rock', 'wreck', 'obstruction', 'isolated']);
/** Bearing from a cardinal to its danger, degrees. */
const DANGER_BEARING: Record<Cardinal, number> = { north: 180, south: 0, east: 270, west: 90 };
const isCardinal = (kind: MarkKind): kind is Cardinal => kind in DANGER_BEARING;

interface Flat {
  /** Metres east and north of a mark. */
  x: number;
  y: number;
}

const flat = (origin: LatLon, p: LatLon): Flat => ({ x: ((((p.lon - origin.lon + 540) % 360) + 360) % 360 - 180) * M_PER_DEG * Math.cos(rad(origin.lat)), y: (p.lat - origin.lat) * M_PER_DEG });

/** How far a place is towards a bearing, metres. */
const ahead = (p: Flat, bearingDeg: number) => p.x * Math.sin(rad(bearingDeg)) + p.y * Math.cos(rad(bearingDeg));

/** Inside the quarter of the horizon centred on a bearing. */
function towards(p: Flat, bearingDeg: number): boolean {
  const aside = p.x * Math.cos(rad(bearingDeg)) - p.y * Math.sin(rad(bearingDeg));
  const on = ahead(p, bearingDeg);
  return on > 0 && Math.abs(aside) <= on + 1e-6;
}

/** Ground to keep off. */
export interface KeepOut extends LatLon {
  radiusM: number;
  /** For a cardinal: only the quarter towards this bearing. */
  towards?: number;
  /** Cardinals on the far side of the same danger: past them the water is safe again. */
  beyond?: { mark: LatLon; safe: number }[];
}

/** The ground each mark warns about; marks that warn about none are left out. Plain data, fit for a worker. */
export function keepOuts(marks: readonly Mark[]): KeepOut[] {
  const cardinals = marks.filter((m) => isCardinal(m.kind));
  return marks.flatMap((m): KeepOut[] => {
    const { lat, lon, kind } = m;
    if (DANGERS.has(kind)) return [{ lat, lon, radiusM: DANGER_M }];
    if (!isCardinal(kind)) return [];
    const side = DANGER_BEARING[kind];
    const beyond = cardinals.flatMap((o) => {
      if (o === m) return [];
      const at = flat(m, o);
      return Math.hypot(at.x, at.y) <= CARDINAL_REACH_M && towards(at, side) ? [{ mark: { lat: o.lat, lon: o.lon }, safe: (DANGER_BEARING[o.kind as Cardinal] + 180) % 360 }] : [];
    });
    return [{ lat, lon, radiusM: CARDINAL_REACH_M, towards: side, ...(beyond.length ? { beyond } : {}) }];
  });
}

/** Whether a place, `d` from the centre, is on the ground to keep off. */
function covers(k: KeepOut, p: LatLon, d: Flat): boolean {
  if (Math.hypot(d.x, d.y) > k.radiusM) return false;
  if (k.towards === undefined) return true;
  return towards(d, k.towards) && !k.beyond?.some((b) => ahead(flat(b.mark, p), b.safe) > 0);
}

interface Chunk {
  a: LatLon;
  b: LatLon;
  leg: number;
  fromKm: number;
  km: number;
}

function chunksOf(route: readonly LatLon[]): Chunk[] {
  const out: Chunk[] = [];
  let fromKm = 0;
  for (let leg = 0; leg + 1 < route.length; leg++) {
    const start = route[leg];
    const end = route[leg + 1];
    const km = haversine(start, end);
    const n = Math.max(1, Math.ceil(km / CHUNK_KM));
    const course = bearing(start, end);
    let a = start;
    for (let k = 1; k <= n; k++) {
      const b = k === n ? end : destination(start, course, (km * k) / n);
      out.push({ a, b, leg, fromKm: fromKm + (km * (k - 1)) / n, km: km / n });
      a = b;
    }
    fromKm += km;
  }
  return out;
}

const between = (a: LatLon, b: LatLon, t: number): LatLon => ({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + ((((b.lon - a.lon + 540) % 360) + 360) % 360 - 180) * t });

/** What the route passes too close to, in the order it is met; each mark once, where it matters most. */
export function routeHazards(route: readonly LatLon[], marks: readonly Mark[]): RouteHazard[] {
  const chunks = chunksOf(route);
  const near = marks.filter((m) => {
    if (!DANGERS.has(m.kind) && !isCardinal(m.kind)) return false;
    // The zones reach half a mile at most: a first sort by plain distance to each stretch
    return chunks.some((c) => haversine(m, between(c.a, c.b, 0.5)) <= c.km / 2 + CARDINAL_REACH_M / 1000 + 0.1);
  });
  const zones = keepOuts(near);
  const out: RouteHazard[] = [];
  near.forEach((mark, i) => {
    const zone = zones[i];
    let best: RouteHazard | null = null;
    const offer = (why: HazardWhy, c: Chunk, t: number, distanceM: number) => {
      // The wrong side says more than a mark passed close by
      const better = !best || (best.why === why ? distanceM < best.distanceM - 0.01 : why === 'wrong-side');
      if (better) best = { why, mark, distanceM, leg: c.leg, at: between(c.a, c.b, t), alongKm: c.fromKm + c.km * t };
    };
    for (const c of chunks) {
      const a = flat(mark, c.a);
      const b = flat(mark, c.b);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len2)) : 0;
      const d = Math.hypot(a.x + dx * t, a.y + dy * t);
      if (d > zone.radiusM) continue;
      if (zone.towards === undefined) {
        offer('danger', c, t, d);
        continue;
      }
      if (d <= MARK_CLOSE_M) offer('mark-close', c, t, d);
      // Only the part within reach of the mark is walked
      const half = Math.sqrt(zone.radiusM ** 2 - d * d);
      const len = Math.sqrt(len2);
      const steps = Math.ceil(half / STEP_M);
      for (let k = -steps; k <= steps; k++) {
        const u = len ? Math.max(0, Math.min(1, t + (k * STEP_M) / len)) : 0;
        const p = { x: a.x + dx * u, y: a.y + dy * u };
        if (covers(zone, between(c.a, c.b, u), p)) offer('wrong-side', c, u, Math.hypot(p.x, p.y));
      }
    }
    if (best) out.push(best);
  });
  return out.sort((a, b) => a.alongKm - b.alongKm);
}

/** Read the files along a route, then check it. */
export async function readRouteHazards(route: readonly LatLon[], store: Pick<MarkStore, 'cellsIn' | 'covers' | 'load'> = markStore): Promise<HazardReport> {
  const cells = new Set<string>();
  let outside = false;
  for (const { a, b } of chunksOf(route)) {
    // Never across the 180th meridian here: no file reaches it
    const pad = 0.02;
    const box: MarkBox = { west: Math.min(a.lon, b.lon) - pad, east: Math.max(a.lon, b.lon) + pad, south: Math.min(a.lat, b.lat) - pad, north: Math.max(a.lat, b.lat) + pad };
    if (box.east - box.west > 180 || !store.covers(box)) outside = true;
    if (box.east - box.west <= 180) for (const c of store.cellsIn(box)) cells.add(c);
  }
  const read = await Promise.allSettled([...cells].map((c) => store.load(c)));
  const marks = read.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  return { hazards: routeHazards(route, marks), unread: read.some((r) => r.status === 'rejected'), outside };
}

/* ------------------------------------------------------------------ words */

const NAMES: Partial<Record<MarkKind, string>> = {
  rock: 'roche',
  wreck: 'épave',
  obstruction: 'obstruction',
  isolated: 'marque de danger isolé',
  north: 'cardinale nord',
  south: 'cardinale sud',
  east: 'cardinale est',
  west: 'cardinale ouest'
};
const SIDES: Record<Cardinal, string> = { north: 'au nord', south: 'au sud', east: 'à l’est', west: 'à l’ouest' };
const WATER: Record<string, string> = { awash: ' à fleur d’eau', covers: ' qui couvre et découvre', submerged: ' submergée', dry: ' toujours émergée' };

function minutes(v: number, [plus, minus]: string): string {
  const tenths = Math.round(Math.abs(v) * 600);
  return `${Math.floor(tenths / 600)}°${((tenths % 600) / 10).toLocaleString('fr-FR', { minimumIntegerDigits: 2, minimumFractionDigits: 1 })}′ ${v < 0 ? minus : plus}`;
}
const placeText = (p: LatLon) => `${minutes(p.lat, 'NS')} ${minutes(p.lon, 'EO')}`;
const distanceText = (m: number) => (m < 10 ? 'moins de 10 m' : `${Math.round(m / 10) * 10} m`);

/** One hazard in words, without its leg. */
export function hazardText({ mark, why, distanceM }: RouteHazard): string {
  const what = `${mark.name || 'Sans nom'} (${NAMES[mark.kind]}${mark.kind === 'rock' ? (WATER[mark.info] ?? '') : ''})`;
  const place = placeText(mark);
  if (why === 'danger') return `${what} à ${distanceText(distanceM)}, ${place}`;
  const side = SIDES[mark.kind as Cardinal];
  return why === 'wrong-side' ? `${what} laissée du mauvais côté, à ${distanceText(distanceM)} : elle se passe ${side}, ${place}` : `${what} rasée à ${distanceText(distanceM)} : passez plus ${side}, ${place}`;
}

/** Hazards of one leg told in full. */
const TOLD = 4;

function legText(here: RouteHazard[]): string {
  const worst = [...here].sort((a, b) => Number(b.why === 'wrong-side') - Number(a.why === 'wrong-side') || a.distanceM - b.distanceM);
  const more = here.length - TOLD;
  return worst.slice(0, TOLD).map(hazardText).join(' ; ') + (more > 0 ? ` ; et ${more} autre${more > 1 ? 's' : ''}` : '');
}

/** What to tell under a route, by leg; `names` are the names of the route's points. Never empty: silence would read as « clear ». */
export function hazardSentences({ hazards, unread, outside }: HazardReport, names: readonly string[]): string[] {
  const out: string[] = [];
  for (const leg of [...new Set(hazards.map((h) => h.leg))].sort((a, b) => a - b)) {
    const here = hazards.filter((h) => h.leg === leg);
    out.push(`Danger, tronçon ${names[leg]} → ${names[leg + 1]} : ${legText(here)}.`);
  }
  if (unread) out.push('Une partie des dangers et des balises n’a pas pu être lus : ce tracé n’est pas contrôlé partout.');
  if (outside) out.push('Une partie du tracé est hors de la zone où Kornog connaît des dangers et des balises : elle n’est pas contrôlée.');
  if (!hazards.length && !unread && !outside) out.push('Aucun danger connu d’OpenStreetMap à moins de 280 m du tracé, ni cardinale laissée du mauvais côté à moins de 550 m. Cela ne prouve pas qu’il est sûr : des roches et des balises manquent, les profondeurs ne sont pas contrôlées.');
  else out.push('Des dangers et des balises manquent dans OpenStreetMap, et les profondeurs ne sont pas contrôlées : vérifiez le tracé sur une carte marine officielle.');
  return out;
}

/* ------------------------------------------------------------------ the way round */

/**
 * Make the ground to keep off look, to the search of a way by water, like water right against the
 * coast: dear, but still open when there is no other way. `dist` is the table of `landDistance`
 * (half cells, 0 on land), changed in place.
 */
export function coverDangers(g: LandGrid, dist: Uint8Array, zones: readonly KeepOut[]): void {
  for (const zone of zones) {
    const { x, y } = gridXY(g, zone);
    const r = Math.ceil(zone.radiusM / 1000 / cellKm(g, zone.lat));
    for (let j = Math.max(0, Math.floor(y) - r); j <= Math.min(g.h - 1, Math.floor(y) + r); j++)
      for (let i = Math.max(0, Math.floor(x) - r); i <= Math.min(g.w - 1, Math.floor(x) + r); i++) {
        const c = j * g.w + i;
        if (dist[c] <= 1) continue;
        const p = pointOf(g, i + 0.5, j + 0.5);
        if (covers(zone, p, flat(zone, p))) dist[c] = 1;
      }
  }
}
