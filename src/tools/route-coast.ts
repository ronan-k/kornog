/**
 * What the route tool does with the way round: the points really followed (the user's own, plus the
 * waypoints added to clear the coast), and the words for what was checked and what was not. The only
 * coast known is the one drawn on the basemap; every status says so rather than « clear ».
 */
import { L, LOCALE } from '../i18n';
import { formatNauticalMiles, KM_PER_NM, pathLength, type LatLon } from './geo';
import type { Reduced } from './routing/clearance';
import { canalSentence, canalsOn } from './routing/ocean-passages';
import type { WaterAnswer } from './routing/water-router';

/**
 * avoided: every leg keeps off the drawn coastline. partial: same, but some tiles were missing.
 * crossing: the straight legs are kept and touch land. unchecked: no coastline could be read.
 * no-way: the coastline was read and no way round was found, straight legs kept.
 */
export type CoastStatus = 'avoided' | 'partial' | 'crossing' | 'unchecked' | 'no-way';

export interface FollowedRoute {
  points: LatLon[];
  /** « 2 » for the user's second point, « 2a », « 2b » for the waypoints added after it. */
  names: string[];
  status: CoastStatus;
  /** Waypoints added to go round. */
  added: number;
  answer: WaterAnswer | null;
  /** The user's straight legs, for comparison, km. */
  directKm: number;
}

/** a, b, … z, aa, ab, … */
const letters = (i: number): string => (i >= 26 ? letters(Math.floor(i / 26) - 1) : '') + String.fromCharCode(97 + (i % 26));

/**
 * Names of the points of an optimised route: its turns are not the user's points, so they come
 * between the start and the arrival, which keeps its number in the user's list (`last`).
 */
export const optimisedNames = (count: number, last: number): string[] => Array.from({ length: count }, (_, i) => (i === 0 ? '1' : i === count - 1 ? String(last) : `1${letters(i - 1)}`));

export function followedRoute(user: LatLon[], answer: WaterAnswer | null, goRound: boolean): FollowedRoute {
  const own = (status: CoastStatus): FollowedRoute => ({ points: user.slice(), names: user.map((_, i) => String(i + 1)), status, added: 0, answer, directKm: pathLength(user) });
  if (!answer) return own('unchecked');
  if (!answer.ok) return own('no-way');
  if (!goRound) return own(answer.crossed.length || answer.snaps.length ? 'crossing' : answer.straightUnknown ? 'partial' : 'avoided');
  let last = 0;
  let extra = 0;
  const names = answer.path.map((p) => {
    if (p.user === undefined) return `${last + 1}${letters(extra++)}`;
    last = p.user;
    extra = 0;
    return String(p.user + 1);
  });
  return {
    points: answer.path.map((p) => ({ lat: p.lat, lon: p.lon })),
    names,
    status: answer.unknown ? 'partial' : 'avoided',
    added: answer.path.filter((p) => p.user === undefined).length,
    answer,
    directKm: pathLength(user)
  };
}

/** What the drawn coastline does not say. */
const NOT_KNOWN = L('fonds, roches, balisage, ponts, écluses, rails de trafic, marées et zones réglementées', 'depths, rocks, marks, bridges, locks, traffic separation schemes, tides and restricted areas');

/** The coast's part of the caution under every result. */
export const COAST_CAUTION: Record<CoastStatus, string> = {
  avoided: L(`trait de côte du fond de carte évité, mais ${NOT_KNOWN} non pris en compte`, `coastline of the base map avoided, but ${NOT_KNOWN} not taken into account`),
  partial: L(`trait de côte évité là où il a pu être lu seulement (données manquantes par endroits), ${NOT_KNOWN} non pris en compte`, `coastline avoided only where it could be read (data missing in places), ${NOT_KNOWN} not taken into account`),
  crossing: L(`le tracé direct traverse la terre ou part d’un point à terre, ${NOT_KNOWN} non pris en compte`, `the direct track crosses land or starts from a point on land, ${NOT_KNOWN} not taken into account`),
  unchecked: L(`côte non vérifiée (le tracé peut traverser la terre), ${NOT_KNOWN} non pris en compte`, `coast not checked (the track may cross land), ${NOT_KNOWN} not taken into account`),
  'no-way': L(`aucun passage par l’eau trouvé, le tracé direct peut traverser la terre, ${NOT_KNOWN} non pris en compte`, `no way by water found, the direct track may cross land, ${NOT_KNOWN} not taken into account`)
};

const metres = (km: number) => (km < 1 ? `${Math.round((km * 1000) / 10) * 10} m` : formatNauticalMiles(km));

/** What to tell the user about the coast, most important first; empty when the straight route is clear. */
export const coastSentences = (f: FollowedRoute): string[] => coastParts(f).map((x) => x.text);

/** Farther than this from the place asked, the end of the route is not a detail, km. */
const FAR_SNAP_KM = 0.5;

