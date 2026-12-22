/** The course: marks in order with their rounding side, templates, legs, and passing a mark. Pure. */
import type { LatLon } from '../tools/geo';
import { angleDiff } from '../tools/nav-math';
import type { StartLine } from './line';
import { bearingTo, distanceM, norm360, offset } from './plane';

export type MarkKind = 'windward' | 'leeward' | 'gate' | 'reach' | 'waypoint' | 'finish';
export type Side = 'port' | 'starboard';

export interface CourseMark {
  id: string;
  kind: MarkKind;
  /** Side the mark is left on. */
  side: Side;
  /** Null until placed. */
  at: LatLon | null;
  /** Second end of a gate or of a finish line. */
  at2?: LatLon | null;
}

export interface Course {
  name: string;
  marks: CourseMark[];
}

export const MARK_KINDS: Record<MarkKind, string> = {
  windward: 'Bouée au vent',
  leeward: 'Bouée sous le vent',
  gate: 'Porte',
  reach: 'Bouée de largue',
  waypoint: 'Marque',
  finish: 'Arrivée'
};

export const hasTwoEnds = (k: MarkKind): boolean => k === 'gate' || k === 'finish';

let seq = 0;
export const newMark = (kind: MarkKind, at: LatLon | null = null, at2?: LatLon | null): CourseMark => ({
  id: `m${Date.now().toString(36)}${++seq}`,
  kind,
  side: 'port',
  at,
  ...(at2 !== undefined ? { at2 } : {})
});

export const midpoint = (a: LatLon, b: LatLon): LatLon => offset(a, bearingTo(a, b), distanceM(a, b) / 2);

/** Where the leg to this mark ends: the mark, or the middle of a gate or line. */
export const markTarget = (m: CourseMark): LatLon | null => (m.at && m.at2 ? midpoint(m.at, m.at2) : (m.at ?? m.at2 ?? null));

/** The places the boat may round: one mark, or either end of a gate. */
export const courseOptions = (m: CourseMark): LatLon[] => [m.at, m.at2].filter((p): p is LatLon => Boolean(p));

/* ------------------------------------------------------------------ templates */

export type TemplateId = 'banane' | 'triangle' | 'cotier';
export const TEMPLATES: Record<TemplateId, string> = { banane: 'Banane', triangle: 'Triangle', cotier: 'Côtier' };

export interface TemplateInput {
  line: { pin: LatLon; committee: LatLon };
  twd: number;
  /** Length of the first beat, metres. */
  beatM: number;
  laps: number;
}

/** A gate is about ten boat lengths wide. */
const GATE_WIDTH_M = 80;

export function template(id: TemplateId, { line, twd, beatM, laps }: TemplateInput): Course {
  const start = midpoint(line.pin, line.committee);
  const place = ({ lat, lon }: LatLon): LatLon => ({ lat, lon });
  const windward = () => newMark('windward', offset(start, twd, beatM));
  const finish = newMark('finish', place(line.pin), place(line.committee));
  if (id === 'cotier') return { name: TEMPLATES[id], marks: [finish] };
  if (id === 'triangle') {
    // The 45-90-45 triangle: marks left to port, so the reach mark is on the left looking upwind
    const reach = offset(offset(start, twd, beatM / 2), twd - 90, beatM / 2);
    return { name: TEMPLATES[id], marks: [windward(), newMark('reach', reach), newMark('leeward', offset(start, twd, beatM * 0.05)), windward(), finish] };
  }
  const marks: CourseMark[] = [];
  const gate = offset(start, twd, beatM * 0.1);
  for (let i = 0; i < Math.max(1, laps); i++) {
    if (i > 0) marks.push(newMark('gate', offset(gate, twd - 90, GATE_WIDTH_M / 2), offset(gate, twd + 90, GATE_WIDTH_M / 2)));
    marks.push(windward());
  }
  return { name: TEMPLATES[id], marks: [...marks, finish] };
}

/* ------------------------------------------------------------------ legs */

export type PointOfSail = 'près' | 'bon plein' | 'travers' | 'largue' | 'grand largue' | 'vent arrière';

