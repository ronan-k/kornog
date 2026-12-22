/**
 * What the route tool does with the way round: the points really followed (the user's own, plus the
 * waypoints added to clear the coast), and the words for what was checked and what was not. The only
 * coast known is the one drawn on the basemap; every status says so rather than « clear ».
 */
import { formatNauticalMiles, pathLength, type LatLon } from './geo';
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

export function followedRoute(user: LatLon[], answer: WaterAnswer | null, goRound: boolean): FollowedRoute {
  const own = (status: CoastStatus): FollowedRoute => ({ points: user.slice(), names: user.map((_, i) => String(i + 1)), status, added: 0, answer, directKm: pathLength(user) });
  if (!answer) return own('unchecked');
  if (!answer.ok) return own('no-way');
  if (!goRound) return own(answer.crossed.length || answer.snaps.length ? 'crossing' : answer.unknown ? 'partial' : 'avoided');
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
const NOT_KNOWN = 'fonds, roches, balisage, rails de trafic, marées et zones réglementées';

/** The coast's part of the caution under every result. */
export const COAST_CAUTION: Record<CoastStatus, string> = {
  avoided: `trait de côte du fond de carte évité, mais ${NOT_KNOWN} non pris en compte`,
  partial: `trait de côte évité là où il a pu être lu seulement (données manquantes par endroits), ${NOT_KNOWN} non pris en compte`,
  crossing: `le tracé direct traverse la terre ou part d’un point à terre, ${NOT_KNOWN} non pris en compte`,
  unchecked: `côte non vérifiée (le tracé peut traverser la terre), ${NOT_KNOWN} non pris en compte`,
  'no-way': `aucun passage par l’eau trouvé, le tracé direct peut traverser la terre, ${NOT_KNOWN} non pris en compte`
};

const metres = (km: number) => (km < 1 ? `${Math.round((km * 1000) / 10) * 10} m` : formatNauticalMiles(km));

/** What to tell the user about the coast, most important first; empty when the straight route is clear. */
export function coastSentences(f: FollowedRoute): string[] {
  const { answer, status } = f;
  const pointName = (i: number, n = f.points.length) => (i === 0 ? 'Départ' : i === n - 1 ? 'Arrivée' : `Étape ${i + 1}`);
  if (!answer) return ['Côte non vérifiée : le trait de côte n’a pas pu être chargé. Contrôlez vous-même que chaque tronçon reste en mer.'];
  if (!answer.ok)
    return [
      answer.reason === 'inland'
        ? `Le point ${answer.index + 1} est trop loin de l’eau pour contourner la côte : déplacez-le en mer. Le tracé direct est conservé et peut traverser la terre.`
        : `Aucun passage par l’eau trouvé vers le point ${answer.index + 1} dans la zone examinée. Le tracé direct est conservé et peut traverser la terre.`
    ];
  const out: string[] = [];
  const users = answer.path.filter((p) => p.user !== undefined).length;
  if (status === 'crossing') {
    if (answer.crossed.length) out.push(`${answer.crossed.length > 1 ? 'Les tronçons directs' : 'Le tronçon direct'} ${answer.crossed.map((i) => `${i + 1} → ${i + 2}`).join(', ')} ${answer.crossed.length > 1 ? 'traversent' : 'traverse'} la terre. Activez le contournement ou déplacez vos étapes.`);
    for (const s of answer.snaps) out.push(`${pointName(s.index, users)} : point hors de l’eau navigable de la carte.`);
    return out;
  }
  if (f.added > 0) out.push(`Tracé dévié pour contourner la côte : ${f.added} point${f.added > 1 ? 's' : ''} de passage ajouté${f.added > 1 ? 's' : ''}, ${formatNauticalMiles(pathLength(f.points))} au lieu de ${formatNauticalMiles(f.directKm)} en ligne droite. Vos étapes restent où vous les avez posées.`);
  if (f.points.length === answer.path.length)
    for (const s of answer.snaps) out.push(`${pointName(s.index, users)} à terre, à quai ou dans un port trop étroit pour la carte : le tracé ${s.index === 0 ? 'part de' : 'passe par'} l’eau navigable la plus proche, à ${metres(s.km)}. L’accès au point lui-même n’est pas vérifié.`);
  if (status === 'partial') out.push('Une partie du trait de côte n’a pas pu être lue : contrôlez le tracé vous-même.');
  return out;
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