/** The same, with what only describes the track (`note`): it may be folded, a warning may not. */
export function coastParts(f: FollowedRoute): { text: string; note: boolean }[] {
  const notes = new Set<string>();
  const note = (text: string) => {
    notes.add(text);
    return text;
  };
  return sentences(f, note).map((text) => ({ text, note: notes.has(text) }));
}

function sentences(f: FollowedRoute, note: (text: string) => string): string[] {
  const { answer, status } = f;
  const pointName = (i: number, n = f.points.length) => (i === 0 ? L('Départ', 'Start') : i === n - 1 ? L('Arrivée', 'Destination') : L(`Étape ${i + 1}`, `Waypoint ${i + 1}`));
  if (!answer) return [L('Côte non vérifiée : le trait de côte n’a pas pu être chargé. Contrôlez vous-même que chaque tronçon reste en mer.', 'Coast not checked: the coastline could not be loaded. Check for yourself that every leg stays at sea.')];
  if (!answer.ok)
    return [
      answer.reason === 'inland'
        ? L(`Le point ${answer.index + 1} est trop loin de l’eau pour contourner la côte : déplacez-le en mer. Le tracé direct est conservé et peut traverser la terre.`, `Waypoint ${answer.index + 1} is too far from the water to find a way round the coast: move it to sea. The direct track is kept and may cross land.`)
        : L(`Aucun passage par l’eau trouvé vers le point ${answer.index + 1} dans la zone examinée. Le tracé direct est conservé et peut traverser la terre.`, `No way by water found to waypoint ${answer.index + 1} in the area searched. The direct track is kept and may cross land.`)
    ];
  const out: string[] = [];
  // An ocean crossing tells them in its plan, with their date
  if (!answer.passages && status !== 'crossing') out.push(...canalsOn(f.points).map((p) => canalSentence(p)));
  const askedNm = answer.marginKm / KM_PER_NM;
  const users = answer.path.filter((p) => p.user !== undefined).length;
  if (status === 'crossing') {
    if (answer.crossed.length) out.push(L(`${answer.crossed.length > 1 ? 'Les tronçons directs' : 'Le tronçon direct'} ${answer.crossed.map((i) => `${i + 1} → ${i + 2}`).join(', ')} ${answer.crossed.length > 1 ? 'traversent' : 'traverse'} la terre. Activez le contournement ou déplacez vos étapes.`, `${answer.crossed.length > 1 ? 'Direct legs' : 'Direct leg'} ${answer.crossed.map((i) => `${i + 1} → ${i + 2}`).join(', ')} ${answer.crossed.length > 1 ? 'cross' : 'crosses'} land. Turn on the way round the coast or move your waypoints.`));
    for (const s of answer.snaps) out.push(L(`${pointName(s.index, users)} : point hors de l’eau navigable de la carte.`, `${pointName(s.index, users)}: point outside the navigable water of the map.`));
    return out;
  }
  // Named only when a leg was bent for them, and never as avoided: a forced passage may still cross their ground
  const dangers = answer.zoneLegs.length > 0;
  if (f.added > 0) out.push(note(L(`Tracé dévié pour contourner la côte ou s’en écarter de ${nm(askedNm)} NM${dangers ? ', et pour tenir compte des dangers connus d’OpenStreetMap (roches, épaves, cardinales)' : ''} : ${f.added} point${f.added > 1 ? 's' : ''} de passage ajouté${f.added > 1 ? 's' : ''}, ${formatNauticalMiles(pathLength(f.points))} au lieu de ${formatNauticalMiles(f.directKm)} en ligne droite. Vos étapes restent où vous les avez posées.`, `Track bent to go round the coast or keep ${nm(askedNm)} NM off it${dangers ? ', and to allow for the dangers known to OpenStreetMap (rocks, wrecks, cardinal marks)' : ''}: ${f.added} point${f.added > 1 ? 's' : ''} added on the way, ${formatNauticalMiles(pathLength(f.points))} instead of ${formatNauticalMiles(f.directKm)} in a straight line. Your waypoints stay where you placed them.`)));
  if (f.points.length === answer.path.length)
    for (const s of answer.snaps) out.push((s.km <= FAR_SNAP_KM ? note : String)(L(`${pointName(s.index, users)} : la route ${s.index === 0 ? 'commence à' : s.index === users - 1 ? 's’arrête à' : 'passe par'} l’eau navigable la plus proche, à ${metres(s.km)} du lieu. L’entrée du port n’est pas vérifiée.`, `${pointName(s.index, users)}: the route ${s.index === 0 ? 'starts at' : s.index === users - 1 ? 'ends at' : 'goes through'} the nearest navigable water, ${metres(s.km)} from the place. The harbour entrance is not checked.`)));
  const straight = f.points.length === users && f.points.length !== answer.path.length;
  out.push(...clearanceParts(straight ? answer.direct : answer.reduced, askedNm, pathLength(f.points), straight).map((x) => (x.note ? note(x.text) : x.text)));
  if (answer.marksUnread) out.push(L('Une partie des dangers et des balises n’a pas pu être lue : le contournement a été cherché sans tout ou partie d’entre eux.', 'Some of the dangers and marks could not be read: the way round was found without some or all of them.'));
  if (status === 'partial') out.push(L('Une partie du trait de côte n’a pas pu être lue : contrôlez le tracé vous-même.', 'Part of the coastline could not be read: check the track yourself.'));
  return out;
}

