/**
 * The ground charted dangers warn about, and how the search of a way by water is told to keep off
 * it. Plain data and pure functions, fit for a worker: nothing here reads the files of marks.
 * The source is OpenStreetMap, which is incomplete: keeping off this ground never makes a route safe.
 */
import type { Cardinal, Mark, MarkKind } from '../../layers/marks/marks';
import { KM_PER_NM, rad, type LatLon } from '../geo';
import { cellKm, gridXY, pointOf, type LandGrid } from './land-grid';

/** Nearest a route may pass to a danger: 0.15 NM, metres. */
export const DANGER_M = 0.15 * KM_PER_NM * 1000;
/** How far behind a cardinal its danger is taken to lie: 0.3 NM, metres. Further, real passages between two shoals would be reported. */
export const CARDINAL_REACH_M = 0.3 * KM_PER_NM * 1000;
/** Nearest a route may pass to a cardinal on any side, metres. */
export const MARK_CLOSE_M = 60;
const M_PER_DEG = 111_195;

export const DANGERS: ReadonlySet<MarkKind> = new Set<MarkKind>(['rock', 'wreck', 'obstruction', 'isolated']);
/** Bearing from a cardinal to its danger, degrees. */
export const DANGER_BEARING: Record<Cardinal, number> = { north: 180, south: 0, east: 270, west: 90 };
export const isCardinal = (kind: MarkKind): kind is Cardinal => kind in DANGER_BEARING;

/** What of a mark the ground depends on. */
export type PlacedMark = Pick<Mark, 'lat' | 'lon' | 'kind'>;

/** The marks that warn about some ground, reduced to what a worker needs. */
export const warningMarks = (marks: readonly PlacedMark[]): PlacedMark[] => marks.filter((m) => DANGERS.has(m.kind) || isCardinal(m.kind)).map(({ lat, lon, kind }) => ({ lat, lon, kind }));

export interface Flat {
  /** Metres east and north of a mark. */
  x: number;
  y: number;
}

export const flat = (origin: LatLon, p: LatLon): Flat => ({ x: ((((p.lon - origin.lon + 540) % 360) + 360) % 360 - 180) * M_PER_DEG * Math.cos(rad(origin.lat)), y: (p.lat - origin.lat) * M_PER_DEG });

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

/** The ground each mark warns about, in the order of the marks; those that warn about none are left out. */
export function keepOuts(marks: readonly PlacedMark[]): KeepOut[] {
  const cardinals = marks.filter((m) => isCardinal(m.kind));
  return marks.flatMap((m): KeepOut[] => {
    const { lat, lon, kind } = m;
    if (DANGERS.has(kind)) return [{ lat, lon, radiusM: DANGER_M }];
    if (!isCardinal(kind)) return [];
    const side = DANGER_BEARING[kind];
    const beyond = cardinals.flatMap((o) => {
      // A first sort on latitude and longitude spares the trigonometry among thousands of marks
      // Another mark of the same kind is no far side: between the two is the wrong side of this one
      if (o.kind === kind || Math.abs(o.lat - lat) > 0.01 || Math.abs(((((o.lon - lon + 540) % 360) + 360) % 360) - 180) > 0.03) return [];
      const at = flat(m, o);
      return Math.hypot(at.x, at.y) <= CARDINAL_REACH_M && towards(at, side) ? [{ mark: { lat: o.lat, lon: o.lon }, safe: (DANGER_BEARING[o.kind as Cardinal] + 180) % 360 }] : [];
    });
    return [{ lat, lon, radiusM: CARDINAL_REACH_M, towards: side, ...(beyond.length ? { beyond } : {}) }];
  });
}

/** Whether a place, `d` from the centre, is on the ground to keep off. */
export function covers(k: KeepOut, p: LatLon, d: Flat): boolean {
  if (Math.hypot(d.x, d.y) > k.radiusM) return false;
  if (k.towards === undefined) return true;
  return towards(d, k.towards) && !k.beyond?.some((b) => ahead(flat(b.mark, p), b.safe) > 0);
}

/** Value of `keepTable` off any ground. */
export const OFF_GROUND = 255;

