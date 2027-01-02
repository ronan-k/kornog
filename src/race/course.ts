/** The course: marks in order with their rounding side, templates, legs, and passing a mark. Pure. */
import { L } from '../i18n';
import type { LatLon } from '../tools/geo';
import { angleDiff } from '../tools/nav-math';
import type { StartLine } from './line';
import { bearingTo, cross, distanceM, norm, norm360, offset, toLocal } from './plane';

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
  /** True bearing announced for a mark whose distance nobody knows. Only while `at` is null. */
  brg?: number;
  /** Given during the race as the next mark only: another one follows, rounding it ends nothing. */
  open?: boolean;
}

export interface Course {
  name: string;
  marks: CourseMark[];
}

export const MARK_KINDS: Record<MarkKind, string> = {
  windward: L('Bouée au vent', 'Windward mark'),
  leeward: L('Bouée sous le vent', 'Leeward mark'),
  gate: L('Porte', 'Leeward gate'),
  reach: L('Bouée de largue', 'Wing mark'),
  waypoint: L('Marque', 'Mark'),
  finish: L('Arrivée', 'Finish')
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

/** Index a boat can be sailing to: one past the last mark while the next is not given yet. */
export const lastLeg = (marks: CourseMark[]): number => Math.max(0, marks.length - (marks[marks.length - 1]?.open ? 0 : 1));

/** The same buoy of the same kind: a lap rounds it again where it was laid. */
const sameBuoy = (a: CourseMark, b: CourseMark): boolean => {
  const same = (p: LatLon | null | undefined, q: LatLon | null | undefined) => (p && q ? distanceM(p, q) < 1 : !p && !q);
  // With no position at all, only the named buoys of a standard course are known to be one and the same
  const named = Boolean(a.at || a.at2) || a.kind !== 'waypoint';
  return a.kind === b.kind && named && same(a.at, b.at) && same(a.at2, b.at2);
};

/** Changes a mark. When it moves, the later laps that round the same buoy move with it. */
export function patchMark(marks: CourseMark[], id: string, patch: Partial<CourseMark>): CourseMark[] {
  const i = marks.findIndex((m) => m.id === id);
  if (i < 0) return marks;
  const old = marks[i];
  const moved = 'at' in patch || 'at2' in patch;
  const place: Partial<CourseMark> = { ...('at' in patch ? { at: patch.at } : {}), ...('at2' in patch ? { at2: patch.at2 } : {}) };
  return marks.map((m, k) => {
    const next = k === i ? { ...m, ...patch } : moved && k > i && sameBuoy(old, m) ? { ...m, ...place } : m;
    // A position answers the question the bearing alone left open
    if (next.at && next.brg !== undefined) delete next.brg;
    return next;
  });
}

/** Where the leg to this mark ends: the mark, or the middle of a gate or line. */
export const markTarget = (m: CourseMark): LatLon | null => (m.at && m.at2 ? midpoint(m.at, m.at2) : (m.at ?? m.at2 ?? null));

/** The places the boat may round: one mark, or either end of a gate. */
export const courseOptions = (m: CourseMark): LatLon[] => [m.at, m.at2].filter((p): p is LatLon => Boolean(p));

/* ------------------------------------------------------------------ templates */

export type TemplateId = 'banane' | 'triangle' | 'cotier';
export const TEMPLATES: Record<TemplateId, string> = { banane: L('Banane', 'Windward-leeward'), triangle: L('Triangle', 'Triangle'), cotier: L('Côtier', 'Coastal') };

/** A course fresh from a template is stored under the template's id, so that its name follows the language. */
export const courseName = (name: string): string => (Object.hasOwn(TEMPLATES, name) ? TEMPLATES[name as TemplateId] : name);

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
  if (id === 'cotier') return { name: id, marks: [finish] };
  if (id === 'triangle') {
    // The 45-90-45 triangle: marks left to port, so the reach mark is on the left looking upwind
    const reach = offset(offset(start, twd, beatM / 2), twd - 90, beatM / 2);
    const lap = () => [windward(), newMark('reach', reach), newMark('leeward', offset(start, twd, beatM * 0.05))];
    return { name: id, marks: [...Array.from({ length: Math.max(1, laps) }, lap).flat(), windward(), finish] };
  }
  const marks: CourseMark[] = [];
  const gate = offset(start, twd, beatM * 0.1);
  for (let i = 0; i < Math.max(1, laps); i++) {
    if (i > 0) marks.push(newMark('gate', offset(gate, twd - 90, GATE_WIDTH_M / 2), offset(gate, twd + 90, GATE_WIDTH_M / 2)));
    marks.push(windward());
  }
  return { name: id, marks: [...marks, finish] };
}

