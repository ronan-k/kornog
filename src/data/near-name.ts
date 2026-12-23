/** A name for a place opened by its coordinates: the favourite, home port or tide port close by. */
import { L } from '../i18n';
import { TIDE_PORTS } from './tide-ports';

interface Named {
  name: string;
  lat: number;
  lon: number;
}

const NEAR_KM = 2;
const KM_PER_DEG = 111.2;
/** The place itself, opened again. */
const SAME_KM = 0.02;

/** « Près d’Audierne », « Près du Palais », « Près des Sables », « Près de Brest ». */
function near(name: string): string {
  if (/^Le /.test(name)) return L(`Près du ${name.slice(3)}`, `Near ${name}`);
  if (/^Les /.test(name)) return L(`Près des ${name.slice(4)}`, `Near ${name}`);
  if (/^[aeiouyhàâäéèêëîïôöùûü]/i.test(name)) return L(`Près d’${name}`, `Near ${name}`);
  return L(`Près de ${name}`, `Near ${name}`);
}

/** Names that would say nothing: coordinates, « Ma position ». */
const EMPTY = /^[\d−-].*°|^(Ma position|My position)$/;
const ALREADY = /^(Près d|Near )/;

/**
 * `mine`: the sailor's own places, preferred to a port as close; one of them opened again keeps its
 * very name. Null when nothing is within 2 km.
 */
export function nearName(lat: number, lon: number, mine: readonly Named[]): string | null {
  let best: Named | null = null;
  let own = false;
  let bestKm = NEAR_KM;
  for (const p of [...mine.filter((m) => !EMPTY.test(m.name)), ...TIDE_PORTS]) {
    const km = Math.hypot((p.lat - lat) * KM_PER_DEG, (p.lon - lon) * KM_PER_DEG * Math.cos((lat * Math.PI) / 180));
    if (km < bestKm) [best, bestKm, own] = [p, km, km < SAME_KM && mine.includes(p)];
  }
  if (!best) return null;
  if (own || ALREADY.test(best.name)) return best.name;
  return near(best.name);
}