/**
 * The ground to keep off, for the search of a way by water: per cell of the mask, 255 off any
 * ground, else a grade from 1 at the mark to `wanted - 1` at the edge. The search treats a graded
 * cell like water close to the coast: closed to shortcuts, dear to cross and dearer towards the
 * mark, but still open when there is no other way. A cell counts as soon as its centre or one of
 * its corners is on the ground, so that a line drawn through the cells left open stays off it.
 * `beside`, when given, receives 1 on the ground and right beside it (two cells, 200 m at most): a
 * path through those cells runs along a ground, or across it. `owner` receives, for each cell on a
 * ground, a number that tells the grounds apart (the one that graded the cell).
 */
export function keepTable(g: LandGrid, zones: readonly KeepOut[], wanted: number, beside?: Uint8Array, owner?: Uint16Array): Uint8Array {
  const keep = new Uint8Array(g.w * g.h).fill(OFF_GROUND);
  const top = Math.max(1, Math.min(254, Math.floor(wanted)) - 1);
  let id = 0;
  const lower = (c: number, grade: number) => {
    if (keep[c] <= grade) return;
    keep[c] = grade;
    if (owner) owner[c] = id;
  };
  for (const [index, zone] of zones.entries()) {
    id = (index % 65535) + 1;
    const { x, y } = gridXY(g, zone);
    const cellM = cellKm(g, zone.lat) * 1000;
    // A quarter of a cell more: what a round edge can reach into a cell between two of its corners
    const wide: KeepOut = { ...zone, radiusM: zone.radiusM + cellM / 4 };
    const wider: KeepOut = { ...zone, radiusM: zone.radiusM + Math.min(2.5 * cellM, 200) };
    const r = Math.ceil(wider.radiusM / cellM) + 1;
    if (x < -r || x > g.w + r || y < -r || y > g.h + r) continue;
    const half = cellM / 2;
    for (let j = Math.max(0, Math.floor(y) - r); j <= Math.min(g.h - 1, Math.floor(y) + r); j++)
      for (let i = Math.max(0, Math.floor(x) - r); i <= Math.min(g.w - 1, Math.floor(x) + r); i++) {
        const p = pointOf(g, i + 0.5, j + 0.5);
        const d = flat(zone, p);
        const far = Math.hypot(d.x, d.y);
        // Too far for any corner to be on the ground or beside it
        if (far > wider.radiusM + cellM) continue;
        const lat = half / M_PER_DEG;
        const lon = lat / Math.cos(rad(p.lat));
        if (beside) {
          const by = (sx: number, sy: number) => covers(wider, { lat: p.lat + sy * lat, lon: p.lon + sx * lon }, { x: d.x + sx * half, y: d.y + sy * half });
          if (by(0, 0) || by(-1, -1) || by(1, -1) || by(-1, 1) || by(1, 1)) beside[j * g.w + i] = 1;
        }
        const on = (sx: number, sy: number) => covers(wide, { lat: p.lat + sy * lat, lon: p.lon + sx * lon }, { x: d.x + sx * half, y: d.y + sy * half });
        // A cardinal is not to be grazed on its safe side either
        if (zone.towards !== undefined && far <= MARK_CLOSE_M + cellM * 0.75) lower(j * g.w + i, 1);
        else if (on(0, 0) || on(-1, -1) || on(1, -1) || on(-1, 1) || on(1, 1)) lower(j * g.w + i, Math.min(top, 1 + Math.floor(Math.min(1, far / zone.radiusM) * top)));
      }
    // On a coarse mask the ground may fall between those places: the cell of a danger, and one behind a cardinal, are kept off all the same
    const own = (p: LatLon, grade: number) => {
      const at = gridXY(g, p);
      if (at.x >= 0 && at.x < g.w && at.y >= 0 && at.y < g.h) lower(Math.floor(at.y) * g.w + Math.floor(at.x), grade);
    };
    if (zone.towards === undefined) own(zone, 1);
    else if (!zone.beyond) {
      const m = zone.radiusM / 2 / M_PER_DEG;
      own({ lat: zone.lat + m * Math.cos(rad(zone.towards)), lon: zone.lon + (m * Math.sin(rad(zone.towards))) / Math.cos(rad(zone.lat)) }, Math.max(1, top >> 1));
    }
  }
  return keep;
}