export function pointOfSail(twa: number): PointOfSail {
  const a = Math.abs(twa);
  if (a < 50) return 'près';
  if (a < 75) return 'bon plein';
  if (a < 105) return 'travers';
  if (a < 140) return 'largue';
  if (a < 165) return 'grand largue';
  return 'vent arrière';
}

/** A first idea of the sails for an angle and a wind: the crew knows the boat better. */
export function sailHint(twa: number, twsKn: number | null): string {
  const a = Math.abs(twa);
  const w = twsKn ?? 12;
  if (a < 75) {
    if (w >= 28) return 'Foc lourd et deux ris';
    if (w >= 20) return 'Foc et un ris';
    if (w >= 15) return 'Foc ou génois lourd, grand-voile haute';
    return 'Génois léger ou medium';
  }
  if (w >= 27) return a < 105 ? 'Foc et ris, sans spi' : 'Foc tangonné ou grand-voile seule, sans spi';
  if (a < 105) return w < 12 ? 'Code 0, ou génois' : 'Génois, spi asymétrique plat si le bateau le porte';
  if (a < 140) return w >= 20 ? 'Spi lourd ou de capelage' : 'Spi asymétrique, ou symétrique tangon bas';
  return 'Spi symétrique, ou asymétrique en tirant des bords';
}

export interface Leg {
  from: LatLon | null;
  to: LatLon | null;
  /** NaN while an end is missing. */
  distM: number;
  bearing: number;
  /** Signed wind angle of the leg: positive with the wind on the right. Null without wind. */
  twa: number | null;
  point: PointOfSail | null;
}

export function courseLegs(c: Course, line: StartLine | null, twd: number | null): Leg[] {
  let from: LatLon | null = line ? midpoint(line.pin, line.committee) : null;
  return c.marks.map((m) => {
    const to = markTarget(m);
    if (!from || !to) {
      const gap: Leg = { from, to, distM: NaN, bearing: NaN, twa: null, point: null };
      from = to ?? from;
      return gap;
    }
    const bearing = bearingTo(from, to);
    const twa = twd === null ? null : angleDiff(bearing, norm360(twd));
    const leg: Leg = { from, to, distM: distanceM(from, to), bearing, twa, point: twa === null ? null : pointOfSail(twa) };
    from = to;
    return leg;
  });
}

/* ------------------------------------------------------------------ saved courses */

function parsePlace(v: unknown): LatLon | null | undefined {
  if (v === null || v === undefined) return null;
  const p = v as Partial<LatLon>;
  if (typeof p.lat !== 'number' || typeof p.lon !== 'number' || !(Math.abs(p.lat) <= 90) || !(Math.abs(p.lon) <= 180)) return undefined;
  return { lat: p.lat, lon: p.lon };
}

/** A stored course, or null when it cannot be trusted. */
export function parseCourse(v: unknown): Course | null {
  const c = v as Partial<Course> | null;
  if (!c || typeof c !== 'object' || !Array.isArray(c.marks)) return null;
  const marks: CourseMark[] = [];
  for (const m of c.marks as Partial<CourseMark>[]) {
    if (!m || typeof m.id !== 'string' || !Object.hasOwn(MARK_KINDS, String(m.kind)) || (m.side !== 'port' && m.side !== 'starboard')) return null;
    const at = parsePlace(m.at);
    const at2 = parsePlace(m.at2);
    if (at === undefined || at2 === undefined) return null;
    marks.push({ id: m.id, kind: m.kind!, side: m.side, at, ...(m.at2 !== undefined ? { at2 } : {}) });
  }
  return { name: String(c.name ?? ''), marks };
}

/* ------------------------------------------------------------------ passing a mark */

export interface Rounding {
  /** Closest approach so far, metres. */
  minM: number;
  rounded: boolean;
}

/** Leaving the mark by this much more than the closest approach is past GPS jitter. */
const LEAVING_M = 15;

/** Follows the distance to the mark: rounded once the boat was within `radiusM` and is leaving. */
export function trackRounding(r: Rounding, distM: number, radiusM: number): Rounding {
  if (r.rounded) return r;
  const minM = Math.min(r.minM, distM);
  return { minM, rounded: minM <= radiusM && distM > minM + LEAVING_M };
}