/* ------------------------------------------------------------------ legs */

/** Displayed as they are and never stored: compare with these, not with a text. */
export const POINTS_OF_SAIL = {
  upwind: L('près', 'upwind'),
  closeReach: L('bon plein', 'close reach'),
  beamReach: L('travers', 'beam reach'),
  broadReach: L('largue', 'broad reach'),
  deepReach: L('grand largue', 'deep broad reach'),
  running: L('vent arrière', 'running')
};
export type PointOfSail = string;

export function pointOfSail(twa: number): PointOfSail {
  const a = Math.abs(twa);
  if (a < 50) return POINTS_OF_SAIL.upwind;
  if (a < 75) return POINTS_OF_SAIL.closeReach;
  if (a < 105) return POINTS_OF_SAIL.beamReach;
  if (a < 140) return POINTS_OF_SAIL.broadReach;
  if (a < 165) return POINTS_OF_SAIL.deepReach;
  return POINTS_OF_SAIL.running;
}

/** A first idea of the sails for an angle and a wind: the crew knows the boat better. */
export function sailHint(twa: number, twsKn: number | null): string {
  const a = Math.abs(twa);
  const w = twsKn ?? 12;
  if (a < 75) {
    if (w >= 28) return L('Foc lourd et deux ris', 'Heavy jib and two reefs');
    if (w >= 20) return L('Foc et un ris', 'Jib and one reef');
    if (w >= 15) return L('Foc ou génois lourd, grand-voile haute', 'Jib or heavy genoa, full mainsail');
    return L('Génois léger ou medium', 'Light or medium genoa');
  }
  if (w >= 27) return a < 105 ? L('Foc et ris, sans spi', 'Jib and reefs, no spinnaker') : L('Foc tangonné ou grand-voile seule, sans spi', 'Poled-out jib or mainsail alone, no spinnaker');
  if (a < 105) return w < 12 ? L('Code 0, ou génois', 'Code 0, or genoa') : L('Génois, spi asymétrique plat si le bateau le porte', 'Genoa, or a flat asymmetric spinnaker if the boat can carry it');
  if (a < 140) return w >= 20 ? L('Spi lourd ou de capelage', 'Heavy or fractional spinnaker') : L('Spi asymétrique, ou symétrique tangon bas', 'Asymmetric spinnaker, or symmetric with the pole low');
  return L('Spi symétrique, ou asymétrique en tirant des bords', 'Symmetric spinnaker, or asymmetric gybing downwind');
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
    const brg = at === null && typeof m.brg === 'number' && Number.isFinite(m.brg) ? { brg: norm360(m.brg) } : {};
    marks.push({ id: m.id, kind: m.kind!, side: m.side, at, ...(m.at2 !== undefined ? { at2 } : {}), ...brg, ...(m.open === true ? { open: true } : {}) });
  }
  return { name: String(c.name ?? ''), marks };
}

/* ------------------------------------------------------------------ passing a mark */

export interface Rounding {
  /** Closest approach so far, metres. */
  minM: number;
  rounded: boolean;
}

export const otherSide = (s: Side): Side => (s === 'port' ? 'starboard' : 'port');

/**
 * Side one end of a mark has to be left on. A gate is sailed through and then rounded either way: the
 * end on the left, seen coming from `from`, is left to port. Null when the course does not tell.
 */
export function requiredSide(m: CourseMark, end: number, from: LatLon | null): Side | null {
  if (m.kind === 'finish') return null;
  if (m.kind !== 'gate') return m.side;
  if (!from || !m.at || !m.at2) return null;
  const middle = midpoint(m.at, m.at2);
  const along = toLocal(from, middle);
  const across = cross(along, toLocal(middle, end === 0 ? m.at : m.at2));
  return Math.abs(across) < 1e-6 * norm(along) ? null : across > 0 ? 'port' : 'starboard';
}

/** Turned this far around a mark, the side it was left on is no longer in doubt. */
const TURNED_DEG = 45;

/** Side a mark was left on, from how far the boat turned around it (degrees, clockwise positive). */
export const sideLeft = (turnedDeg: number): Side | null => (turnedDeg >= TURNED_DEG ? 'starboard' : turnedDeg <= -TURNED_DEG ? 'port' : null);

/** Leaving the mark by this much more than the closest approach is past GPS jitter. */
const LEAVING_M = 15;

/** Follows the distance to the mark: rounded once the boat was within `radiusM` and is leaving. */
export function trackRounding(r: Rounding, distM: number, radiusM: number): Rounding {
  if (r.rounded) return r;
  const minM = Math.min(r.minM, distM);
  return { minM, rounded: minM <= radiusM && distM > minM + LEAVING_M };
}
