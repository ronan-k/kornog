/**
 * What a route passes too close to: charted dangers, and cardinal marks left on the wrong side. The
 * source is OpenStreetMap (src/layers/marks), which is incomplete: nothing found never means a safe
 * route, and every wording here says so. Not judged: depths, the side of lateral marks (it depends on
 * the channel and its direction), the true extent of a danger mapped as an area (its centre is read).
 */
import { L, LOCALE } from '../i18n';
import type { Cardinal, Mark, MarkKind } from '../layers/marks/marks';
import { markStore, type MarkBox, type MarkStore } from '../layers/marks/store';
import { bearing, destination, haversine, type LatLon } from './geo';
import { CARDINAL_REACH_M, covers, DANGERS, flat, isCardinal, keepOuts, MARK_CLOSE_M } from './routing/keep-out';

export { CARDINAL_REACH_M, DANGER_M, keepOuts, keepTable, warningMarks, type KeepOut, type PlacedMark } from './routing/keep-out';

/** A leg is taken as straight on this length, km. */
const CHUNK_KM = 5;
/** Step of the search for the wrong side of a cardinal, metres. */
const STEP_M = 20;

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
  return hazardsOn(chunksOf(route), marks);
}

function hazardsOn(chunks: Chunk[], marks: readonly Mark[]): RouteHazard[] {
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
  // Across an ocean, few stretches have any file: the marks are only held against those
  const charted: Chunk[] = [];
  for (const chunk of chunksOf(route)) {
    const { a, b } = chunk;
    // Never across the 180th meridian here: no file reaches it
    const pad = 0.02;
    const box: MarkBox = { west: Math.min(a.lon, b.lon) - pad, east: Math.max(a.lon, b.lon) + pad, south: Math.min(a.lat, b.lat) - pad, north: Math.max(a.lat, b.lat) + pad };
    if (box.east - box.west > 180 || !store.covers(box)) outside = true;
    const here = box.east - box.west <= 180 ? store.cellsIn(box) : [];
    if (here.length) charted.push(chunk);
    for (const c of here) cells.add(c);
  }
  const read = await Promise.allSettled([...cells].map((c) => store.load(c)));
  const marks = read.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  return { hazards: hazardsOn(charted, marks), unread: read.some((r) => r.status === 'rejected'), outside };
}

/* ------------------------------------------------------------------ words */

const NAMES: Partial<Record<MarkKind, string>> = {
  rock: L('roche', 'rock'),
  wreck: L('épave', 'wreck'),
  obstruction: L('obstruction', 'obstruction'),
  isolated: L('marque de danger isolé', 'isolated danger mark'),
  north: L('cardinale nord', 'north cardinal mark'),
  south: L('cardinale sud', 'south cardinal mark'),
  east: L('cardinale est', 'east cardinal mark'),
  west: L('cardinale ouest', 'west cardinal mark')
};
const SIDES: Record<Cardinal, string> = { north: L('au nord', 'north'), south: L('au sud', 'south'), east: L('à l’est', 'east'), west: L('à l’ouest', 'west') };
const WATER: Record<string, string> = { awash: L(' à fleur d’eau', ' awash'), covers: L(' qui couvre et découvre', ' that covers and uncovers'), submerged: L(' submergée', ', submerged'), dry: L(' toujours émergée', ', always above water') };

function minutes(v: number, [plus, minus]: string): string {
  const tenths = Math.round(Math.abs(v) * 600);
  return `${Math.floor(tenths / 600)}°${((tenths % 600) / 10).toLocaleString(LOCALE, { minimumIntegerDigits: 2, minimumFractionDigits: 1 })}′ ${v < 0 ? minus : plus}`;
}
const placeText = (p: LatLon) => `${minutes(p.lat, 'NS')} ${minutes(p.lon, L('EO', 'EW'))}`;
const distanceText = (m: number) => (m < 10 ? L('moins de 10 m', 'less than 10 m') : `${Math.round(m / 10) * 10} m`);

/** One hazard in words, without its leg. */
export function hazardText({ mark, why, distanceM }: RouteHazard): string {
  const what = `${mark.name || L('Sans nom', 'Unnamed')} (${NAMES[mark.kind]}${mark.kind === 'rock' ? (WATER[mark.info] ?? '') : ''})`;
  const place = placeText(mark);
  if (why === 'danger') return L(`${what} à ${distanceText(distanceM)}, ${place}`, `${what} ${distanceText(distanceM)} away, ${place}`);
  const side = SIDES[mark.kind as Cardinal];
  return why === 'wrong-side' ? L(`${what} laissée du mauvais côté, à ${distanceText(distanceM)} : elle se passe ${side}, ${place}`, `${what} left on the wrong side, ${distanceText(distanceM)} away: pass to the ${side} of it, ${place}`) : L(`${what} rasée à ${distanceText(distanceM)} : passez plus ${side}, ${place}`, `${what} passed very close, ${distanceText(distanceM)} away: pass further ${side}, ${place}`);
}

/** Hazards of one leg told in full. */
const TOLD = 4;

function legText(here: RouteHazard[]): string {
  const worst = [...here].sort((a, b) => Number(b.why === 'wrong-side') - Number(a.why === 'wrong-side') || a.distanceM - b.distanceM);
  const more = here.length - TOLD;
  return worst.slice(0, TOLD).map(hazardText).join(L(' ; ', '; ')) + (more > 0 ? L(` ; et ${more} autre${more > 1 ? 's' : ''}`, `; and ${more} other${more > 1 ? 's' : ''}`) : '');
}

/** What to tell under a route, by leg; `names` are the names of the route's points. Never empty: silence would read as « clear ». */
export function hazardSentences({ hazards, unread, outside }: HazardReport, names: readonly string[]): string[] {
  const out: string[] = [];
  for (const leg of [...new Set(hazards.map((h) => h.leg))].sort((a, b) => a - b)) {
    const here = hazards.filter((h) => h.leg === leg);
    out.push(L(`Danger, tronçon ${names[leg]} → ${names[leg + 1]} : ${legText(here)}.`, `Danger, leg ${names[leg]} → ${names[leg + 1]}: ${legText(here)}.`));
  }
  if (unread) out.push(L('Une partie des dangers et des balises n’a pas pu être lus : ce tracé n’est pas contrôlé partout.', 'Some of the dangers and marks could not be read: this track is not checked everywhere.'));
  if (outside) out.push(L('Une partie du tracé est hors de la zone où Kornog connaît des dangers et des balises : elle n’est pas contrôlée.', 'Part of the track is outside the area where Kornog knows dangers and marks: that part is not checked.'));
  if (!hazards.length && !unread && !outside) out.push(L('Aucun danger connu d’OpenStreetMap à moins de 280 m du tracé, ni cardinale laissée du mauvais côté à moins de 550 m. Cela ne prouve pas qu’il est sûr : des roches et des balises manquent, les profondeurs ne sont pas contrôlées.', 'No danger known to OpenStreetMap within 280 m of the track, and no cardinal mark left on the wrong side within 550 m. This does not prove that it is safe: some rocks and marks are missing, and depths are not checked.'));
  else out.push(L('Des dangers et des balises manquent dans OpenStreetMap, et les profondeurs ne sont pas contrôlées : vérifiez le tracé sur une carte marine officielle.', 'Some dangers and marks are missing from OpenStreetMap, and depths are not checked: check the track on an official nautical chart.'));
  return out;
}