/** Distances from the coast on offer, NM. */
export const CLEARANCES_NM = [0.1, 0.25, 0.5, 1];
export const DEFAULT_CLEARANCE_NM = 0.25;
/** A stretch this close to an end of the route starts or ends with it, km. */
const NEAR_END_KM = 1;
/** Up to this length, such a stretch is told as « près du départ » or « près de l’arrivée », km. */
const SHORT_KM = 2 * KM_PER_NM;
const nm = (v: number, digits = 0) => v.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: 2 });

/** The same, told apart: leaving and reaching a port is always close to the shore, anywhere else it is a warning. */
export function clearanceParts(cuts: Reduced[], askedNm: number, totalKm: number, straight = false): { text: string; note: boolean }[] {
  const note = !straight && cuts.every((c) => c.toKm - c.fromKm <= SHORT_KM && (c.fromKm <= NEAR_END_KM || c.toKm >= totalKm - NEAR_END_KM));
  return clearanceSentences(cuts, askedNm, totalKm, straight).map((text) => ({ text, note }));
}

/** Where the clearance asked for was not kept, in one sentence; nothing when it was kept all along. */
export function clearanceSentences(cuts: Reduced[], askedNm: number, totalKm: number, straight = false): string[] {
  if (!cuts.length) return [];
  const along = (km: number) => nm(Math.round((km / KM_PER_NM) * 10) / 10, 1);
  const where = cuts.map((c) => {
    const start = c.fromKm <= NEAR_END_KM;
    const end = c.toKm >= totalKm - NEAR_END_KM;
    const short = c.toKm - c.fromKm <= SHORT_KM;
    const place = start && end ? L('sur tout le trajet', 'all along the way') : start ? (short ? L('près du départ', 'near the start') : L(`du départ jusqu’à ${along(c.toKm)} NM`, `from the start to ${along(c.toKm)} NM`)) : end ? (short ? L('près de l’arrivée', 'near the destination') : L(`de ${along(c.fromKm)} NM du départ jusqu’à l’arrivée`, `from ${along(c.fromKm)} NM after the start to the destination`)) : L(`de ${along(c.fromKm)} à ${along(c.toKm)} NM du départ`, `from ${along(c.fromKm)} to ${along(c.toKm)} NM after the start`);
    return L(`${place} (${c.minKm < 0.02 ? 'moins de 20 m' : metres(c.minKm)} au plus près)`, `${place} (${c.minKm < 0.02 ? 'less than 20 m' : metres(c.minKm)} at the closest)`);
  });
  const what = straight ? L(`Contournement désactivé : le tracé direct passe à moins de ${nm(askedNm)} NM de la côte`, `Way round the coast turned off: the direct track passes less than ${nm(askedNm)} NM from the coast`) : L(`Distance à la côte réduite sous ${nm(askedNm)} NM (passage étroit, départ ou arrivée près du rivage)`, `Distance off the coast reduced below ${nm(askedNm)} NM (narrow passage, or start or destination close to the shore)`);
  return [L(`${what} : ${where.join(' ; ')}. S’écarter du trait de côte n’écarte pas des roches ni des hauts-fonds : vérifiez sur une carte marine.`, `${what}: ${where.join('; ')}. Keeping off the coastline does not keep you off rocks or shoals: check on a nautical chart.`)];
}

const CLEARANCE_KEY = 'kornog.route.clearance';
export function loadClearance(): number {
  try {
    const v = Number(localStorage.getItem(CLEARANCE_KEY));
    return CLEARANCES_NM.includes(v) ? v : DEFAULT_CLEARANCE_NM;
  } catch {
    return DEFAULT_CLEARANCE_NM;
  }
}
export function saveClearance(v: number): void {
  try {
    localStorage.setItem(CLEARANCE_KEY, String(v));
  } catch {
    // storage full or blocked: the choice simply is not kept
  }
}

/* The choice to go round is kept between visits; on unless switched off. */
const ROUND_KEY = 'kornog.route.round';
export function loadGoRound(): boolean {
  try {
    return localStorage.getItem(ROUND_KEY) !== '0';
  } catch {
    return true;
  }
}
export function saveGoRound(on: boolean): void {
  try {
    localStorage.setItem(ROUND_KEY, on ? '1' : '0');
  } catch {
    // storage full or blocked: the choice simply is not kept
  }
}
